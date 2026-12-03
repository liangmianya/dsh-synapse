import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReviewStore } from '../reviews.js'
import { installReasoningChinese } from '../reasoning-zh.js'

const source = { workspaceId: 'w', threadId: 't', sessionId: 's', sourceSeq: 3, text: 'I assume 1400 is per person, but I am not sure.', partial: false }
const answer = { summary: '模型把 1400 视作人均预算，但并不确定。', translation: '我假设 1400 是每人的预算，但我不确定。' }

async function fixture(t, chunks) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-reasoning-zh-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new ReviewStore(join(directory, 'reviews.json'))
  const events = [{ seq: 3, type: 'assistant/message', data: { message: { source: { kind: 'model', provider: 'native', model: 'original-model' } } } }]
  const calls = []
  const cleanups = []
  const ctx = { sessions: { list: () => [{ id: 's', snapshotEvents: () => events }] },
    inject(deps, install) { assert.deepEqual(deps, ['llm']); install(this) }, effect(fn) { cleanups.push(fn()) },
    llm: { async prepareCall(config, signal, configure) {
      const { provider, model, ...controls } = config
      const prepared = { provider, model, ...configure(controls, { reasoning: { efforts: [{ id: 'off' }] } }) }
      return { config: prepared, async *stream(options) {
        calls.push(options)
        if (chunks) { yield* chunks; return }
        const text = JSON.stringify(answer)
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }
    } },
  }
  const log = { scan: async (_id, visit) => { events.forEach(visit); return true } }
  return { store, ctx, events, calls, cleanups, log, service: installReasoningChinese(ctx, store, log) }
}

test('Chinese explanation uses the original route without tools, deduplicates clicks and reuses persistent results', async t => {
  const f = await fixture(t)
  const before = JSON.stringify(f.events)
  assert.equal((await f.service.lookup(source)).result, null)
  assert.equal(f.calls.length, 0)
  const [a, b] = await Promise.all([f.service.translate(source), f.service.translate(source)])
  assert.deepEqual(a, b)
  assert.equal(a.translation, answer.translation)
  assert.equal(f.calls.length, 1)
  const options = f.calls[0]
  assert.equal(options.provider, 'native')
  assert.equal(options.model, 'original-model')
  assert.equal(options.reasoningEffort, 'off')
  assert.equal(options.tools, undefined)
  assert.equal(options.sessionId, undefined)
  assert.match(options.system, /保留原有错误、假设、否定、不确定性/)
  assert.equal(JSON.parse(options.messages[0].content[0].text).text, source.text)
  assert.equal(JSON.stringify(f.events), before)
  const restored = installReasoningChinese({ sessions: f.ctx.sessions }, new ReviewStore(f.store.file), f.log)
  assert.equal((await restored.lookup(source)).available, false)
  assert.deepEqual(await restored.translate(source), a)
  assert.equal((await f.service.lookup({ ...source, text: 'changed original' })).result, null)
  assert.equal((await f.service.lookup({ ...source, threadId: 'other' })).result, null)
})

test('closed sessions use saved model provenance, and model removal leaves cached results readable', async t => {
  const f = await fixture(t)
  f.ctx.sessions.list = () => []
  const value = await f.service.translate(source)
  assert.equal(value.model, 'original-model')
  f.cleanups[0]()
  assert.equal((await f.service.lookup(source)).result.translation, answer.translation)
  await assert.rejects(f.service.translate({ ...source, sourceSeq: 4 }), /接口尚未加载/)
})

test('malformed, truncated or tool-producing model responses never become cached translations', async t => {
  for (const chunks of [
    [{ type: 'text-delta', index: 0, text: 'not JSON' }, { type: 'finish', reason: { kind: 'stop' } }],
    [{ type: 'text-delta', index: 0, text: JSON.stringify(answer) }, { type: 'finish', reason: { kind: 'max-tokens' } }],
    [{ type: 'tool-call-delta', index: 0, name: 'bash' }],
    [{ type: 'text-delta', index: 0, text: JSON.stringify({ summary: '', translation: '译文' }) }, { type: 'finish', reason: { kind: 'stop' } }],
  ]) {
    const f = await fixture(t, chunks)
    await assert.rejects(f.service.translate(source), /中文解读未完成/)
    assert.equal((await f.service.lookup(source)).result, null)
  }
})

test('missing route fails before inference instead of silently using another provider', async t => {
  const f = await fixture(t)
  f.events[0].data.message.source = {}
  await assert.rejects(f.service.translate(source), /无法确定原会话模型/)
  assert.equal(f.calls.length, 0)
})
