// Moves a session, its subagent sessions, its earlier versions and its folder to the Trash. DSH has no
// API for this, so `closeSession` and `forgetSession` reach into its internals.
import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { findFolders, readOwners, writeOwners } from './folders.js'
import { rewoundFrom } from './rewind.js'

const EFFECT = Symbol.for('cordis.effect')

const RECYCLE = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName Microsoft.VisualBasic',
  "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:DSH_TRASH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
].join('; ')

/** The arguments for `execFile` that move a folder to the Trash on this system. */
function trashCommand(folder) {
  if (process.platform === 'darwin') return ['/usr/bin/trash', ['-s', folder]]
  if (process.platform === 'win32') {
    // The path goes in a variable, so no character in it can break the script.
    const env = { ...process.env, DSH_TRASH: folder }
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', RECYCLE], { env, windowsHide: true }]
  }
  return ['gio', ['trash', folder]]
}

async function moveToTrash(folder) {
  try {
    await promisify(execFile)(...trashCommand(folder))
  } catch (error) {
    throw new Error(`Could not move to the Trash: ${error.stderr?.trim() || error.message}`)
  }
}

/** The session's id followed by the ids of all subagent sessions below it. */
export function sessionTree(headers, sessionId) {
  const ids = [sessionId]
  for (const id of ids) {
    for (const header of headers) {
      if (header.origin === 'subagent' && header.parentSession === id && !ids.includes(header.id)) ids.push(header.id)
    }
  }
  return ids
}

/**
 * The archived sessions that rewinding left behind on the way to this one. One that was
 * restored, or that another session was rewound from too, is not only an earlier version of this one.
 */
export function earlierVersions(headers, archived, sessionId) {
  const versions = []
  for (const id of rewoundFrom(headers, sessionId)) {
    const copies = headers.filter(({ origin, parentSession }) => origin === 'rewind' && parentSession === id)
    if (copies.length > 1 || !archived.includes(id)) break
    versions.push(id)
  }
  return versions
}

/** Stop a loaded session, save it and release its lock, as DSH does when it quits. */
async function closeSession(ctx, id) {
  if (!ctx.get('sessions').get(id)) return
  const effects = [...ctx.get('agentLoop')?.runtime?.ctx?.fiber?._disposables ?? []]
  const close = effects.find((effect) => effect[EFFECT]?.label === `agentLoop.scope(${id})`)
  await close?.()
  if (ctx.get('sessions').get(id)) throw new Error('This DSH version cannot close a session, so nothing was deleted.')
}

/**
 * Remove a deleted session from DSH's lists, its title cache and the sidebar. The files are gone by
 * now, so an internal that no longer exists is skipped; DSH rebuilds those lists when it restarts.
 */
async function forgetSession(ctx, id) {
  const registry = ctx.get('workspaceRegistry')
  for (const workspace of registry.list()) {
    if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
  }
  await registry.unpinSession(id)
  await registry.unarchiveSession(id)
  registry.headers?.delete(id)
  registry.sessionPaths?.delete(id)
  await ctx.get('sessionProjectionCache')?.table?.delete(id)
  ctx.emit('api-session/removed', id)
}

/** What deleting a session would do. The dialog names `ownFolder`, the session folder that goes with it. */
export async function planDelete(ctx, sessionId) {
  const stored = await ctx.get('sessionPersistence').list()
  const session = stored.find(({ header }) => header.id === sessionId)
  if (!session) throw new Error('This session no longer exists.')

  const headers = stored.map(({ header }) => header)
  const versions = earlierVersions(headers, ctx.get('workspaceRegistry').archivedSessionIds, sessionId)
  const ids = [sessionId, ...versions].flatMap((id) => sessionTree(headers, id))
  const logs = stored
    .filter(({ header, location }) => ids.includes(header.id) && location)
    .map(({ location }) => dirname(location.path))

  // Two matches mean the folder was copied by hand; keep both rather than guess.
  const [folder, copy] = await findFolders(session.header.cwd, sessionId)
  const others = (folder ? await readOwners(folder) : [])
    .filter((id) => !ids.includes(id) && headers.some((header) => header.id === id))
  const ownFolder = folder && !copy && others.length === 0 ? folder : undefined
  return { ids, logs, folder, ownFolder, others, versions }
}

export async function deleteSession(ctx, sessionId) {
  const { ids, logs, folder, ownFolder, others } = await planDelete(ctx, sessionId)
  const active = await ctx.waterfall('workspace/session-activity', { sessionId }, async () => [])
  if (active.length > 0) throw new Error('This session is still running or has scheduled tasks. Stop those first.')

  for (const id of [...ids].reverse()) await closeSession(ctx, id)
  // The folder goes first, so if it cannot be moved the session stays.
  if (ownFolder) await moveToTrash(ownFolder)
  for (const log of logs) await moveToTrash(log)
  if (others.length > 0) await writeOwners(folder, others)
  for (const id of ids) await forgetSession(ctx, id)
}
