// A message to a session that still works in the workspace itself creates
// `<workspace>/YYYY-MM-DD-<name>` and moves the session there before the model starts.
// For a new session that is its first message. The folder is never renamed.
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { belongsToAnother, rewoundFrom } from './rewind.js'

/** In a workspace root: session folders are on. Shared with dsh-session-folders. */
export const MARKER = '.dsh-session-folders'
/** In a session folder: the ids of the sessions working there, one per line. */
export const OWNERS = '.dsh-session'

const NAMING_TIMEOUT_MS = 60_000
/** Shown while the model thinks of a name; without a title the sidebar says "Untitled". */
const PLACEHOLDER = 'New Session'

/** `Fix the pool leak!` -> `fix-the-pool-leak`, at most 40 characters. */
export function slugify(text) {
  const slug = text.normalize().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
  return [...slug].slice(0, 40).join('').replace(/^-+|-+$/g, '')
}

export function dateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Create the folder, adding `-2`, `-3`, ... while the name is taken. */
export async function createFolder(root, name, sessionId, date) {
  const base = join(root, [dateStamp(date), slugify(name)].filter(Boolean).join('-'))
  for (let n = 1; ; n++) {
    const folder = n === 1 ? base : `${base}-${n}`
    try {
      await mkdir(folder)
    } catch (error) {
      if (error.code === 'EEXIST') continue
      throw error
    }
    await writeOwners(folder, [sessionId])
    return folder
  }
}

export async function readOwners(folder) {
  try {
    return (await readFile(join(folder, OWNERS), 'utf8')).split(/\r?\n/).filter(Boolean)
  } catch {
    return []
  }
}

export function writeOwners(folder, ids) {
  return writeFile(join(folder, OWNERS), ids.map((id) => `${id}\n`).join(''))
}

/** The folders in a workspace whose owners file names the session: normally one or none. */
export async function findFolders(root, sessionId) {
  const found = []
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const folder = join(root, entry.name)
    if ((await readOwners(folder)).includes(sessionId)) found.push(folder)
  }
  return found
}

async function addOwner(folder, id) {
  const owners = await readOwners(folder)
  if (!owners.includes(id)) await writeOwners(folder, [...owners, id])
}

/** The folder of the session this one was rewound from: a rewind to before the move keeps working there. */
async function rewoundFolder(ctx, root, { id, header }) {
  if (header.origin !== 'rewind') return undefined
  const stored = await ctx.get('sessionPersistence').list()
  for (const earlier of rewoundFrom(stored.map((entry) => entry.header), id)) {
    const [folder] = await findFolders(root, earlier)
    if (!folder) continue
    await addOwner(folder, id)
    return folder
  }
}

function textOf(message) {
  const { content } = message
  if (typeof content === 'string') return content
  return content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
}

/** Ask DSH's own title generator for a name; undefined when it cannot give one. */
async function generateName(ctx, session, text, route, signal) {
  const provider = ctx.get('sessionTitle')?.registration?.provider
  if (!provider) return undefined
  try {
    const result = await provider.generate({
      // Never the real session: the generator logs an entry that cites the user's message, which
      // is not in the log yet. DSH then calls the whole session corrupt and will not open it.
      session: { id: session.id, append() {} },
      messages: [{ seq: 0, text }],
      route,
      signal: AbortSignal.any([signal, AbortSignal.timeout(NAMING_TIMEOUT_MS)]),
    })
    return result.title
  } catch (error) {
    signal.throwIfAborted()
    console.warn('[enhanced-sessions] naming failed, using the first words:', String(error))
    return undefined
  }
}

async function moveToNewFolder(ctx, { agent, signal, modelSelection }, text) {
  const { session } = agent
  const titles = ctx.get('sessionTitle')
  let name = titles?.get(session)?.title
  if (!name || name === PLACEHOLDER) {
    titles?.rename(session, PLACEHOLDER)
    const route = { provider: modelSelection.provider, model: modelSelection.model }
    name = await generateName(ctx, session, text, route, signal)
      ?? text.split(/\s+/).filter(Boolean).slice(0, 5).join(' ')
    if (name) titles?.rename(session, name)
  }

  const workingDirectory = ctx.get('workingDirectory')
  const root = workingDirectory.get(session)
  // A session that was moved back to the workspace returns to the folder it already has.
  const [own] = await findFolders(root, agent.id)
  const folder = own ?? await rewoundFolder(ctx, root, session) ?? await createFolder(root, name, agent.id)
  // The move queues a "directory changed" notice. The request about to be sent already names the
  // new folder, and a queued notice would make the model answer twice.
  await workingDirectory.set(agent, folder, signal)
  for (const { id, source } of [...agent.inbox.nextStep]) {
    if (source.kind === 'working-directory') agent.inbox.remove(id)
  }
}

export function applyFolders(ctx) {
  /** Messages of sessions that need a folder, by session id. */
  const waiting = new Map()

  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const { session } = agent
    if (message.source.kind !== 'user' || belongsToAnother(session.header)) return
    // Only the workspace itself has the marker, so a session in its own folder is left alone.
    const cwd = ctx.get('workingDirectory')?.get(session)
    if (!cwd || !existsSync(join(cwd, MARKER))) return
    waiting.set(agent.id, textOf(message))
  })

  // DSH waits for the next two events, and an error in them would stop it: no message would be answered, and
  // no session would open. So whatever goes wrong in here, or changes in DSH, only costs the folder.
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    try {
      const id = context.agent?.id
      const text = waiting.get(id)
      waiting.delete(id)
      if (text !== undefined) await moveToNewFolder(ctx, context, text)
    } catch (error) {
      context?.signal?.throwIfAborted()
      console.warn('[enhanced-sessions] no folder for this session:', error)
    }
    return next()
  })

  // A fork or a rewound copy starts in its source's folder: record it, so deleting one keeps the other's files.
  ctx.on('agent/created', async ({ agent }) => {
    try {
      if (belongsToAnother(agent.session.header)) return
      const folder = ctx.get('workingDirectory')?.get(agent.session)
      if (folder && existsSync(join(folder, OWNERS))) await addOwner(folder, agent.id)
    } catch (error) {
      console.warn('[enhanced-sessions] could not record who uses this folder:', error)
    }
  })
}
