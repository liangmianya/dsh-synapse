import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply, WorkspaceStore } from '../index.js'

async function fixture(t, llm) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-review-api-'))
  const dataFile = join(directory, 'state.json')
  const events = [
    { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '总预算 1400' }] } },
    { seq: 1, type: 'tool/call', data: { callId: 'budget', name: 'calculate', arguments: '{"budget":1400,"unit":"person"}' } },
    { seq: 2, type: 'tool/result', data: { message: { source: { callId: 'budget' }, content: [{ type: 'text', text: '总价 9800' }] } } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '测试推理：把预算理解为每人 1400。' }, { type: 'text', text: '人均 1400，合计 9800' }] } } },
    { seq: 4, type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
  for (const event of events) event.time = event.seq + 1
  const session = { id: 's', header: { cwd: '/example' }, snapshotEvents: () => events }
  const store = new WorkspaceStore(dataFile)
  await store.projectSession(session); await store.flush()
  const thread = (await store.threadsForSessions(['s']))[0]
  const workspace = (await store.list())[0]
  let handler
  const sessions = [session]
  apply({ llm, sessions: { list: () => sessions }, effect: fn => fn(), logger: { warn() {}, error() {} },
    inject(_deps, apply) { apply(this) }, systemPrompt: { context() {} }, on() {},
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile, autoProjection: false })
  t.after(() => rm(directory, { recursive: true, force: true }))
  async function request(path, method = 'GET', data, host = 'localhost') {
    const req = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))])
    Object.assign(req, { url: `/synapse/api/reviews${path}`, method, headers: { host, 'content-type': 'application/json' } })
    let status, body
    await handler(req, { writeHead(code) { status = code }, end(value) { body = JSON.parse(value) } })
    return { status, body }
  }
  return { dataFile, request, events, thread, workspace, sessions }
}

test('review API anchors evidence without changing original graph and rejects foreign quotes', async t => {
  const f = await fixture(t)
  const before = await readFile(f.dataFile, 'utf8')
  const path = `/source?threadId=${f.thread.id}&sourceSeq=3`
  const source = await f.request(path)
  assert.equal(source.status, 200)
  assert.equal(source.body.source.question, '总预算 1400')
  assert.equal(source.body.source.tools[0].callId, 'budget')
  const tool = await f.request(`${path}&callId=budget`)
  assert.match(tool.body.source.text, /unit/)
  assert.equal((await f.request(`${path}&callId=missing`)).status, 400)
  const input = { threadId: f.thread.id, sourceSeq: 3, quote: '合计 9800', category: 'requirement', scope: 'session', issue: '预算错误', reason: '原话总预算', expected: '不超预算', prevention: '先核对预算单位' }
  assert.equal((await f.request('', 'POST', { ...input, quote: '捏造文本' })).status, 400)
  const created = await f.request('', 'POST', input)
  assert.equal(created.status, 201)
  const item = created.body.review
  assert.equal((await f.request(`/${item.id}/prompt`, 'POST', { revision: 1, action: 'correction' })).status, 400)
  assert.equal((await f.request(`/${item.id}`, 'PATCH', { revision: 1, status: 'confirmed', enabled: true })).status, 200)
  const rules = await f.request(`/rules?workspaceId=${f.workspace.id}&sessionId=s`)
  assert.match(rules.body.text, /先核对预算单位/)
  assert.equal((await f.request(`/rules?workspaceId=${f.workspace.id}&sessionId=other`)).body.text, '')
  assert.equal((await f.request(`?workspaceId=${f.workspace.id}`, 'GET', undefined, 'evil.example')).status, 403)
  assert.equal(await readFile(f.dataFile, 'utf8'), before)
})

test('reasoning evidence is kept separate, validated against the correct source, and persisted immutably', async t => {
  const f = await fixture(t)
  const before = await readFile(f.dataFile, 'utf8')
  const path = `/source?threadId=${f.thread.id}&sourceSeq=3`
  const answer = (await f.request(path)).body.source
  const reasoning = (await f.request(`${path}&sourcePart=reasoning`)).body.source
  assert.equal(answer.hasReasoning, true)
  assert.doesNotMatch(answer.text, /测试推理/)
  assert.equal(reasoning.text, '测试推理：把预算理解为每人 1400。')
  assert.equal(reasoning.sourcePart, 'reasoning')
  assert.equal((await f.request(`${path}&sourcePart=reasoning&callId=budget`)).status, 400)
  assert.equal((await f.request(`${path}&sourcePart=secret`)).status, 400)
  const input = { threadId: f.thread.id, sourceSeq: 3, sourcePart: 'reasoning', category: 'reasoning', scope: 'session', quote: '把预算理解为每人 1400', issue: '预算含义错误', reason: '任务说的是总预算', expected: '先确认预算单位', prevention: '不得把总额当成人均' }
  assert.equal((await f.request('', 'POST', { ...input, quote: '合计 9800' })).status, 400)
  assert.equal((await f.request('', 'POST', { ...input, sourcePart: 'answer' })).status, 400)
  const created = await f.request('', 'POST', input)
  assert.equal(created.status, 201)
  const item = created.body.review
  assert.equal(item.sourcePart, 'reasoning')
  assert.equal(item.original, reasoning.text)
  const edited = await f.request(`/${item.id}`, 'PATCH', { revision: 1, sourcePart: 'answer', quote: '替换原文', status: 'confirmed' })
  assert.equal(edited.body.review.sourcePart, 'reasoning')
  assert.equal(edited.body.review.quote, input.quote)
  const prompt = await f.request(`/${item.id}/prompt`, 'POST', { revision: 2, action: 'correction' })
  assert.match(prompt.body.text, /"sourceType": "reasoning"/)
  const disk = JSON.parse(await readFile(`${f.dataFile}.reviews.json`, 'utf8'))
  assert.equal(disk.reviews[0].sourcePart, 'reasoning')
  assert.equal(await readFile(f.dataFile, 'utf8'), before)
  f.events[3].data.message.content.shift()
  assert.equal((await f.request(`${path}&sourcePart=reasoning`)).status, 400)
})

test('Chinese API derives source text on the host, caches generation and never accepts client-supplied replacements', async t => {
  let calls = 0, received
  const f = await fixture(t, { async prepareCall(config) { return { config, async *stream(options) {
    calls++; received = options
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ summary: '模型把总预算误当成人均。', translation: '测试推理：把预算理解为每人 1400。' }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } } } })
  f.events[3].data.message.source = { kind: 'model', provider: 'fixture', model: 'fixture' }
  const path = `/reasoning-zh?threadId=${f.thread.id}&sourceSeq=3`
  assert.equal((await f.request(path)).body.result, null)
  assert.equal(calls, 0)
  const input = { threadId: f.thread.id, sourceSeq: 3, text: '不能替换原文', provider: 'foreign' }
  const generated = await f.request('/reasoning-zh', 'POST', input)
  assert.equal(generated.status, 200)
  assert.equal(JSON.parse(received.messages[0].content[0].text).text, '测试推理：把预算理解为每人 1400。')
  assert.equal(received.provider, 'fixture')
  assert.equal((await f.request(path)).body.result.summary, '模型把总预算误当成人均。')
  assert.equal((await f.request('/reasoning-zh', 'POST', input)).status, 200)
  assert.equal(calls, 1)
  assert.equal((await f.request('/reasoning-zh')).status, 400)
  assert.equal((await f.request('/reasoning-zh', 'POST', { ...input, sourceSeq: 0 })).status, 400)
  assert.equal((await f.request('/reasoning-zh', 'POST', input, 'evil.example')).status, 403)
})

test('memory settings are persisted independently from rule confirmation and graph data', async t => {
  const f = await fixture(t)
  const before = await readFile(f.dataFile, 'utf8')
  assert.deepEqual((await f.request(`?workspaceId=${f.workspace.id}`)).body.memory, { enabled: false, available: true })
  assert.equal((await f.request('/memory', 'PATCH', { workspaceId: f.workspace.id, enabled: 'yes' })).status, 400)
  assert.equal((await f.request('/memory', 'PATCH', { workspaceId: f.workspace.id, enabled: true })).status, 200)
  assert.equal((await f.request(`?workspaceId=${f.workspace.id}`)).body.memory.enabled, true)
  const disk = JSON.parse(await readFile(`${f.dataFile}.reviews.json`, 'utf8'))
  assert.deepEqual(disk.memoryWorkspaces, [f.workspace.id])
  assert.equal(await readFile(f.dataFile, 'utf8'), before)
})

test('a pending or unrelated session cannot be recorded as a passing verification', async t => {
  const f = await fixture(t)
  const create = await f.request('', 'POST', { threadId: f.thread.id, sourceSeq: 3, quote: '合计 9800', category: 'requirement', scope: 'session', issue: '预算错误', reason: '用户限制', expected: '不超预算', prevention: '校验总额' })
  const item = create.body.review
  await f.request(`/${item.id}`, 'PATCH', { revision: 1, status: 'confirmed' })
  const later = []
  f.sessions.push({ id: 'test', header: { cwd: '/example' }, snapshotEvents: () => later })
  const run = await f.request(`/${item.id}/runs`, 'POST', { revision: 2, action: 'retest', sessionId: 'test', testQuestion: '总预算 1400' })
  assert.equal(run.status, 201)
  const check = { revision: 2, runId: run.body.run.id, sessionId: 'test', verdict: 'passed', note: '预算符合' }
  assert.equal((await f.request(`/${item.id}/checks`, 'POST', check)).status, 400)
  later.push({ seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '验证' }] } }, { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '合计 1300' }] } } }, { seq: 2, type: 'turn/end', data: { reason: { kind: 'completed' } } })
  const checked = await f.request(`/${item.id}/checks`, 'POST', check)
  assert.equal(checked.status, 201)
  assert.equal(checked.body.review.checks[0].answer, '合计 1300')
  assert.equal((await f.request(`/${item.id}/runs`, 'POST', { revision: 2, action: 'retest', sessionId: 'foreign' })).status, 404)
})

test('run results exclude inherited answers and stay bound to the first new completed turn', async t => {
  const f = await fixture(t)
  const created = await f.request('', 'POST', { threadId: f.thread.id, sourceSeq: 3, quote: '合计 9800', category: 'requirement', scope: 'session', issue: '预算错误', reason: '总预算', expected: '不超预算', prevention: '核验总额' })
  const id = created.body.review.id
  await f.request(`/${id}`, 'PATCH', { revision: 1, status: 'confirmed' })
  const started = await f.request(`/${id}/runs`, 'POST', { revision: 2, action: 'correction', sessionId: 's' })
  const path = `/result?reviewId=${id}&runId=${started.body.run.id}`
  assert.equal((await f.request(path)).body.pending, true)
  f.events.push({ seq: 5, type: 'user/message', data: {} }, { seq: 6, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '修正为 1300' }] } } }, { seq: 7, type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal((await f.request(path)).body.text, '修正为 1300')
  f.events.push({ seq: 8, type: 'user/message', data: {} }, { seq: 9, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '另一次结果' }] } } }, { seq: 10, type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal((await f.request(path)).body.text, '修正为 1300')
})
