import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { json } from 'node:stream/consumers'
import { join, sep } from 'node:path'
import { deleteSession, planDelete } from './delete.js'
import { applyFolders, MARKER } from './folders.js'
import { readAttachment, readMessage, rewind } from './rewind.js'

export const name = 'dsh-enhanced-sessions'

// Only what every part needs. Each looks up the rest when used, so one missing service cannot stop the others.
export const inject = ['webServer', 'workspaceRegistry']

export function apply(ctx) {
  applyFolders(ctx)

  /** A POST route taking JSON and returning JSON or bytes. DSH's web server checks the sign-in first. */
  const route = (path, handle) => ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `/enhanced-sessions/${path}`,
    handler: async (req, res) => {
      let status = 200
      let body
      try {
        if (req.method !== 'POST') throw new Error('Use POST.')
        body = await handle(await json(req)) ?? {}
      } catch (error) {
        status = 400
        body = { error: error.message }
      }
      const bytes = Buffer.isBuffer(body)
      res.writeHead(status, { 'content-type': bytes ? 'application/octet-stream' : 'application/json' })
      res.end(bytes ? body : JSON.stringify(body))
    },
  }))

  route('delete', ({ sessionId }) => deleteSession(ctx, sessionId))

  // What the dialog says goes too: the folder, with the home folder shortened to `~`, and earlier versions.
  route('delete-preview', async ({ sessionId }) => {
    const home = homedir() + sep
    const { ownFolder, versions } = await planDelete(ctx, sessionId)
    return {
      folder: ownFolder?.startsWith(home) ? `~${sep}${ownFolder.slice(home.length)}` : ownFolder,
      versions: versions.length,
    }
  })

  route('message', ({ sessionId, messageId, toRewind }) => readMessage(ctx, sessionId, messageId, toRewind))
  route('attachment', ({ sessionId, messageId, index }) => readAttachment(ctx, sessionId, messageId, index))
  route('rewind', ({ sessionId, messageId }) => rewind(ctx, sessionId, messageId))
  // A fork also copies the queue. What was waiting there came after the message the fork starts from.
  route('clear-queue', ({ sessionId }) => { ctx.get('agents').get(sessionId)?.inbox.clear() })

  // Reads the switch; also sets it when `on` is given.
  route('folders', async ({ workspaceId, on }) => {
    const workspace = ctx.workspaceRegistry.list().find(({ id }) => id === workspaceId)
    if (!workspace) throw new Error('Unknown workspace.')
    // Before 0.4, DSH kept the folder on the workspace itself.
    const folder = workspace.path ?? ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
    const marker = join(folder, MARKER)
    if (on === true) await writeFile(marker, '')
    if (on === false) await rm(marker, { force: true })
    return { on: existsSync(marker) }
  })
}
