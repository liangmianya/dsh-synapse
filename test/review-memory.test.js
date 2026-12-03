import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReviewStore } from '../reviews.js'
import { installReviewMemory } from '../review-memory.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-memory-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'reviews.json')
  const reviews = new ReviewStore(file)
  let item = await reviews.create({ quote: '错误预算', category: 'requirement', scope: 'workspace', issue: '预算口径', reason: '原话为总预算', expected: '合计不超预算', prevention: '核对总预算 {{budget}} 与人数' },
    { workspaceId: 'w', threadId: 't', sessionId: 'source', sourceSeq: 1, text: '错误预算', question: '7 人总预算 1400', partial: false })
  item = await reviews.update(item.id, { revision: 1, status: 'confirmed', enabled: true })
  return { file, reviews, item }
}

function host(reviews) {
  let provider, beforeStep, cleanup
  const ctx = {
    systemPrompt: { context(value) { provider = value } },
    inject(_deps, apply) { apply(ctx) },
    on(_name, callback) { beforeStep = callback },
    effect(fn) { cleanup = fn() },
  }
  const status = installReviewMemory(ctx, { list: async () => [{ id: 'w', cwd: '/project' }] }, reviews)
  const session = (id, cwd = '/project') => ({ id, header: { cwd } })
  const prepare = async (session, decision = { kind: 'enter', messages: [{ text: '任务原文' }] }) => {
    const returned = await beforeStep({ agent: { session } }, async () => decision)
    assert.equal(returned, decision)
    return provider.text({ agent: { session } })
  }
  return { status, session, prepare, provider: () => provider, cleanup: () => cleanup() }
}

test('long-term memory persists across restart and works without a map or client prompt rewrite', async t => {
  const { file, reviews } = await fixture(t)
  const first = host(reviews)
  assert.equal(await first.prepare(first.session('source')), '')
  await reviews.setMemory('w', true)
  const fresh = host(new ReviewStore(file))
  assert.equal(fresh.status.available, true)
  assert.equal(fresh.provider().interpolate, false)
  assert.equal(fresh.provider().required, true)
  assert.match(await fresh.prepare(fresh.session('new-native-conversation')), /核对总预算 \{\{budget\}\}/)
  assert.match(await fresh.prepare(fresh.session('new-map-conversation')), /核对总预算/)
  assert.equal(await fresh.prepare(fresh.session('unrelated', '/other-project')), '')
  fresh.cleanup()
  assert.equal(fresh.status.available, false)
})

test('disabled, edited, or session-scoped rules cannot leak into later or unrelated requests', async t => {
  const { reviews, item } = await fixture(t)
  await reviews.setMemory('w', true)
  const runtime = host(reviews), session = runtime.session('source')
  assert.match(await runtime.prepare(session), /核对总预算/)
  let changed = await reviews.update(item.id, { revision: 2, prevention: '新的规则' })
  assert.equal(await runtime.prepare(session), '')
  changed = await reviews.update(item.id, { revision: changed.revision, status: 'confirmed', enabled: true, scope: 'session' })
  assert.match(await runtime.prepare(session), /新的规则/)
  assert.equal(await runtime.prepare(runtime.session('new-session')), '')
  await reviews.setMemory('w', false)
  assert.equal(await runtime.prepare(session), '')
  assert.equal((await reviews.workspace('w')).memory.enabled, false)
})

test('failed reads never reuse stale rules and missing native support leaves the map available', async t => {
  const { file, reviews } = await fixture(t)
  await reviews.setMemory('w', true)
  const runtime = host(reviews), session = runtime.session('source')
  await runtime.prepare(session)
  await writeFile(file, 'broken')
  await assert.rejects(runtime.prepare(session), /错误集读取失败/)
  assert.equal(runtime.provider().text({ agent: { session } }), '')
  assert.equal(installReviewMemory({}, {}, reviews).available, false)
})
