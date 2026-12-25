import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { applyFolders, createFolder, dateStamp, findFolders, MARKER, OWNERS, readOwners, slugify } from '../src/folders.js'

const workspace = async () => realpath(await mkdtemp(join(tmpdir(), 'enhanced-sessions-')))
const day = new Date(2026, 11, 25)

test('slugify keeps letters of any language and never ends in a dash', () => {
  assert.equal(slugify('Fix the pool leak!'), 'fix-the-pool-leak')
  assert.equal(slugify('../../Über schön'), 'über-schön')
  assert.equal(slugify('修复连接池'), '修复连接池')
  assert.equal(slugify('हिन्दी में'), 'हिन्दी-में')
  assert.equal(slugify('Cafe\u0301'), 'caf\u00e9')
  assert.equal(slugify(`${'a'.repeat(39)} tail`), 'a'.repeat(39))
  assert.equal(slugify('!!!'), '')
})

test('createFolder prefixes the date and numbers taken names', async () => {
  const root = await workspace()
  const names = []
  for (const name of ['Pool leak', 'Pool leak', '!!!']) names.push(basename(await createFolder(root, name, 's1', day)))
  assert.deepEqual(names, ['2026-12-25-pool-leak', '2026-12-25-pool-leak-2', '2026-12-25'])
})

test('findFolders matches by owner, not by name', async () => {
  const root = await workspace()
  const folder = await createFolder(root, 'mine', 's1', day)
  await mkdir(join(root, 'src'))
  assert.deepEqual(await findFolders(root, 's1'), [folder])
  assert.deepEqual(await findFolders(root, 's2'), [])
})

test('readOwners also takes Windows line endings', async () => {
  const folder = await createFolder(await workspace(), 'mine', 's1', day)
  await writeFile(join(folder, OWNERS), 's1\r\ns2\r\n')
  assert.deepEqual(await readOwners(folder), ['s1', 's2'])
})

/** Just enough of DSH to send a session a message. */
async function host({ generate, on = true, title, header = {}, stored = [] }) {
  const root = await workspace()
  if (on) await writeFile(join(root, MARKER), '')
  const listeners = {}
  const state = { cwd: root, titles: title ? [title] : [], appended: [] }
  const session = { id: 's1', header, append: (...event) => state.appended.push(event) }
  const inbox = { nextStep: [], remove(id) { this.nextStep = this.nextStep.filter((m) => m.id !== id) } }
  const services = {
    sessionPersistence: { list: async () => stored.map((it) => ({ header: it })) },
    workingDirectory: {
      get: () => state.cwd,
      set: async (_, folder) => {
        state.cwd = folder
        inbox.nextStep = [{ id: 'user', source: { kind: 'user' } }, { id: 'moved', source: { kind: 'working-directory' } }]
      },
    },
    sessionTitle: {
      registration: { provider: { generate } },
      get: () => (state.titles.length > 0 ? { title: state.titles.at(-1) } : undefined),
      rename: (_, title) => { state.titles.push(title) },
    },
  }
  applyFolders({ get: (name) => services[name], on: (name, listener) => { listeners[name] = listener } })

  const agent = { id: 's1', session, inbox }
  const send = async (text, signal = new AbortController().signal) => {
    listeners['agent/inbox/claimed']({ agent, message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    return listeners['system-prompt/assemble']({}, { agent, signal, modelSelection: { provider: 'p', model: 'm' } }, async () => 'sent')
  }
  const created = () => listeners['agent/created']({ agent })
  return { root, state, inbox, send, created, listeners }
}

test('the first message names the session and moves it before the request is sent', async () => {
  const { root, state, inbox, send } = await host({ generate: async () => ({ title: 'Pool leak' }) })
  assert.equal(await send('fix it'), 'sent')
  assert.equal(state.cwd, join(root, `${dateStamp()}-pool-leak`))
  assert.deepEqual(state.titles, ['New Session', 'Pool leak'])
  assert.deepEqual(await readOwners(state.cwd), ['s1'])
  assert.deepEqual(inbox.nextStep.map((m) => m.id), ['user'])
})

test('naming never writes to the real session, which would make DSH call it corrupt', async () => {
  const { state, send } = await host({
    generate: async ({ session }) => {
      session.append('session/title-llm-request', { messageSeqs: [0] })
      return { title: 'Pool leak' }
    },
  })
  await send('fix it')
  assert.deepEqual(state.appended, [])
})

test('failed naming uses the first five words for the title and the folder', async () => {
  const { root, state, send } = await host({ generate: async () => { throw new Error('offline') } })
  await send('one two three four five six')
  assert.equal(state.cwd, join(root, `${dateStamp()}-one-two-three-four-five`))
  assert.equal(state.titles.at(-1), 'one two three four five')
})

test('stopping during naming creates nothing, and the next try still gets a folder', async () => {
  const stop = new AbortController()
  const { root, state, send } = await host({
    generate: async () => {
      if (stop.signal.aborted) return { title: 'Second try' }
      stop.abort()
      throw stop.signal.reason
    },
  })
  await assert.rejects(send('fix it', stop.signal))
  assert.deepEqual(await readdir(root), [MARKER])
  await send('fix it')
  assert.equal(state.cwd, join(root, `${dateStamp()}-second-try`))
})

test('an older session moves on its next message and keeps its title', async () => {
  const generate = async () => assert.fail('must not name the session')
  const { root, state, inbox, send } = await host({ generate, title: 'Plan the trip' })
  assert.equal(await send('one more thing'), 'sent')
  const folder = join(root, `${dateStamp()}-plan-the-trip`)
  assert.equal(state.cwd, folder)
  assert.deepEqual(state.titles, ['Plan the trip'])
  assert.deepEqual(await readOwners(folder), ['s1'])
  assert.deepEqual(inbox.nextStep.map((m) => m.id), ['user'])

  await send('and another')
  assert.equal(state.cwd, folder)
  assert.deepEqual((await readdir(root)).sort(), [MARKER, `${dateStamp()}-plan-the-trip`])
})

test('a session rewound to before the move goes back to the folder of the original', async () => {
  const header = { id: 's1', origin: 'rewind', parentSession: 's0' }
  const { root, state, send } = await host({
    generate: async () => ({ title: 'Another name' }), header, stored: [{ id: 's0' }, header],
  })
  const folder = await createFolder(root, 'Pool leak', 's0')
  await send('fix it differently')
  assert.equal(state.cwd, folder)
  assert.deepEqual(await readOwners(folder), ['s0', 's1'])
  assert.deepEqual((await readdir(root)).sort(), [MARKER, basename(folder)])
})

test('a session moved back to the workspace returns to its own folder', async () => {
  const { root, state, send } = await host({ generate: async () => ({ title: 'Pool leak' }) })
  await send('fix it')
  const folder = state.cwd
  state.cwd = root
  await send('go on')
  assert.equal(state.cwd, folder)
  assert.deepEqual((await readdir(root)).sort(), [MARKER, basename(folder)])
})

test('subagent and side sessions neither get a folder nor count as using one', async () => {
  for (const origin of ['subagent', 'side']) {
    const { root, state, send, created } = await host({ generate: async () => assert.fail('must not name it'), header: { origin } })
    await send('hello')
    assert.equal(state.cwd, root)
    state.cwd = await createFolder(root, 'mine', 'main', day)
    await created()
    assert.deepEqual(await readOwners(state.cwd), ['main'])
  }
})

test('a fork is recorded in the folder, and failing to do so does not stop it', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { root, state, created } = await host({})
  state.cwd = await createFolder(root, 'mine', 'main', day)
  await created()
  assert.equal(await readFile(join(state.cwd, OWNERS), 'utf8'), 'main\ns1\n')
  // A folder in place of the file can be neither read nor written.
  state.cwd = join(root, 'broken')
  await mkdir(join(state.cwd, OWNERS), { recursive: true })
  await created()
  assert.equal(console.warn.mock.callCount(), 1)
})

test('messages are answered and sessions open even if DSH changes what it passes along', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { listeners } = await host({})
  for (const changed of [undefined, {}, { agent: {} }]) {
    assert.equal(await listeners['system-prompt/assemble']({}, changed, async () => 'sent'), 'sent')
  }
  await listeners['agent/created']({})
  await listeners['agent/created']({ agent: {} })
})

test('no folder when the switch is off', async () => {
  const { root, state, send } = await host({ generate: async () => assert.fail('must not name the session'), on: false })
  assert.equal(await send('hello'), 'sent')
  assert.equal(state.cwd, root)
  assert.deepEqual(await readdir(root), [])
})
