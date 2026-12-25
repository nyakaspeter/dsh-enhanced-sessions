import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { cutBefore, readMessage, rewind, rewoundFrom } from '../src/rewind.js'

// DSH provides this package to a plugin it runs; here it only needs what `rewind` uses.
registerHooks({
  resolve: (name, context, next) => (name === '@deepseek-ai/dsh-agent'
    ? { url: 'data:text/javascript,export const installModelSelection = () => {}', shortCircuit: true }
    : next(name, context)),
})

const log = (...events) => events.map(([type, data], seq) => ({ type, data, seq }))
const START = [['permission/preset', { preset: 'write' }], ['sandbox/mode', { mode: 'write' }]]
const queued = (...ids) => ['agent/inbox/spliced', { inserted: ids.map((id) => ({ id })) }]
const said = (id, more) => ['user/message', { id, source: { kind: 'user' }, content: [{ type: 'text', text: id }], ...more }]
const turn = (id, more) => [queued(id), ['turn/start', {}], queued(), ['step/start', {}], said(id, more), ['turn/end', {}]]

test('a cut keeps everything up to the turn before the message', () => {
  const events = log(...START, ...turn('one'), ...turn('two'), ...turn('three'))
  const { atSeq, atStart, message } = cutBefore(events, 'two')
  assert.deepEqual([events[atSeq].type, atSeq, atStart, message.id], ['turn/end', 7, false, 'two'])
})

test('before the first message only the session settings are left', () => {
  const { atSeq, atStart } = cutBefore(log(...START, ...turn('one')), 'one')
  assert.deepEqual([atSeq, atStart], [1, true])
})

test('a message queued during the turn before does not shorten that turn', () => {
  const [note, ...rest] = turn('two')
  const first = turn('one')
  const events = log(...START, ...first.slice(0, -1), note, first.at(-1), ...rest)
  assert.equal(events[cutBefore(events, 'two').atSeq].type, 'turn/end')
})

test('messages that started the same turn before this one stay', () => {
  const events = log(...START, queued('one', 'two'), ['turn/start', {}], said('one'), said('two'), ['turn/end', {}])
  assert.equal(events[cutBefore(events, 'two').atSeq].data.id, 'one')
  assert.equal(cutBefore(events, 'one').atStart, true)
})

test('an unknown message is an error', () => {
  assert.throws(() => cutBefore(log(...START, ...turn('one')), 'gone'), /no longer in the session/)
})

test('rewoundFrom follows rewinds back, but not forks or subagents', () => {
  const headers = [
    { id: 'a', origin: 'subagent', parentSession: 'main' },
    { id: 'b', origin: 'rewind', parentSession: 'a' },
    { id: 'c', origin: 'rewind', parentSession: 'b' },
  ]
  assert.deepEqual(rewoundFrom(headers, 'c'), ['b', 'a'])
  assert.deepEqual(rewoundFrom(headers, 'a'), [])
})

/** Just enough of DSH to copy the session `old`. */
function host(events, { header = {}, pinned = [], titles = [], active = [] } = {}) {
  const calls = []
  const record = (name) => (...args) => { calls.push([name, ...args]) }
  const inbox = { waiting: ['stale'], clear() { this.waiting = [] } }
  const copy = { append: record('append') }
  const agents = {
    get: () => ({ cancel: record('cancel') }),
    createFromData: async ({ id }) => ({ agent: { id, inbox, session: copy } }),
  }
  const services = {
    agents,
    sessionQuery: {
      observeSession: async (id) => ({
        header: { id, ...header },
        events,
        projections: { values: {} },
        data: { fork: async (childId, options) => { record('fork')(options); return { id: childId } } },
        [Symbol.dispose]: record('dispose'),
      }),
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    sessionTitle: { get: () => titles[0] && { title: titles[0] }, rename: (_, title) => record('rename')(title) },
    workspaceRegistry: {
      list: () => [{ sessionIds: ['old'], attachSession: record('attach') }],
      pinnedSessionIds: pinned,
      pinSession: record('pin'),
    },
  }
  const ctx = { get: (name) => services[name], waterfall: async () => active }
  ctx[Symbol.for('cordis.root')] = ctx
  return { ctx, inbox, called: (name) => calls.filter(([it]) => it === name).map(([, ...args]) => args) }
}

test('a rewind copies the session up to the message and stops the original', async () => {
  const { ctx, inbox, called } = host(log(...START, ...turn('one'), ...turn('two')))
  const { sessionId } = await rewind(ctx, 'old', 'two')
  assert.deepEqual(called('fork'), [[{ at: 7, meta: { origin: 'rewind', parentSession: 'old' } }]])
  assert.deepEqual([called('attach'), inbox.waiting], [[[sessionId]], []])
  assert.deepEqual(called('cancel'), [[{ kind: 'user' }, { keepInbox: true }]])
  for (const name of ['pin', 'append', 'rename']) assert.deepEqual(called(name), [], name)
  assert.equal(called('dispose').length, 1)
})

test('a rewind keeps the settings, name and pin the session has now', async () => {
  const { ctx, called } = host(log(
    ...START, ...turn('one'), ['session/title', { title: 'Early' }], ...turn('two'),
    ['sandbox/mode', { mode: 'write' }], ['sandbox/mode', { mode: 'read' }], ['session/title', { title: 'Renamed' }],
  ), { titles: ['Early'], pinned: ['old'] })
  const { sessionId } = await rewind(ctx, 'old', 'two')
  assert.deepEqual(called('append'), [['sandbox/mode', { mode: 'read' }]])
  assert.deepEqual([called('rename'), called('pin')], [[['Renamed']], [[sessionId]]])
})

test('readMessage gives the input box the text and the attachments', async () => {
  const image = { type: 'image', attachment: { name: 'pic.png', mediaType: 'image/png' } }
  const content = [{ type: 'text', text: 'two' }, image]
  const { ctx } = host(log(...START, ...turn('one'), ...turn('two', { content })))
  assert.deepEqual(await readMessage(ctx, 'old', 'two'), {
    atSeq: 7, atStart: false, text: 'two', attachments: [{ name: 'pic.png', type: 'image/png' }],
  })
})

test('a session with scheduled tasks is not rewound, but one with running work is', async () => {
  const events = log(...START, ...turn('one'))
  const scheduled = host(events, { active: [{ kind: 'turn' }, { kind: 'schedule' }] })
  await assert.rejects(readMessage(scheduled.ctx, 'old', 'one', true), /scheduled tasks/)
  await assert.rejects(rewind(scheduled.ctx, 'old', 'one'), /scheduled tasks/)
  assert.equal((await readMessage(scheduled.ctx, 'old', 'one')).text, 'one')
  assert.deepEqual(scheduled.called('fork'), [])
  const running = host(events, { active: [{ kind: 'turn' }] })
  await rewind(running.ctx, 'old', 'one')
  assert.equal(running.called('fork').length, 1)
})

test('subagent and side sessions cannot be rewound', async () => {
  for (const origin of ['subagent', 'side']) {
    const { ctx, called } = host(log(...START, ...turn('one')), { header: { origin } })
    await assert.rejects(rewind(ctx, 'old', 'one'), /cannot be rewound/)
    assert.deepEqual(called('fork'), [])
  }
})
