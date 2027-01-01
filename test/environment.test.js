import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
const rows = 'conversation.session.panel.environment.row'

// Model DSH 0.4's ProjectRow, including its preference for the creation directory.
function ProjectRow({ useSessions, useProjection, useEnvironments }) {
  const path = useSessions(s => s.byId.one?.cwd) ?? useProjection('workingDirectory')
  const others = useEnvironments(list => list[0].resources).map(r => r.path).filter(p => p !== path)
  return [path, ...others]
}

function panel(root) {
  const React = {
    createElement: (component, props) => typeof component === 'function' ? component(props) : null,
    useMemo: fn => fn(),
  }
  const entries = []
  let changed, render
  const slots = {
    inject(name, run) { if (name === rows) run() },
    entries: () => entries,
    subscribe(name, fn) { changed = fn; return () => { changed = undefined } },
    register(options, component) {
      assert.equal(options.id, 'project')
      assert.equal(options.priority, -1)
      render = component
    },
  }
  const load = ({ factory }) => factory(() => React).apply({ slots, effect() {} })
  new Function('window', source)({ __ModuleLoader__: { load } })
  entries.push({ options: { id: 'project' }, component: ProjectRow, inject() {} })
  changed()
  const original = { byId: { one: { cwd: root } } }
  return cwd => render({
    sessionId: 'one',
    useProjection: key => key === 'workingDirectory' ? cwd : null,
    useWorkspaces: select => select({ items: [{ sessionIds: ['one'], path: root }] }),
    useSessions: select => select(original),
    useEnvironments: select => select([{ resources: [{ path: root }, { path: 'extra' }] }]),
  })
}

test('Environment follows the move without duplicating the workspace or losing other folders', () => {
  const root = String.raw`C:\Users\Peter\default-workspace`
  const show = panel(root)
  assert.deepEqual(show(null), [root, 'extra'])
  const folder = root + '\\2026-12-25-does-it-work-now-2'
  assert.deepEqual(show(folder), [folder, 'extra'])
  assert.deepEqual(show(root), [root, 'extra'])
})

test('date-only session folders work, unrelated moves keep DSH behavior', () => {
  const show = panel('/workspace')
  assert.deepEqual(show('/workspace/2026-12-25'), ['/workspace/2026-12-25', 'extra'])
  for (const path of ['/workspace/worktree', '/workspace/2026-12-25-a/sub', '/workspace2/2026-12-25-a']) {
    assert.deepEqual(show(path), ['/workspace', 'extra'])
  }
})
