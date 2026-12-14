import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { zstdCompressSync } from 'node:zlib'
import { WorkspaceStore, apply } from '../index.js'

const body = '记录'.repeat(900)
const tool = { callId: 'call', name: 'shell', arguments: 'argument'.repeat(200), result: 'result'.repeat(200), error: 'error'.repeat(200) }
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'synapse-rework-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
function state(messages, dshSessionId = null, version = 4) {
  return { version, hiddenSessionIds: [], workspaces: [{ id: 'workspace', threads: [{ id: '00000000-0000-0000-0000-000000000001', dshSessionId, messages, pendingProcess: [tool] }] }] }
}
async function writeLog(dir, events) {
  const path = join(dir, 'logs', 'workspace', 'session')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(x => JSON.stringify(x)).join('\n') + '\n')))
}
async function mount(dir, moduleApply = apply) {
  let handler
  moduleApply({ logger: { warn() {}, error() {} }, sessions: { list: () => [] },
    on: () => () => {}, effect: fn => fn(),
    webServer: {
      register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile: join(dir, 'state.json'), sessionsDir: join(dir, 'logs'), autoProjection: false })
  const request = async (method, path, origin, extra = {}, data) => {
    const req = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))])
    Object.assign(req, { method, url: '/synapse/api' + path, headers: { host: '127.0.0.1:60822', ...(origin === undefined ? {} : { origin }), ...extra } })
    const response = { status: 0, headers: {}, body: '', writeHead(status, headers) { this.status = status; this.headers = headers }, end(body) { this.body = body ?? '' } }
    await handler(req, response)
    return response
  }
  await request('GET', '/workspaces', undefined)
  return request
}

test('v4 migration preserves 1800-character manual/imported bodies and unmatched tools', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const original = state([{ id: 'manual', kind: 'assistant', text: body, process: [tool] }, { id: 'bad-seq', sourceSeq: -1, text: body }], 'session')
  await writeFile(file, JSON.stringify(original))
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  const migrated = await store.get('workspace')
  assert.equal(migrated.threads[0].messages[0].text.length, 1800)
  assert.deepEqual(migrated.threads[0].messages[0].process, [tool])
  assert.equal(migrated.threads[0].messages[1].text, body)
  assert.deepEqual(migrated.threads[0].pendingProcess, [tool])
  assert.deepEqual(JSON.parse(await readFile(file + '.v4-backup', 'utf8')), original)
})

test('valid-looking source coordinates without a readable matching event retain full data', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  await writeLog(dir, [{ seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'different' }] } } }])
  const messages = [{ id: 'missing', sourceSeq: 4, kind: 'assistant', text: body, process: [tool] }, { id: 'edited', sourceSeq: 5, kind: 'assistant', text: body }]
  await writeFile(file, JSON.stringify(state(messages, 'session')))
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  const actual = (await store.get('workspace')).threads[0].messages
  assert.deepEqual(actual, messages)
})

test('matching durable source compacts the preview but retains unmatched tool payloads', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  await writeLog(dir, [{ seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: body }] } } }])
  await writeFile(file, JSON.stringify(state([{ id: 'matched', sourceSeq: 4, kind: 'assistant', text: body, process: [tool] }], 'session')))
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  const actual = (await store.get('workspace')).threads[0].messages[0]
  assert.equal(actual.text.length, 281)
  assert.equal(actual.length, 1800)
  assert.deepEqual(actual.process, [tool])
})

test('backup creation failure aborts migration and leaves v4 bytes untouched', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const original = JSON.stringify(state([{ id: 'manual', text: body }]))
  await writeFile(file, original)
  await mkdir(file + '.v4-backup')
  const store = new WorkspaceStore(file)
  await assert.rejects(store.ready, /backup|备份/i)
  await assert.rejects(store.create('blocked'), /backup|备份/i)
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(store.state, undefined)
  const response = await (await mount(dir))('GET', '/workspaces', undefined)
  assert.equal(response.status, 500)
  assert.match(JSON.parse(response.body).error, /backup/i)
})

test('runtime projection keeps the full body and tool data when the source log is absent', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  const session = { id: 'session', header: {}, inheritedEventCount: 0 }
  await store.projectEvents(session, [
    { seq: 0, time: 1, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: body }] } } },
    { seq: 1, time: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'call', name: 'shell', arguments: tool.arguments } },
    { seq: 2, time: 3, type: 'tool/result', data: { turn: 1, step: 1, error: tool.error, message: { source: { callId: 'call' }, content: [{ type: 'text', text: tool.result }] } } },
  ])
  await store.flush()
  const saved = JSON.parse(await readFile(file, 'utf8')).workspaces[0].threads[0].messages[0]
  assert.equal(saved.text.length, 1800)
  assert.equal(saved.process[0].arguments, tool.arguments)
  assert.equal(saved.process[0].result, tool.result)
  assert.equal(saved.process[0].error, tool.error)
})

test('body API uses retained full content when source lookup cannot reconstruct it', async t => {
  const dir = await directory(t)
  await writeFile(join(dir, 'state.json'), JSON.stringify(state([{ id: 'retained', sourceSeq: 4, kind: 'assistant', text: body, process: [tool] }], 'session', 5)))
  const response = await (await mount(dir))('GET', '/threads/00000000-0000-0000-0000-000000000001/full', undefined)
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body).messages['4']
  assert.equal(payload.text, body)
  assert.equal(payload.local, true)
  assert.equal(payload.previewOnly, false)
})

test('runtime projection compacts only matching durable bodies and tool fields', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const events = [
    { seq: 0, time: 1, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: body }] } } },
    { seq: 1, time: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'call', name: 'shell', arguments: tool.arguments } },
    { seq: 2, time: 3, type: 'tool/result', data: { turn: 1, step: 1, message: { source: { callId: 'call' }, content: [{ type: 'text', text: tool.result }] } } },
  ]
  await writeLog(dir, events)
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  await store.projectEvents({ id: 'session', header: {} }, events)
  await store.flush()
  const saved = JSON.parse(await readFile(file, 'utf8')).workspaces[0].threads[0].messages[0]
  assert.equal(saved.text.length, 281)
  assert.equal(saved.length, 1800)
  assert.equal(saved.process[0].arguments, undefined)
  assert.equal(saved.process[0].result, undefined)
  assert.equal(saved.process[0].status, 'done')
})

test('partially written source logs cannot authorize discarding old bodies', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const event = { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: body }] } } }
  const path = join(dir, 'logs', 'workspace', 'session')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n{')))
  await writeFile(file, JSON.stringify(state([{ id: 'partial', kind: 'assistant', sourceSeq: 4, text: body }], 'session')))
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  assert.equal((await store.get('workspace')).threads[0].messages[0].text, body)
})

test('runtime keeps a complete structured tool error without a durable log', async t => {
  const dir = await directory(t), file = join(dir, 'state.json')
  const store = new WorkspaceStore(file, { sessionsDir: join(dir, 'logs') })
  const error = { name: 'Failure', message: 'failed', stack: 'trace'.repeat(600), cause: { detail: body } }
  await store.projectEvents({ id: 'session', header: {} }, [
    { seq: 1, time: 1, type: 'tool/result', data: { callId: 'call', error, message: { source: { callId: 'call' }, content: [] } } },
  ])
  await store.flush()
  const saved = JSON.parse(await readFile(file, 'utf8')).workspaces[0].threads[0]
  assert.deepEqual(saved.pendingProcess[0].error, error)
})
