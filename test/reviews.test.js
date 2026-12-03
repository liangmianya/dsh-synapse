import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReviewStore, reviewPrompt, ruleContext } from '../reviews.js'

const input = { quote: '人均预算 1400', category: 'requirement', scope: 'session', issue: '把总预算当成人均', reason: '用户明确写了总预算', expected: '总额不超过 1400', prevention: '区分总预算和人均预算，先核对单位' }
const source = { workspaceId: 'w', threadId: 't', sessionId: 's', sourceSeq: 2, text: '方案按人均预算 1400 安排。', question: '7 人团建，总预算 1400', partial: false }
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-review-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'reviews.json')
  return { file, store: new ReviewStore(file) }
}

test('saving preserves source anchors and stays draft across restart', async t => {
  const { store, file } = await fixture(t)
  const item = await store.create(input, source)
  assert.equal(item.sourceSeq, 2)
  assert.equal(item.original, source.text)
  assert.equal(item.status, 'draft')
  assert.equal(item.enabled, false)
  assert.deepEqual(await new ReviewStore(file).list('w'), [item])
  assert.deepEqual(await store.list('other'), [])
  assert.equal(ruleContext([item], 's').text, '')
  assert.throws(() => store.create({ ...input, quote: '不存在的原文' }, source), /必须出自/)
})

test('confirmation requires actionable evidence, and edits revoke enabled rules', async t => {
  const { store } = await fixture(t)
  let item = await store.create({ ...input, reason: '' }, source)
  await assert.rejects(store.update(item.id, { revision: 1, status: 'confirmed' }), /填写依据/)
  item = await store.update(item.id, { revision: 1, reason: input.reason })
  item = await store.update(item.id, { revision: item.revision, status: 'confirmed', enabled: true })
  assert.match(ruleContext([item], 's').text, /区分总预算/)
  assert.equal(ruleContext([item], 'other-session').text, '')
  await assert.rejects(store.update(item.id, { revision: 1, prevention: '过期覆盖' }), /已被修改/)
  item = await store.update(item.id, { revision: item.revision, prevention: '新的规则' })
  assert.equal(item.status, 'draft')
  assert.equal(item.enabled, false)
  assert.equal(ruleContext([item], 's').text, '')
})

test('only enabled confirmed rules in the selected scope reach a prompt', async t => {
  const { store } = await fixture(t)
  let item = await store.create({ ...input, scope: 'workspace' }, source)
  assert.throws(() => reviewPrompt(item, 'correction'), /先确认/)
  assert.match(reviewPrompt(item, 'proposal'), /原因假设/)
  item = await store.update(item.id, { revision: 1, status: 'confirmed', enabled: true })
  assert.equal(ruleContext([item], 'new-session').rules[0].revision, 2)
  const retest = reviewPrompt(item, 'retest')
  assert.match(retest, /原始任务：7 人/)
  assert.doesNotMatch(retest, /方案按人均预算/)
  assert.throws(() => ruleContext(Array(11).fill(item), 's'), /超过 10/)
  item = await store.update(item.id, { revision: 2, status: 'dismissed' })
  assert.equal(ruleContext([item], 's').text, '')
})

test('parallel writes are retained and a corrupt file is never reset', async t => {
  const { store, file } = await fixture(t)
  await Promise.all(Array.from({ length: 8 }, () => store.create(input, source)))
  assert.equal((await store.list('w')).length, 8)
  await writeFile(file, 'corrupt')
  await assert.rejects(store.create(input, source), /未覆盖原文件/)
  assert.equal(await readFile(file, 'utf8'), 'corrupt')
})

test('verification is tied to an actual run of the current revision', async t => {
  const { store } = await fixture(t)
  let item = await store.create(input, source)
  item = await store.update(item.id, { revision: 1, status: 'confirmed' })
  const { run } = await store.addRun(item.id, { revision: 2, action: 'retest', sessionId: 'test-session', testQuestion: '7 人总共 1400' })
  await store.receipt(item.id, run.id, 'accepted')
  const answer = { sessionId: 'test-session', sourceSeq: 9, text: '共 1300 元', partial: false }
  await assert.rejects(store.addCheck(item.id, { revision: 2, runId: 'fake', verdict: 'passed', note: '核对总额' }, answer), /验证会话/)
  item = await store.addCheck(item.id, { revision: 2, runId: run.id, verdict: 'passed', note: '逐项相加为 1300，小于预算' }, answer)
  assert.equal(item.checks[0].answer, '共 1300 元')
  assert.equal(item.checks[0].testQuestion, '7 人总共 1400')
  await store.update(item.id, { revision: 2, prevention: '新规则' })
  await assert.rejects(store.addCheck(item.id, { revision: 2, runId: run.id, verdict: 'passed', note: '旧结果' }, answer), /版本已变化/)
})
