# Enhanced sessions

A DeepSeek Harness plugin for macOS, Windows and Linux that does three things.

**Fork and Rewind.** Each of your messages gets two buttons next to *Copy*, to go back to that point of
the conversation.

**Session folders.** In the workspaces where you switch it on, every session works in its own folder, such
as `2026-12-25-fix-the-pool-leak`. Your first message names the session and creates the folder before
the model starts, so even its first command runs there.

**Delete session.** Every session's menu gets *Delete session*, whether or not session folders are
on. The session, its subagent sessions and its folder go to the Trash (the Recycle Bin on Windows).

## Use

- Point at one of your messages and choose:
  - **Fork from here** to start a new session from this point. This one stays as it is.
  - **Rewind to here** to change this message and continue from there. Everything from here on is dimmed.

  Both bring the message back to the input box with its attachments. With a rewind nothing
  changes until you send, and the **×** next to the send button cancels it.
- Right-click a workspace and choose **Enable session folders**. New sessions get a folder with their
  first message, older ones with their next message.
- Right-click a session and choose **Delete session**. The dialog asks first, and names the session's
  folder if that goes too.

## Good to know

- Once you send, a rewind continues in a copy, and the original goes to the archive. To undo, restore it
  from there.
- It only changes the conversation. Files that were changed since then stay as they are.
- Work still running in the original stops. A session with scheduled tasks cannot be rewound, because
  archiving it would delete them.
- The model, access mode and name you have now stay, even if you changed them after that message.
- Deleting a session also deletes the archived originals it was rewound from. The dialog says how
  many. One that you restored stays.
- The model gets up to 60 seconds to name the session, loading time included. After that, or if it
  fails, your first five words are used. Until then it is called "New Session".
- An older session keeps its title, and its folder is named after it. Files it made before stay in the
  workspace. In Workspace Write mode it can still read them, but changing them needs your approval.
- A folder keeps its name if you rename the session later.
- A fork works in the same folder as its original. The folder stays until the last session using it is
  deleted.
- A session that is running or has scheduled tasks has to be stopped before it can be deleted.
- On Linux, deleting needs the `gio` command, which most desktops include.
- Windows and Linux are supported but have not been tried on a real machine yet.
- Deleting only ever moves folders this plugin made. Other files in the workspace are left alone.

Two small files keep track of this: `.dsh-session-folders` in a workspace means the switch is on, and
`.dsh-session` in a session folder lists the sessions that use it.

## Install

```sh
dsh plugin --profile desktop add github:nyakaspeter/dsh-enhanced-sessions
```

Then restart DSH. Remove `dsh-session-folders` and `dsh-delete-session` first, since they do the same
jobs. Workspaces where session folders were on stay on.

When there is a newer version, the plugin's page in **Plugins** shows **Update available**. It asks GitHub
for this at most once a day. To update, run the command again and restart DSH.

## Development

To run it from a local copy, add `link:/path/to/dsh-enhanced-sessions` instead of the GitHub address. When
you switch between the two, run `dsh plugin --profile desktop remove dsh-enhanced-sessions` first, or DSH
keeps the old one.

`npm test` runs the tests. `src/rewind.js` is the part for messages, `src/folders.js` the one for folders
and `src/delete.js` the one for deleting. `src/client.js` is everything on the page.

Every push to `master` becomes a release. Give commits [conventional](https://www.conventionalcommits.org)
titles, then run `npm run bump` before pushing. It works out the version from the titles (`feat` and breaking
changes raise the middle number, anything else the last one) and puts it into the last commit. GitHub then
runs the tests on Windows and publishes the release. The steps are in `scripts/release.sh`.

DSH has no API for deleting or rewinding sessions, so parts of the plugin rely on DSH internals. It was built
against 0.3.0-rc.5, tested on 0.4.0-rc.1, and has no version check: a part keeps working as long as what it uses is there, and
Rewind and Delete refuse when they cannot be sure. DSH itself keeps working either way. If something stops
working after a DSH update, check these first:

- `sessionQuery.observeSession`, its `data.fork` and `agents.createFromData`: used to make the copy
- the `conversation.chat.user-actions` slot, and `data-chat-flow-key` in the page: used for the buttons and
  to dim messages
- the `conversation.input.right` slot, and `submit` and `draftSnapshot` of the input box: used to hold a
  rewind until you send
- `sessionTitle.registration.provider`: used to name the session
- the `agentLoop.scope(<id>)` effect: used to close a loaded session
- `sessionPersistence.list` and its `location`: used to find what to delete. DSH's SQLite store has no
  separate files for a session, so Delete refuses there
- `workspaceRegistry.environments.mainDirectory`: used to find the folder of a workspace for the switch
- `workspaceRegistry.headers` and `.sessionPaths`, `sessionProjectionCache.table` and the
  `api-session/removed` event: used to remove a deleted session from DSH's lists
