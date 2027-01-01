window.__ModuleLoader__.load({
  id: 'dsh-enhanced-sessions',
  factory(require) {
    const React = require('react')
    const { Button, IconBranchOutlineRegular, IconCloseOutlineMedium, Modal, Tag, Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    async function request(path, body, signal) {
      const response = await fetch(new URL(`enhanced-sessions/${path}`, document.baseURI), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      if (!response.ok) {
        const { error } = await response.json().catch(() => ({}))
        throw new Error(error ?? `DSH answered with error ${response.status}. Restarting it may help.`)
      }
      return response
    }
    const post = async (...args) => (await request(...args)).json()

    const FOLDER = 'M3 9.5A2.5 2.5 0 0 1 5.5 7h7l3 3.5h15A2.5 2.5 0 0 1 33 13v13.5a2.5 2.5 0 0 1-2.5 2.5h-25A2.5 2.5 0 0 1 3 26.5z'
    const folderIcon = (mark) => () => h('svg', {
      width: 16, height: 16, viewBox: '0 0 36 36', 'aria-hidden': true,
      fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
    }, h('path', { d: FOLDER }), h('path', { d: mark }))
    const icons = {
      'enhanced-sessions.enable': folderIcon('M12 19l4 4 8-9'),
      'enhanced-sessions.disable': folderIcon('M14 16.5l8 8M22 16.5l-8 8'),
    }

    /** Opens the delete dialog for a session; set while the dialog component is mounted. */
    let askToDelete

    function DeleteDialog({ onDeleted, onFailed }) {
      const [session, setSession] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      React.useEffect(() => {
        askToDelete = setSession
        return () => { askToDelete = undefined }
      }, [])

      const close = () => {
        if (busy) return
        setSession(null)
        setError(null)
      }
      const confirm = async () => {
        setBusy(true)
        setError(null)
        try {
          await post('delete', { sessionId: session.sessionId })
          onDeleted(session.sessionId)
          setSession(null)
        } catch (reason) {
          setError(reason.message)
          onFailed()
        }
        setBusy(false)
      }

      const danger = { color: 'var(--dsw-alias-state-error-primary)' }
      const small = { fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-secondary)' }
      const versions = session?.versions
      const also = [session?.folder, versions > 0 && `${versions} earlier version${versions > 1 ? 's' : ''} from rewinding`].filter(Boolean)
      return h(Modal, {
        open: session !== null,
        onClose: close,
        closeLabel: 'Close',
        title: 'Delete session',
        description: `Move “${session?.displayTitle}” to the Trash?${also.length > 0 ? ' This also deletes:' : ''}`,
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', disabled: busy, onClick: close }, 'Cancel'),
          h(Button, { variant: 'outline', disabled: busy, onClick: confirm, style: danger }, 'Move to Trash')),
      },
      // Anything but undefined, even null, makes the dialog add an empty body.
      also.length > 0 || error ? h('div', { style: small },
        also.map((item) => h('div', { key: item }, item)),
        error && h('div', { role: 'alert', style: { ...danger, marginTop: also.length > 0 ? 8 : 0 } }, error)) : undefined)
    }

    // The buttons match DSH's own beside them. What a waiting rewind would take out is dimmed.
    const STYLES = `
      .enhanced-sessions-action {
        display: inline-flex; align-items: center; justify-content: center; padding: 6px;
        width: calc(28px + var(--dsh-content-font-delta, 0px)); height: calc(28px + var(--dsh-content-font-delta, 0px));
        border: none; border-radius: var(--dsw-radius-sm); background: transparent;
        color: var(--dsw-alias-label-tertiary); cursor: pointer;
      }
      .enhanced-sessions-action svg {
        width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px));
      }
      .enhanced-sessions-action:disabled { opacity: 0.4; cursor: default; }
      @media (hover: hover) {
        .enhanced-sessions-action:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary);
        }
      }
      /* The tooltip's first line names the action, the rest describes it. */
      .enhanced-sessions-action + [role='tooltip'] > * { font-size: 11px; line-height: 16px; }
      .enhanced-sessions-action + [role='tooltip'] > *::first-line { font-size: 13px; line-height: 20px; }
      [data-enhanced-sessions-rewind], [data-enhanced-sessions-rewind] ~ * { opacity: 0.4; transition: opacity 0.15s; }
      /* Sized like Send. DSH leaves two gaps before it, one for an empty slot: this keeps 8px of them. */
      .enhanced-sessions-cancel {
        order: 1; display: grid; place-items: center; flex: none; width: 32px; height: 32px; margin-right: -16px;
        border: none; border-radius: 999px; corner-shape: round; cursor: pointer;
        background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-label-on-color);
      }
      @container (max-width: 560px) {
        .enhanced-sessions-cancel { margin-right: -8px; }
      }
      @media (hover: hover) {
        .enhanced-sessions-cancel:hover { filter: brightness(0.9); }
      }
    `

    const rewindIcon = h('svg', {
      viewBox: '0 0 16 16', 'aria-hidden': true,
      fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round',
    }, h('path', { d: 'M2.5 2.5v3.6h3.6' }), h('path', { d: 'M2.8 6.1a5.6 5.6 0 1 1-.4 2.6' }))

    /** Shown left of Send while a rewind waits. For that long, sending goes to the rewind. */
    function CancelRewind({ sessionId, useWaiting, takeOverSend, cancelRewind }) {
      const messageId = useWaiting(sessionId)
      React.useLayoutEffect(() => (messageId ? takeOverSend(sessionId, messageId) : undefined), [sessionId, messageId])
      return messageId
        ? h(Tooltip, { label: 'Cancel rewind', side: 'top', delayMs: 500, portal: true },
          h('button', {
            type: 'button', className: 'enhanced-sessions-cancel', 'aria-label': 'Cancel rewind', onClick: () => cancelRewind(sessionId),
          }, h(IconCloseOutlineMedium, { size: 14 })))
        : null
    }

    function MessageActions({ sessionId, messageId, useAccess, useSessions, useWaiting, fork, startRewind, onFailed }) {
      const allowed = useAccess('session/fork')
      const origin = useSessions(({ byId }) => byId[sessionId]?.origin)
      const waiting = useWaiting(sessionId) === messageId
      const first = React.useRef(null)
      const [busy, setBusy] = React.useState(false)
      React.useLayoutEffect(() => {
        const row = waiting && first.current?.closest('[data-chat-flow-key]')
        if (!row) return undefined
        row.dataset.enhancedSessionsRewind = ''
        return () => { delete row.dataset.enhancedSessionsRewind }
      }, [waiting])
      if (!allowed || origin === 'subagent' || origin === 'side') return null

      const run = (action) => async () => {
        setBusy(true)
        try {
          await action(sessionId, messageId)
        } catch (error) {
          onFailed(sessionId, error)
        }
        setBusy(false)
      }
      const button = (label, hint, icon, action, more) => h(Tooltip, { label: `${label}\n${hint}`, side: 'bottom', maxWidth: 250 },
        h('button', {
          type: 'button', className: 'enhanced-sessions-action', 'aria-label': label, disabled: busy, onClick: run(action), ...more,
        }, icon))
      return h(React.Fragment, null,
        button('Fork from here', 'Starts a new session from this point. This one stays as it is.',
          h(IconBranchOutlineRegular), fork, { ref: first }),
        button('Rewind to here', 'Brings this message back to the input box. Sending it replaces everything from here on.',
          rewindIcon, startRewind))
    }

    // DSH only looks for new versions of plugins from its catalog and npm. This asks GitHub, at most once a day.
    const RELEASES = 'https://api.github.com/repos/nyakaspeter/dsh-enhanced-sessions/releases/latest'
    const CHECKED = 'dsh-enhanced-sessions.latest-release'
    const latestRelease = async () => {
      const known = JSON.parse(localStorage.getItem(CHECKED) ?? 'null')
      if (known && Date.now() - known.checkedAt < 24 * 60 * 60 * 1000) return known
      const response = await fetch(RELEASES)
      if (!response.ok) throw new Error(`GitHub answered with error ${response.status}`)
      const { tag_name: tag, html_url: url } = await response.json()
      const release = { version: tag.replace(/^v/, ''), url, checkedAt: Date.now() }
      localStorage.setItem(CHECKED, JSON.stringify(release))
      return release
    }

    /** Next to the version on this plugin's page, when there is a newer one. */
    function UpdateTag({ subject }) {
      const installed = subject.kind === 'bundle' && subject.pkg.name === 'dsh-enhanced-sessions' ? subject.pkg.version : undefined
      const [release, setRelease] = React.useState(null)
      React.useEffect(() => {
        if (installed) latestRelease().then(setRelease, () => {}) // no answer, no tag
      }, [installed])
      if (!installed || !release || release.version.localeCompare(installed, 'en', { numeric: true }) <= 0) return null
      return h('a', {
        href: release.url, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' },
        title: 'Open the release page. To update, add the address of the repository again and restart DSH.',
      }, h(Tag, { tone: 'info' }, `Update available: v${release.version}`))
    }

    // DSH 0.4's ProjectRow prefers the creation directory over the live working directory.
    // Adapt only its view of the session and environment. The workspace itself stays put.
    function SessionFolderRow({ ProjectRow, ...props }) {
      const { sessionId, useProjection, useWorkspaces, useSessions, useEnvironments } = props
      const cwd = useProjection('workingDirectory')
      const root = useWorkspaces(({ items }) => items.find(w => w.sessionIds.includes(sessionId))?.path)
      const prefix = root?.replace(/[/\\]*$/, '')
      const child = root && cwd?.startsWith(prefix) ? cwd.slice(prefix.length) : ''
      // Leave worktrees and other manual directory changes to DSH.
      const moved = /^[/\\]\d{4}-\d{2}-\d{2}(?:-[^/\\]+)?$/.test(child)
      return h(ProjectRow, {
        ...props,
        useSessions(select) {
          return useSessions(snapshot => {
            const session = snapshot.byId[sessionId]
            if (!moved || !session) return select(snapshot)
            return select({ ...snapshot, byId: { ...snapshot.byId, [sessionId]: { ...session, cwd } } })
          })
        },
        useEnvironments(select) {
          // Don't list the replaced workspace root again as an additional folder.
          const resources = useEnvironments(select)
          return React.useMemo(() => moved && Array.isArray(resources)
            ? resources.filter(resource => resource.path !== root)
            : resources, [resources, moved, root])
        },
      })
    }

    return {
      inject: ['contextMenus', 'slots'],
      apply(ctx) {
        const rows = 'conversation.session.panel.environment.row'
        ctx.slots.inject(rows, () => {
          // The panel may declare the slot before registering its own row.
          let unsubscribe, remove
          const install = () => {
            const project = ctx.slots.entries?.(rows).find(entry => entry.options.id === 'project')
            if (!project) return
            unsubscribe?.()
            if ((project.options.priority ?? 0) !== 0 || !project.inject) return
            remove = ctx.slots.register({
              name: rows, ...project.options, priority: -1, locale: project.locale, inject: project.inject,
            }, props => h(SessionFolderRow, { ...props, ProjectRow: project.component }))
          }
          unsubscribe = ctx.slots.subscribe?.(rows, install)
          install()
          return () => { unsubscribe?.(); remove?.() }
        })

        ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({ name: 'plugins.detail.badge', id: 'dsh-enhanced-sessions' }, UpdateTag))

        ctx.slots.inject('contextMenu.icon', function* () {
          for (const [key, icon] of Object.entries(icons)) yield ctx.slots.register({ name: 'contextMenu.icon', key }, icon)
        })

        ctx.effect(() => ctx.contextMenus.register({
          id: 'enhanced-sessions.folders',
          target: 'workspace',
          order: 210,
          resolve: async ({ workspaceId }, signal) => {
            const { on } = await post('folders', { workspaceId }, signal)
            return [{
              id: 'toggle',
              label: on ? 'Disable session folders' : 'Enable session folders',
              icon: { key: on ? 'enhanced-sessions.disable' : 'enhanced-sessions.enable' },
              run: () => post('folders', { workspaceId, on: !on }),
              failureLabel: 'Could not change session folders.',
            }]
          },
        }))

        // As DSH does after archiving the open session.
        const onDeleted = (sessionId) => {
          const main = ctx.get('uiWorkspace')
          if (main?.mainReference?.sessionId === sessionId) main.clearMain()
        }
        // The session may already be closed, which drops it from the sidebar although it still exists.
        const onFailed = () => ctx.get('sessions')?.refresh()
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'enhanced-sessions.delete' },
          () => h(DeleteDialog, { onDeleted, onFailed }),
        ))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'enhanced-sessions.delete',
          target: 'session',
          order: 700,
          resolve: (session) => [{
            id: 'delete',
            label: 'Delete session',
            icon: { key: 'workspace.delete' },
            danger: true,
            afterContent: true,
            run: async () => {
              askToDelete({ ...session, ...await post('delete-preview', { sessionId: session.sessionId }) })
            },
            failureLabel: 'Could not read what this session would delete.',
          }],
        }))

        const composer = (sessionId) => ctx.get('conversation').input.for(ctx.get('sessions').scope(sessionId))

        const open = async (sessionId) => {
          const sessions = ctx.get('sessions')
          // DSH announces a new session to the page separately, which can take a moment longer.
          if (!sessions.list.getSnapshot().byId[sessionId]) await sessions.refresh()
          ctx.get('uiWorkspace').openSession(sessionId)
        }
        const attach = (sessionId, files) => {
          const ids = ctx.get('conversation').createDrafts(sessionId, files, true).map(({ id }) => id)
          composer(sessionId).addAttachments(ids)
          return ids
        }
        const clear = (sessionId) => {
          const input = composer(sessionId)
          input.setDraft('')
          for (const id of input.state.getSnapshot().attachmentIds) {
            if (input.removeAttachment(id)) ctx.get('conversation').releaseDraftAttachment(id)
          }
        }
        const filesOf = (sessionId, messageId, attachments) => Promise.all(attachments.map(async ({ name, type }, index) => {
          const response = await request('attachment', { sessionId, messageId, index })
          return new File([await response.blob()], name, { type })
        }))

        const fork = async (sessionId, messageId) => {
          const { atSeq, atStart, text, attachments } = await post('message', { sessionId, messageId })
          const files = await filesOf(sessionId, messageId, attachments)
          // Nothing is left to name a fork from the start after, so it begins as untitled as a new session.
          const forkId = atStart
            ? await ctx.get('sessions').fork({ sessionId, atSeq })
            : await ctx.get('uiWorkspace').forkSession(sessionId, undefined, { atSeq })
          await post('clear-queue', { sessionId: forkId })
          await open(forkId)
          composer(forkId).setDraft(text)
          attach(forkId, files)
          composer(forkId).focus()
        }

        // By session: the message a rewind waits to go back to. DSH keeps the text in the input box across a
        // reload, so this is stored as well.
        const STORED = 'dsh-enhanced-sessions.rewind'
        const waiting = () => JSON.parse(localStorage.getItem(STORED) ?? '{}')
        const listeners = new Set()
        const setWaiting = (sessionId, messageId) => {
          localStorage.setItem(STORED, JSON.stringify({ ...waiting(), [sessionId]: messageId }))
          for (const listener of listeners) listener()
        }
        const subscribe = (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
        const useWaiting = (sessionId) => React.useSyncExternalStore(subscribe, () => waiting()[sessionId])

        /** Whether this DSH version has the place for `CancelRewind`. */
        let canCancel = false
        /** By session: the text a rewind put into the input box, to tell it from what the user wrote. */
        const brought = new Map()
        const startRewind = async (sessionId, messageId) => {
          const input = composer(sessionId)
          // Without these the message would be sent as an ordinary one.
          if (!canCancel || !input.submit) throw new Error('This DSH version cannot rewind. Use Fork from here.')
          const { draft, attachmentIds } = input.state.getSnapshot()
          const untouched = waiting()[sessionId] && draft === brought.get(sessionId)
          if (!untouched && (draft.trim() || attachmentIds.length > 0)) {
            throw new Error('Send or clear what is in the input box first.')
          }
          const { text, attachments } = await post('message', { sessionId, messageId, toRewind: true })
          const files = await filesOf(sessionId, messageId, attachments)
          clear(sessionId)
          input.setDraft(text)
          attach(sessionId, files)
          input.focus()
          brought.set(sessionId, input.state.getSnapshot().draft)
          setWaiting(sessionId, messageId)
        }
        const cancelRewind = (sessionId) => {
          setWaiting(sessionId, undefined)
          clear(sessionId)
          composer(sessionId).focus()
        }

        /** Every send goes through `submit` of the session's input box, so a waiting rewind steps in there. */
        const takeOverSend = (sessionId, messageId) => {
          const input = composer(sessionId)
          const send = input.submit
          let sending = false
          input.submit = async (...args) => {
            const { draft, attachmentIds, claim } = input.state.getSnapshot()
            // DSH refuses these itself: an empty message, and attachments for a command that takes none.
            const refused = attachmentIds.length > 0 ? claim && !claim.attachments : !draft.trim()
            if (refused) return send.apply(input, args)
            if (sending) return undefined
            sending = true
            try {
              await sendRewind(sessionId, messageId)
            } catch (error) {
              input.notify('error', error.message)
            }
            sending = false
            return undefined
          }
          return () => { input.submit = send }
        }
        const sendRewind = async (sessionId, messageId) => {
          const input = composer(sessionId)
          // The text with its file and command chips.
          const { draft: text, attachmentIds } = input.state.getSnapshot()
          const draft = input.draftSnapshot ?? text
          const files = ctx.get('conversation').resolveDraftAttachments(attachmentIds)
            .map(({ file }) => file)
          const { sessionId: copyId } = await post('rewind', { sessionId, messageId })
          setWaiting(sessionId, undefined)
          clear(sessionId)
          await open(copyId)
          const copy = composer(copyId)
          copy.setDraft(draft)
          await uploaded(attach(copyId, files))
          copy.submit()
          await ctx.get('uiWorkspace').archiveSession(sessionId, { stopActivity: true })
        }
        const uploaded = (ids) => new Promise((resolve) => {
          const { fileUploads } = ctx.get('conversation')
          const check = () => {
            const uploads = fileUploads.getSnapshot()
            if (ids.some((id) => uploads[id]?.status === 'uploading')) return
            stop()
            resolve()
          }
          const stop = fileUploads.subscribe(check)
          check()
        })

        const onActionFailed = (sessionId, error) => composer(sessionId).notify('error', error.message)

        ctx.effect(() => {
          const style = document.head.appendChild(document.createElement('style'))
          style.textContent = STYLES
          return () => style.remove()
        })
        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register(
          { name: 'conversation.chat.user-actions', id: 'enhanced-sessions' },
          (props) => h(MessageActions, { ...props, useWaiting, fork, startRewind, onFailed: onActionFailed }),
        ))
        ctx.slots.inject('conversation.input.right', () => {
          canCancel = true
          return ctx.slots.register(
            { name: 'conversation.input.right', id: 'enhanced-sessions' },
            (props) => h(CancelRewind, { ...props, useWaiting, takeOverSend, cancelRewind }),
          )
        })
      },
    }
  },
})
