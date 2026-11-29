import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { Agent, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, WorkspaceStore } from '../index.js'

// Use real IncomingMessage/ServerResponse and TCP keep-alive. A Readable double
// cannot prove that unread bytes are drained or that the next request is safe.
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-http-body-'))
  const dataFile = join(directory, 'state.json')
  const sessions = Array.from({ length: 650 }, (_, i) => ({
    id: `session-${i}-${'id'.repeat(32)}`,
    title: `${i}：中文标题😀`.repeat(40),
    cwd: `C:\\项目\\${'目录'.repeat(30)}`,
  }))
  // Seed once so bulk HTTP sync exercises parsing against an unchanged graph,
  // without leaving the mounted store's deferred save timer behind at teardown.
  const store = new WorkspaceStore(dataFile)
  await store.syncSessions(sessions)
  clearTimeout(store.flushTimer)
  store.flushTimer = null
  await store.flush()
  let handler
  const errors = []
  apply({
    logger: { warn() {}, error: error => errors.push(error) },
    sessions: { list: () => [] },
    effect: effect => effect(),
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile, autoProjection: false })
  let connections = 0
  const server = createServer((req, res) => { void handler(req, res) })
  server.on('connection', () => { connections++ })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  t.after(async () => {
    agent.destroy()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const send = (path, body = '', { chunked = false, host, declaredLength, stall = false } = {}) => {
    let upload
    let receivingResponse = false
    const result = new Promise((resolve, reject) => {
      upload = request({
        hostname: '127.0.0.1', port: server.address().port, path, agent,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(host ? { host } : {}),
          ...(!chunked ? { 'content-length': declaredLength ?? Buffer.byteLength(body) } : {}),
        },
      }, res => {
        receivingResponse = true
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => resolve({
          status: res.statusCode, headers: res.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          reusedSocket: upload.reusedSocket,
        }))
      })
      // A server may deliberately close while an oversized upload still has
      // queued writes. Let its response finish; response errors are handled
      // separately rather than replacing a valid 400 with a write-side EPIPE.
      upload.on('error', error => { if (!receivingResponse) reject(error) })
      if (chunked) {
        const bytes = Buffer.from(body)
        for (let offset = 0; offset < bytes.length; offset += 8 * 1024) upload.write(bytes.subarray(offset, offset + 8 * 1024))
      } else upload.write(body)
      if (!stall) upload.end()
    })
    return { result, upload }
  }
  return { send, sessions, server, connections: () => connections, errors }
}

test('bulk routes accept 650 Chinese sessions and selectors above 32 KiB', async t => {
  const { send, sessions, errors } = await fixture(t)
  const body = JSON.stringify({ sessions, removedSessionIds: [] })
  assert.ok(Buffer.byteLength(body) > 32 * 1024)
  assert.ok(Buffer.byteLength(body) < 4 * 1024 * 1024)
  assert.equal((await send('/synapse/api/sessions/sync', body).result).status, 200)
  const query = JSON.stringify({ sessionIds: sessions.map(row => row.id) })
  assert.ok(Buffer.byteLength(query) > 32 * 1024)
  const selected = await send('/synapse/api/threads/query', query).result
  assert.equal(selected.status, 200)
  assert.equal(selected.body.threads.length, 650)
  assert.deepEqual(errors, [])
})

test('repeated rejected bodies are drained and the same TCP connection remains usable', async t => {
  const { send, connections, errors } = await fixture(t)
  const oversized = JSON.stringify({ title: '中'.repeat(80 * 1024) })
  for (let i = 0; i < 25; i++) {
    const rejected = await send('/synapse/api/workspaces', oversized).result
    assert.equal(rejected.status, 400)
    assert.equal(rejected.headers.connection, 'keep-alive')
    assert.match(rejected.body.error, /过大/)
    const valid = await send('/synapse/api/threads/query', '{"sessionIds":[]}').result
    assert.equal(valid.status, 200)
    assert.equal(valid.reusedSocket, true)
  }
  assert.equal(connections(), 1)
  assert.deepEqual(errors, [])
})

test('chunked oversized and malformed requests leave no unread tail on keep-alive', async t => {
  const { send, connections } = await fixture(t)
  assert.equal((await send('/synapse/api/workspaces', JSON.stringify({ title: 'x'.repeat(240 * 1024) }), { chunked: true }).result).status, 400)
  assert.equal((await send('/synapse/api/workspaces', '{"title":', { chunked: true }).result).status, 400)
  assert.equal((await send('/synapse/api/sessions/sync', 'null').result).status, 400)
  const valid = await send('/synapse/api/threads/query', '{"sessionIds":[]}').result
  assert.equal(valid.status, 200)
  assert.equal(valid.reusedSocket, true)
  assert.equal(connections(), 1)
})

test('bulk requests above 4 MiB are rejected after draining, and Host checks still apply', async t => {
  const { send, connections } = await fixture(t)
  const oversized = JSON.stringify({ sessions: [], padding: 'x'.repeat(4 * 1024 * 1024) })
  assert.equal((await send('/synapse/api/sessions/sync', oversized, { chunked: true }).result).status, 400)
  assert.equal((await send('/synapse/api/threads/query', '{"sessionIds":[]}', { host: 'untrusted.example' }).result).status, 403)
  assert.equal((await send('/synapse/api/threads/query', '{"sessionIds":[]}').result).status, 200)
  assert.equal(connections(), 1)
})

test('an upload declared above the drain cap receives an explicit close response', async t => {
  const { send, connections } = await fixture(t)
  const { result, upload } = send('/synapse/api/sessions/sync', '{', { declaredLength: 16 * 1024 * 1024 + 1, stall: true })
  const rejected = await result
  upload.destroy()
  assert.equal(rejected.status, 400)
  assert.equal(rejected.headers.connection, 'close')
  assert.equal((await send('/synapse/api/threads/query', '{"sessionIds":[]}').result).status, 200)
  assert.equal(connections(), 2)
})

test('a stalled upload times out and closes without changing host socket timeouts', async t => {
  const { send, server } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const arriving = once(server, 'request')
  const { result, upload } = send('/synapse/api/sessions/sync', '{', { declaredLength: 100, stall: true })
  const [incoming] = await arriving
  const hostTimeout = incoming.socket.timeout
  t.mock.timers.tick(15_000)
  const rejected = await result
  upload.destroy()
  assert.equal(rejected.status, 400)
  assert.equal(rejected.headers.connection, 'close')
  assert.match(rejected.body.error, /超时/)
  assert.equal(incoming.socket.timeout, hostTimeout)
  t.mock.timers.reset()
})

test('a chunked upload that crosses the drain cap also closes explicitly', async t => {
  const { send } = await fixture(t)
  const rejected = await send('/synapse/api/sessions/sync', 'x'.repeat(16 * 1024 * 1024 + 1), { chunked: true }).result
  assert.equal(rejected.status, 400)
  assert.equal(rejected.headers.connection, 'close')
})
