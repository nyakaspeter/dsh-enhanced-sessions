import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { MARKER } from '../src/folders.js'
import { apply } from '../src/index.js'

/** Calls the route of the switch as the page does. */
async function flip(workspaceRegistry, body) {
  const routes = {}
  apply({
    on() {},
    effect: (run) => run(),
    webServer: { register: ({ path, handler }) => { routes[path] = handler } },
    workspaceRegistry,
  })
  const req = Object.assign(Readable.from([JSON.stringify(body)]), { method: 'POST' })
  const res = { writeHead(status) { this.status = status }, end(text) { this.body = JSON.parse(text) } }
  await routes['/enhanced-sessions/folders'](req, res)
  return { status: res.status, ...res.body }
}

for (const [version, registry] of [
  ['0.4', (root) => ({
    list: () => [{ id: 'w1', defaultEnvironmentId: 'e1' }],
    environments: { mainDirectory: (id) => (id === 'e1' ? root : undefined) },
  })],
  ['0.3', (root) => ({ list: () => [{ id: 'w1', path: root }] })],
]) {
  test(`the switch turns session folders on and off in DSH ${version}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'enhanced-sessions-'))
    const set = (on) => flip(registry(root), { workspaceId: 'w1', on })
    assert.deepEqual(await set(), { status: 200, on: false })
    assert.deepEqual(await set(true), { status: 200, on: true })
    assert.ok(existsSync(join(root, MARKER)))
    assert.deepEqual(await set(), { status: 200, on: true })
    assert.deepEqual(await set(false), { status: 200, on: false })
    assert.ok(!existsSync(join(root, MARKER)))
  })
}
