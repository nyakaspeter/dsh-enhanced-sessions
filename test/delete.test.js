import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { promisify } from 'node:util'
import { deleteSession, planDelete, sessionTree } from '../src/delete.js'
import { createFolder, readOwners, writeOwners } from '../src/folders.js'

// Record what would go to the Trash instead of moving it.
let trashed
let commands
let stuck
childProcess.execFile = Object.assign(() => {}, {
  [promisify.custom]: async (command, args, options) => {
    const path = options?.env.DSH_TRASH ?? args.at(-1)
    if (path === stuck) throw new Error('cannot move')
    trashed.push(path)
    commands.push([command, ...args])
  },
})
syncBuiltinESMExports()
beforeEach(() => { trashed = []; commands = []; stuck = undefined })

const logOf = (id) => join('/logs', id)
const header = (id, more) => ({ id, ...more })
const child = (id, parentSession) => header(id, { origin: 'subagent', parentSession })
const rewound = (id, parentSession) => header(id, { origin: 'rewind', parentSession })

test('sessionTree follows subagents of subagents and side sessions but not forks', () => {
  const side = header('side', { origin: 'side', parentSession: 'a' })
  const headers = [child('b', 'a'), child('c', 'b'), side, header('fork', { parentSession: 'a' }), child('d', 'fork')]
  assert.deepEqual(sessionTree(headers, 'a'), ['a', 'b', 'side', 'c'])
})

async function host({ headers, live = [], active = [], closable = true, archived = [], locate = (id) => ({ path: join(logOf(id), 'log') }) }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'enhanced-sessions-')))
  const open = new Set(live)
  const log = []
  const effects = live.map((id) => Object.assign(
    () => { log.push(`close ${id}`); if (closable) open.delete(id) },
    { [Symbol.for('cordis.effect')]: { label: `agentLoop.scope(${id})` } },
  ))
  const services = {
    sessions: { get: (id) => (open.has(id) ? {} : undefined) },
    agentLoop: { runtime: { ctx: { fiber: { _disposables: effects } } } },
    sessionPersistence: {
      list: async () => headers.map((h) => ({ header: { cwd: root, ...h }, location: locate(h.id) })),
    },
    workspaceRegistry: {
      list: () => [], unpinSession() {}, unarchiveSession() {}, headers: new Map(), sessionPaths: new Map(),
      archivedSessionIds: archived,
    },
  }
  const ctx = {
    get: (name) => services[name],
    waterfall: async () => active,
    emit: (event, id) => log.push(`${event} ${id}`),
  }
  return { root, ctx, log }
}

test('moves the folder the dialog names, the session and its subagents', async () => {
  const { root, ctx, log } = await host({ headers: [header('a'), child('b', 'a'), header('other')], live: ['a', 'b'] })
  const folder = await createFolder(root, 'mine', 'a')
  assert.equal((await planDelete(ctx, 'a')).ownFolder, folder)
  assert.deepEqual([trashed, log], [[], []])
  await deleteSession(ctx, 'a')
  assert.deepEqual(trashed, [folder, logOf('a'), logOf('b')])
  assert.deepEqual(log, ['close b', 'close a', 'api-session/removed a', 'api-session/removed b'])
})

test('a folder stays until its last session is deleted', async () => {
  const { root, ctx } = await host({ headers: [header('a'), header('fork')] })
  const folder = await createFolder(root, 'shared', 'a')
  await writeOwners(folder, ['a', 'fork', 'deleted-long-ago'])
  assert.equal((await planDelete(ctx, 'a')).ownFolder, undefined)
  await deleteSession(ctx, 'a')
  assert.deepEqual(trashed, [logOf('a')])
  assert.deepEqual(await readOwners(folder), ['fork'])
  await deleteSession(ctx, 'fork')
  assert.deepEqual(trashed, [logOf('a'), folder, logOf('fork')])
})

test('earlier versions left by rewinding go too, with their subagents and the folder', async () => {
  const headers = [header('a'), child('sub', 'a'), rewound('b', 'a'), rewound('c', 'b')]
  const { root, ctx } = await host({ headers, archived: ['a', 'b'] })
  const folder = await createFolder(root, 'mine', 'a')
  await writeOwners(folder, ['a', 'b', 'c'])
  assert.deepEqual((await planDelete(ctx, 'c')).versions, ['b', 'a'])
  await deleteSession(ctx, 'c')
  assert.deepEqual(trashed, [folder, logOf('a'), logOf('sub'), logOf('b'), logOf('c')])
})

test('an earlier version stays when it was restored or another session came from it', async () => {
  const restored = await host({ headers: [header('a'), rewound('b', 'a')] })
  assert.deepEqual((await planDelete(restored.ctx, 'b')).versions, [])
  const shared = await host({ headers: [header('a'), rewound('b', 'a'), rewound('c', 'a')], archived: ['a'] })
  assert.deepEqual((await planDelete(shared.ctx, 'b')).versions, [])
})

test('leaves everything else in the workspace alone', async () => {
  const { root, ctx } = await host({ headers: [header('a')] })
  await mkdir(join(root, 'src'))
  await createFolder(root, 'theirs', 'other')
  await deleteSession(ctx, 'a')
  assert.deepEqual(trashed, [logOf('a')])
})

test('keeps the folder when a hand-made copy makes it ambiguous', async () => {
  const { root, ctx } = await host({ headers: [header('a')] })
  await createFolder(root, 'mine', 'a')
  await createFolder(root, 'mine', 'a')
  await deleteSession(ctx, 'a')
  assert.deepEqual(trashed, [logOf('a')])
})

test('stays in the sidebar when the Trash refuses', async () => {
  const { root, ctx, log } = await host({ headers: [header('a')] })
  stuck = await createFolder(root, 'mine', 'a')
  await assert.rejects(deleteSession(ctx, 'a'), /cannot move/)
  assert.deepEqual(log, [])
  assert.deepEqual(trashed, [])
})

test('uses the Trash of each system', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(() => Object.defineProperty(process, 'platform', platform))
  for (const value of ['darwin', 'linux', 'win32']) {
    Object.defineProperty(process, 'platform', { ...platform, value })
    await deleteSession((await host({ headers: [header('a')] })).ctx, 'a')
  }
  assert.deepEqual(trashed, [logOf('a'), logOf('a'), logOf('a')])
  assert.deepEqual(commands.map(([command]) => command), ['/usr/bin/osascript', 'gio', 'powershell.exe'])
  assert.match(commands[0].at(-1), /trashItemAtURL/)
  assert.match(commands[2].at(-1), /SendToRecycleBin/)
})

test('refuses running, unknown and unclosable sessions without moving anything', async () => {
  const headers = [header('a')]
  await assert.rejects(deleteSession((await host({ headers, active: [{ kind: 'turn' }] })).ctx, 'a'), /still running/)
  await assert.rejects(deleteSession((await host({ headers })).ctx, 'nope'), /no longer exists/)
  await assert.rejects(deleteSession((await host({ headers, live: ['a'], closable: false })).ctx, 'a'), /nothing was deleted/)
  assert.deepEqual(trashed, [])
})

test('refuses when a session has no folder of its own, which would take others along', async () => {
  for (const locate of [() => ({ path: '/logs/sessions.sqlite' }), (id) => ({ path: `/logs/${id}.jsonl` }), () => undefined]) {
    const { root, ctx, log } = await host({ headers: [header('a'), header('b')], locate })
    await createFolder(root, 'mine', 'a')
    await assert.rejects(deleteSession(ctx, 'a'), /nothing was deleted/)
    assert.deepEqual(log, [])
  }
  assert.deepEqual(trashed, [])
})

test('a session that was never used is gone once it is closed', async () => {
  const headers = [header('a')]
  const { ctx, log } = await host({ headers, locate: () => undefined })
  const { get } = ctx
  let listed = 0
  ctx.get = (name) => (name === 'sessionPersistence'
    ? { list: async () => (listed++ === 0 ? headers.map((h) => ({ header: h })) : []) }
    : get(name))
  await deleteSession(ctx, 'a')
  assert.deepEqual([trashed, log], [[], ['api-session/removed a']])
})

test('works without the DSH internals it does not strictly need', async () => {
  const { root, ctx, log } = await host({ headers: [header('a')] })
  const { get } = ctx
  ctx.get = (name) => {
    if (name === 'agentLoop') return undefined
    if (name === 'workspaceRegistry') return { list: () => [], unpinSession() {}, unarchiveSession() {} }
    return get(name)
  }
  const folder = await createFolder(root, 'mine', 'a')
  await deleteSession(ctx, 'a')
  assert.deepEqual(trashed, [folder, logOf('a')])
  assert.deepEqual(log, ['api-session/removed a'])
})
