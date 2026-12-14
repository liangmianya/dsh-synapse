import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'

async function mount(t) {
  const dir = await mkdtemp(join(tmpdir(), 'synapse-origin-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let handler
  apply({
    logger: { warn() {}, error() {} },
    sessions: { list: () => [] },
    on: () => () => {},
    effect: fn => fn(),
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile: join(dir, 'state.json'), sessionsDir: join(dir, 'sessions'), autoProjection: false })
  return async (method, path, headers, data) => {
    const req = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))])
    Object.assign(req, { method, url: '/synapse/api' + path, headers: { host: '127.0.0.1:60822', ...headers } })
    const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body ?? '' } }
    await handler(req, res)
    return res
  }
}

test('rejects cross-site browser requests before any API runs', async t => {
  const request = await mount(t)
  for (const origin of ['https://foreign.example', 'http://127.0.0.1:8080', 'http://localhost:60822', 'null']) {
    const created = await request('POST', '/workspaces', { origin, 'content-type': 'text/plain' }, { title: 'foreign' })
    assert.equal(created.status, 403, origin)
    assert.equal((await request('POST', '/reset', { origin })).status, 403, origin)
  }
  const marked = await request('POST', '/workspaces', { 'sec-fetch-site': 'cross-site' }, { title: 'foreign' })
  assert.equal(marked.status, 403)
  const list = JSON.parse((await request('GET', '/workspaces', {})).body)
  assert.equal(list.workspaces.some(workspace => workspace.title === 'foreign'), false)
})

test('keeps same-origin pages and native callers without Origin working', async t => {
  const request = await mount(t)
  assert.equal((await request('POST', '/workspaces', { origin: 'http://127.0.0.1:60822', 'sec-fetch-site': 'same-origin' }, { title: 'page' })).status, 201)
  assert.equal((await request('POST', '/workspaces', {}, { title: 'native' })).status, 201)
  assert.equal((await request('GET', '/info', { 'sec-fetch-site': 'same-origin' })).status, 200)
})
