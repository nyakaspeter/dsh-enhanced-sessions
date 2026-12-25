// Fork and Rewind on the user's own messages. Both continue in a copy of the session that ends just
// before the message. A fork is an ordinary DSH fork. After a rewind the copy takes the session's place,
// and the page archives the original. DSH marks such a copy `origin: 'rewind'`.
import { randomUUID } from 'node:crypto'

/** What the user sets for a whole session. A rewind keeps the current choice, not the one from back then. */
const SETTINGS = ['permission/preset', 'sandbox/mode', 'approval/policy', 'model/selection']

/** Subagents and side conversations belong to another session, which the sidebar shows instead of them. */
export const belongsToAnother = ({ origin }) => origin === 'subagent' || origin === 'side'

const isFromUser = (event) => event.type === 'user/message' && event.data.source.kind === 'user'
const attachmentsOf = ({ content }) => content.filter(({ type }) => type === 'image' || type === 'file')

/**
 * Where to cut a session so that a message and everything after it is gone: `atSeq` is the last event
 * to keep, and `atStart` says that no turn comes before it.
 */
export function cutBefore(events, messageId) {
  const at = events.findIndex((event) => event.type === 'user/message' && event.data.id === messageId)
  if (at === -1) throw new Error('This message is no longer in the session.')
  const turn = events.findLastIndex((event, index) => index < at && event.type === 'turn/start')
  let last = turn - 1
  // DSH notes a sent message right before its turn.
  while (events[last]?.type === 'agent/inbox/spliced'
    && events[last].data.inserted.some(({ id }) => id === messageId)) last--
  // One turn can start with several messages. Those before this one stay.
  if (events.slice(turn, at).some(isFromUser)) last = at - 1
  if (last < 0) throw new Error('Nothing comes before this message.')
  return {
    atSeq: events[last].seq,
    atStart: !events.slice(0, last + 1).some(({ type }) => type === 'turn/start'),
    message: events[at].data,
  }
}

/** The sessions a rewound session replaced, newest first. */
export function rewoundFrom(headers, sessionId) {
  const found = []
  let header = headers.find(({ id }) => id === sessionId)
  while (header?.origin === 'rewind' && header.parentSession && !found.includes(header.parentSession)) {
    const { parentSession } = header
    found.push(parentSession)
    header = headers.find(({ id }) => id === parentSession)
  }
  return found
}

async function withSession(ctx, sessionId, use) {
  const session = await ctx.get('sessionQuery').observeSession(sessionId)
  try {
    return await use(session)
  } finally {
    session[Symbol.dispose]()
  }
}

/** Refuse a session that cannot be rewound. */
async function checkRewind(ctx, header) {
  if (belongsToAnother(header)) throw new Error('This session cannot be rewound.')
  // Archiving the original stops its work, and for scheduled tasks that means deleting them.
  const active = await ctx.waterfall('workspace/session-activity', { sessionId: header.id }, async () => [])
  if (active.some(({ kind }) => kind === 'schedule')) {
    throw new Error('This would delete the scheduled tasks of this session. Remove them first, or use Fork from here.')
  }
}

/** A message as the input box needs it, and where a fork before it has to cut. */
export function readMessage(ctx, sessionId, messageId, toRewind) {
  return withSession(ctx, sessionId, async ({ header, events }) => {
    if (toRewind) await checkRewind(ctx, header)
    const { atSeq, atStart, message } = cutBefore(events, messageId)
    return {
      atSeq,
      atStart,
      text: message.content.filter(({ type }) => type === 'text').map(({ text }) => text).join(''),
      attachments: attachmentsOf(message)
        .map(({ attachment }) => ({ name: attachment.name ?? '', type: attachment.mediaType ?? '' })),
    }
  })
}

/** The bytes of one attachment of a message. */
export function readAttachment(ctx, sessionId, messageId, index) {
  return withSession(ctx, sessionId, async ({ events }) => {
    const { type, attachment } = attachmentsOf(cutBefore(events, messageId).message)[index]
    const store = ctx.get('attachments')
    if (type === 'image') return Buffer.from((await store.readImage(attachment)).data)
    return Buffer.concat(await Array.fromAsync(store.readFileStream(attachment)))
  })
}

/** Create the copy as DSH's own fork does, which cannot set `origin: 'rewind'`. */
async function createCopy(ctx, { header, data, projections }, atSeq) {
  const { installModelSelection } = await import('@deepseek-ai/dsh-agent')
  const presets = ctx.get('agentPresets')
  const agentPreset = presets && (await presets.resolve(projections.values.agentPreset ?? undefined)).id
  const { provider, model } = ctx.get('agentDefaultModel').currentSelection()
  // The root context owns the session, so it stays open when this plugin is reloaded or switched off.
  const agents = ctx[Symbol.for('cordis.root')].get('agents')
  const copy = await data.fork(`session-${randomUUID()}`, {
    at: atSeq,
    meta: { origin: 'rewind', parentSession: header.id, ...(agentPreset && { agentPreset }) },
  })
  const { agent } = await agents.createFromData(copy, {
    mode: 'create',
    agentOptions: { provider, model },
    setup: async (agentCtx) => {
      installModelSelection(agentCtx)
      await presets?.mount(agentCtx, agentPreset)
    },
  })
  return agent
}

/**
 * Make the copy that takes the session's place, ending just before a message, and stop the original:
 * two sessions must not work on the same files at once. The page sends the new message in the copy, and
 * archives the original once it shows the copy; before that DSH would show an empty page.
 */
export function rewind(ctx, sessionId, messageId) {
  return withSession(ctx, sessionId, async (session) => {
    const { header, events } = session
    await checkRewind(ctx, header)
    const { atSeq } = cutBefore(events, messageId)
    const agent = await createCopy(ctx, session, atSeq)
    // Messages that were already queued at the cut come after this one, or are this one.
    agent.inbox.clear()

    for (const type of SETTINGS) {
      const current = events.findLast((event) => event.type === type)
      if (current?.seq > atSeq) agent.session.append(type, current.data)
    }
    const titles = ctx.get('sessionTitle')
    const title = events.findLast((event) => event.type === 'session/title')?.data.title
    const copied = titles?.get(agent.session)?.title
    // Without a title the copy starts from scratch, and its first message names it.
    if (copied && copied !== title) titles.rename(agent.session, title)

    const registry = ctx.get('workspaceRegistry')
    await registry.list().find(({ sessionIds }) => sessionIds.includes(sessionId))?.attachSession(agent.id)
    if (registry.pinnedSessionIds.includes(sessionId)) await registry.pinSession(agent.id)

    ctx.get('agents').get(sessionId)?.cancel({ kind: 'user' }, { keepInbox: true })
    return { sessionId: agent.id }
  })
}
