// Installed DSH LLM runtime compatibility; a local adapter returns fixture text.
// No credentials, network calls, user sessions or profile changes are used.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReviewStore } from '../reviews.js'
import { installReasoningChinese } from '../reasoning-zh.js'

const require = createRequire(process.env.DSH_LLM_PACKAGE)
const { Context } = require('@deepseek-ai/cordis')
const { LlmRuntime, LlmAdapter } = require('@deepseek-ai/dsh-llm')
const directory = await mkdtemp(join(tmpdir(), 'synapse-native-zh-'))
let calls = 0
class LocalAdapter extends LlmAdapter {
  async *stream(options) {
    calls++
    assert.equal(options.provider, 'synapse-fixture')
    assert.equal(options.model, 'fixture-model')
    assert.equal(options.tools, undefined)
    assert.equal(options.sessionId, undefined)
    const text = JSON.stringify({ summary: '模型假设预算为人均，尚未核实。', translation: '我假设这是人均预算，但尚未核实。' })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
try {
  const runtime = new LlmRuntime(new Context())
  runtime.registerAdapter(['synapse-fixture'], new LocalAdapter())
  const events = [{ seq: 1, type: 'assistant/message', data: { message: { source: { provider: 'synapse-fixture', model: 'fixture-model' } } } }]
  const host = { llm: runtime, sessions: { list: () => [{ id: 'fixture', snapshotEvents: () => events }] }, inject(_deps, fn) { fn(this) }, effect(fn) { fn() } }
  const language = installReasoningChinese(host, new ReviewStore(join(directory, 'reviews.json')), {})
  const source = { workspaceId: 'w', threadId: 't', sessionId: 'fixture', sourceSeq: 1, text: 'I assume this is per person, but have not checked.', partial: false }
  const translated = await language.translate(source)
  assert.match(translated.summary, /尚未核实/)
  assert.match(translated.translation, /人均预算/)
  await language.translate(source)
  assert.equal(calls, 1)
  console.log('PASS: installed DSH prepareCall and stream, Chinese summary/translation parsing, and cached reuse; local adapter only, no network inference.')
} finally { await rm(directory, { recursive: true, force: true }) }
