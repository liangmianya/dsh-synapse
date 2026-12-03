import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
import { apply, WorkspaceStore } from '../index.js'

const directory = await mkdtemp(join(tmpdir(), 'synapse-browser-'))
const artifacts = process.env.REVIEW_ARTIFACTS ?? join(directory, 'screenshots')
await mkdir(artifacts, { recursive: true })
const sessions = [], sent = [], routes = [], listeners = new Map()
let memoryProvider
let translationCalls = 0
const make = (id, events = []) => {
  const session = { id, header: { cwd: '/fixture' }, snapshotEvents: () => events, events }
  sessions.push(session); return session
}
const event = (session, type, data) => {
  if (type === 'assistant/message') data.message.source ??= { kind: 'model', provider: 'fixture', model: 'fixture-model' }
  const value = { seq: session.events.length, time: Date.now(), type, data }
  session.events.push(value); listeners.get('session/event')?.(session, value)
}
const original = make('original')
event(original, 'user/message', { content: [{ type: 'text', text: '7 人团建，总预算 1400 元，请给活动方案。' }] })
event(original, 'assistant/message', { message: { content: [{ type: 'reasoning', text: '测试推理：我先将 1400 当作人均预算，再乘以 7。这是故意设置的错误推理。' }, { type: 'text', text: '测试执行说明：先确认人数和预算口径，再计算合计。' }] } })
event(original, 'tool/call', { callId: 'ask', name: 'ask_user_question', arguments: '{"question":"偏好什么活动？"}' })
event(original, 'tool/result', { message: { source: { callId: 'ask' }, content: [{ type: 'text', text: '户外活动' }] } })
event(original, 'tool/call', { callId: 'calculate', name: 'mcp__budget__calculate', arguments: '{"budget":1400,"unit":"person"}' })
event(original, 'tool/result', { message: { source: { callId: 'calculate' }, content: [{ type: 'text', text: '总价 9800 元' }] } })
event(original, 'assistant/message', { message: { content: [{ type: 'reasoning', text: 'Fixture reasoning: I kept the previous budget assumption and did not check the total limit.' }, { type: 'text', text: '按人均预算 1400 元安排，7 人合计 9800 元。\n\n这是浏览器测试用的错误回答，不是真实模型输出。' }] } })
event(original, 'turn/end', { reason: { kind: 'completed' } })
const dataFile = `${directory}/workspaces.json`
const store = new WorkspaceStore(dataFile)
await store.projectSession(original); await store.flush()
const originalBytes = JSON.stringify(original.events)
apply({ sessions: { list: () => sessions }, effect: fn => fn(), on: (name, fn) => listeners.set(name, fn),
  llm: { async prepareCall(config) { return { config, async *stream(options) {
    translationCalls++
    assert.equal(options.provider, 'fixture')
    assert.equal(options.tools, undefined)
    assert.match(JSON.parse(options.messages[0].content[0].text).text, /did not check the total limit/)
    const text = JSON.stringify({ summary: '模型沿用先前的预算假设，没有检查总额限制。', translation: '测试推理：我沿用了先前的预算假设，没有检查总额限制。' })
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } } } },
  inject(_deps, apply) { apply(this) }, systemPrompt: { context(value) { memoryProvider = value } },
  logger: { warn: console.warn, error: console.error }, webServer: { register: route => { routes.push(route); return () => {} } },
}, { dataFile, autoProjection: true })
const host = `<!doctype html><html><meta charset="utf-8"><title>Synapse 浏览器验收 · 模拟 DSH</title><body style="margin:0"><div style="height:28px;background:#fff4d5;text-align:center;font:13px/28px system-ui">浏览器验收环境 · DSH 桥接与模型回复使用测试数据</div><iframe src="/synapse/" style="border:0;width:100%;height:calc(100vh - 28px)"></iframe><script>
const send = data => document.querySelector('iframe').contentWindow.postMessage({source:'dsh-synapse',...data}, location.origin);
function context(){send({type:'synapse:workspaces',workspaces:[{id:'native-workspace',title:'7 人团建 · 测试工作区',path:'/fixture',sessionIds:['original']}],archivedSessionIds:[]});send({type:'synapse:current-session',session:{id:'original',title:'预算案例',cwd:'/fixture'}});send({type:'synapse:map-opened'});}
window.addEventListener('message', async e => {if(e.data?.source!=='dsh-synapse')return;const d=e.data;if(d.type==='synapse:request-current'){context();return;}if(!d.requestId)return;const r=await fetch('/fixture/action',{method:'POST',body:JSON.stringify(d)}).then(r=>r.json());send({...r,requestId:d.requestId});});
</script></body></html>`
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/') { res.setHeader('content-type', 'text/html;charset=utf-8'); res.end(host); return }
    if (req.url === '/fixture/action') {
      let body = ''; for await (const data of req) body += data
      const input = JSON.parse(body); let response
      if (['synapse:create-session', 'synapse:fork-session'].includes(input.type)) {
        const inherited = input.type === 'synapse:fork-session' ? sessions.find(s => s.id === input.sessionId).events.filter(e => e.seq <= input.atSeq) : []
        const session = make(`fixture-${sessions.length}`, structuredClone(inherited))
        session.inheritedEventCount = inherited.length
        listeners.get('session/created')?.(session)
        response = { type: input.type === 'synapse:fork-session' ? 'synapse:forked-session' : 'synapse:created-session', session: { id: session.id, cwd: '/fixture', title: '测试运行' } }
      } else if (input.type === 'synapse:send-message') {
        sent.push(input)
        const session = sessions.find(s => s.id === input.sessionId)
        await listeners.get('agent/pre-step')({ agent: { session } }, async () => ({ kind: 'enter' }))
        const memory = memoryProvider.text({ agent: { session } })
        if (memory) event(session, 'user/message', { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: memory }] })
        event(session, 'user/message', { content: [{ type: 'text', text: input.text }] })
        const reply = input.text.includes('仅输出 JSON') ? JSON.stringify({ reason: '测试建议：把总额误当成人均。', prevention: '测试规则：预算分配前确认总额和人数，再核对合计。', tests: ['3 人总预算 600 元'] }) : '测试返回：7 人合计 1300 元，小于总预算 1400 元。'
        event(session, 'assistant/message', { message: { content: [{ type: 'text', text: reply }] } })
        event(session, 'turn/end', { reason: { kind: 'completed' } })
        response = { type: 'synapse:message-sent', sessionId: session.id }
      } else response = { type: 'synapse:bridge-error', message: '测试环境未实现该操作' }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(response)); return
    }
    const path = new URL(req.url, 'http://localhost').pathname
    const route = routes.find(route => route.kind === 'exact' ? route.path === path : path.startsWith(route.path))
    if (route) return await route.handler(req, res)
    res.writeHead(404); res.end()
  } catch (error) { console.error(error); res.writeHead(500); res.end(String(error)) }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 1 })
const errors = []; page.on('pageerror', error => errors.push(error.message))
await page.addInitScript(() => localStorage.setItem('dsh-synapse:support-prompt:v1', 'dismissed'))
const origin = `http://127.0.0.1:${server.address().port}`
const frame = page.frameLocator('iframe')
const click = action => frame.locator(`[data-review="${action}"]`).first().click()
try {
  await page.goto(origin)
  await frame.locator('.thread-card').first().waitFor()
  await frame.locator('.thread-card').first().click()
  await frame.locator('.trace-overview').waitFor()
  assert.match(await frame.locator('.trace-question').innerText(), /7 人团建/)
  await frame.locator('.trace-public-notes button').click()
  assert.match(await frame.locator('.trace-public-notes').innerText(), /先确认人数和预算口径/)
  assert.match(await frame.locator('.trace-tool-summary').innerText(), /外部连接调用 1 次：mcp__budget__calculate/)
  assert.match(await frame.locator('.trace-overview').innerText(), /另有 1 次内部交互或编排步骤/)
  assert.match(await frame.locator('.thread-card .thread-meta').first().innerText(), /外部连接 1/)
  const external = frame.locator('[data-process-kind="external"]')
  const internal = frame.locator('[data-process-kind="internal"]')
  await external.locator('.process-records-fold').click()
  await external.locator('.process-entry-fold').first().click()
  await frame.locator('.process-args').getByText(/unit/).waitFor()
  assert.equal(await frame.locator('.process-entry').count(), 1)
  assert.equal(await internal.locator('.process-entry').count(), 0)
  assert.match(await frame.locator('.trace-public-notes').innerText(), /先确认人数和预算口径/)
  await page.screenshot({ path: `${artifacts}/05-需求与工具过程.png`, fullPage: true })
  await frame.locator('[data-call-id="calculate"]').click()
  assert.equal(await frame.locator('[name="category"]').inputValue(), 'tool')
  assert.equal(await frame.locator('[name="target"]').inputValue(), 'tool:calculate')
  assert.match(await frame.locator('[name="quote"]').inputValue(), /unit/)
  await click('close')
  await internal.locator('.process-records-fold').click()
  await internal.locator('.process-entry-fold').click()
  assert.match(await internal.locator('[data-call-id="ask"]').innerText(), /审查此步骤/)
  await internal.locator('[data-call-id="ask"]').click()
  assert.equal(await frame.locator('[name="category"]').inputValue(), 'other')
  assert.equal(await frame.locator('[name="target"]').inputValue(), 'tool:ask')
  await click('close')
  await internal.locator('.process-records-fold').click()
  await external.locator('.process-records-fold').click()
  await frame.locator('.trace-public-notes button').click()
  assert.equal(await frame.locator('.reasoning-entry').count(), 0)
  await frame.locator('.trace-reasoning > button').click()
  assert.equal(await frame.locator('.reasoning-entry').count(), 2)
  assert.match(await frame.locator('.reasoning-entry').last().innerText(), /did not check the total limit/)
  assert.doesNotMatch(await frame.locator('.card-inspector-answer').innerText(), /测试推理/)
  await frame.locator('.trace-reasoning').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${artifacts}/06-模型推理过程.png`, fullPage: true })
  assert.equal(translationCalls, 0)
  const englishEntry = frame.locator('.reasoning-entry').last()
  await englishEntry.locator('[data-action="reasoning-zh"]').click()
  await englishEntry.locator('.reasoning-summary').waitFor()
  assert.equal(translationCalls, 1)
  assert.match(await englishEntry.locator('.reasoning-summary').innerText(), /没有检查总额限制/)
  assert.equal(await englishEntry.locator('[data-source-part="reasoning"]').count(), 0)
  await englishEntry.locator('[data-action="reasoning-translation"]').click()
  assert.match(await englishEntry.locator('pre').innerText(), /我沿用了先前的预算假设/)
  assert.doesNotMatch(await englishEntry.innerText(), /Fixture reasoning/)
  await englishEntry.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${artifacts}/08-中文总结与译文.png`, fullPage: true })
  await englishEntry.locator('[data-action="reasoning-original"]').click()
  assert.match(await englishEntry.locator('pre').innerText(), /Fixture reasoning/)
  assert.equal(await englishEntry.locator('[data-source-part="reasoning"]').count(), 1)
  await englishEntry.locator('[data-action="reasoning-original"]').click()
  await frame.locator('.reasoning-entry pre').first().evaluate(element => {
    const start = element.firstChild.textContent.indexOf('将 1400 当作人均预算')
    const range = document.createRange()
    range.setStart(element.firstChild, start)
    range.setEnd(element.firstChild, start + '将 1400 当作人均预算'.length)
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range)
  })
  await frame.locator('[data-source-part="reasoning"]').first().click()
  assert.equal(await frame.locator('[name="category"]').inputValue(), 'reasoning')
  assert.equal(await frame.locator('[name="target"]').inputValue(), 'reasoning')
  assert.equal(await frame.locator('[name="quote"]').inputValue(), '将 1400 当作人均预算')
  await frame.locator('[name="target"]').selectOption('')
  await frame.locator('.review-dialog:not([aria-busy])').waitFor()
  assert.match(await frame.locator('[name="quote"]').inputValue(), /测试执行说明/)
  await frame.locator('[name="target"]').selectOption('reasoning')
  await frame.locator('.review-dialog:not([aria-busy])').waitFor()
  assert.equal(await frame.locator('[name="category"]').inputValue(), 'reasoning')
  await frame.locator('[name="quote"]').fill('将 1400 当作人均预算')
  await frame.locator('[name="issue"]').fill('推理阶段误读预算单位')
  await frame.locator('[name="reason"]').fill('用户明确说明是总预算。')
  await frame.locator('[name="expected"]').fill('先按总额计算可分配费用。')
  await frame.locator('[name="prevention"]').fill('计算前核对总额与人均的含义。')
  await frame.locator('[data-review-form] [type="submit"]').click()
  await frame.locator('.review-stage').waitFor()
  await frame.locator('.review-evidence summary').click()
  await page.screenshot({ path: `${artifacts}/07-推理片段标错.png`, fullPage: true })
  const reasoningReview = JSON.parse(await readFile(`${dataFile}.reviews.json`, 'utf8')).reviews[0]
  assert.equal(reasoningReview.sourcePart, 'reasoning')
  assert.equal(reasoningReview.sourceSeq, 1)
  assert.equal(reasoningReview.quote, '将 1400 当作人均预算')
  assert.equal(reasoningReview.status, 'draft')
  assert.equal(sent.length, 0)
  await click('close')
  await frame.locator('[data-action="close-card-inspector"]').click()
  await frame.locator('.thread-card [data-action="show-thread"]').first().click()
  await frame.locator('.detail-view .trace-reasoning > button').first().click()
  assert.match(await frame.locator('.detail-view .reasoning-entry').first().innerText(), /将 1400 当作人均预算/)
  await frame.locator('.canvas-tabs [data-action="show-canvas"]').click()
  await frame.locator('.thread-card').first().click()
  await frame.locator('.card-inspector').waitFor()
  await frame.locator('.card-inspector-actions [data-action="review-message"]').click()
  await frame.locator('[name="issue"]').fill('把总预算误当成人均预算')
  await frame.locator('[name="reason"]').fill('用户原话是总预算 1400，回答却按每人 1400 计算。')
  await frame.locator('[name="expected"]').fill('7 人全部费用合计不超过 1400 元。')
  await frame.locator('[name="prevention"]').fill('遇到预算任务，先明确总预算、人均预算和人数，再检查项目合计。')
  await frame.locator('[name="scope"]').selectOption('workspace')
  await frame.locator('[data-review-form] [type="submit"]').click()
  await click('confirm'); await click('enable')
  assert.equal(sent.length, 0)
  await page.screenshot({ path: `${artifacts}/01-错误记录.png`, fullPage: true })
  await click('list')
  assert.equal(await frame.locator('[name="applyRules"]').isChecked(), false)
  await frame.locator('[name="applyRules"]').check()
  await frame.locator('.review-dialog:not([aria-busy])').waitFor()
  const persisted = JSON.parse(await readFile(`${dataFile}.reviews.json`, 'utf8'))
  assert.equal(persisted.memoryWorkspaces.length, 1)
  await page.screenshot({ path: `${artifacts}/04-长期记忆.png`, fullPage: true })
  await click('edit'); await click('correction')
  assert.equal(sent.length, 0)
  await click('send')
  await frame.locator('.review-columns').getByText('测试返回：7 人合计 1300 元，小于总预算 1400 元。', { exact: true }).waitFor()
  assert.equal(sent.length, 1)
  assert.notEqual(sent[0].sessionId, 'original')
  assert.match(sent[0].text, /用户已确认/)
  assert.match(sessions.find(s => s.id === sent[0].sessionId).events.find(e => e.data?.source?.kind === 'runtime-context').data.content[0].text, /先明确总预算/)
  await click('back'); await click('retest')
  await frame.locator('[name="testQuestion"]').fill('3 人团建，总预算 600 元，请给活动方案。')
  await click('send')
  assert.equal(sent.length, 1)
  assert.match(await frame.locator('[data-review-error]').innerText(), /先更新/)
  await click('refresh-preview'); await click('send')
  await frame.locator('[name="verdict"]').waitFor()
  await frame.locator('[name="verdict"]').selectOption('failed')
  await frame.locator('[name="note"]').fill('测试返回仍是 7 人 1300，与新案例 3 人 600 不一致。')
  await page.screenshot({ path: `${artifacts}/02-人工复测.png`, fullPage: true })
  await click('check')
  assert.match(await frame.locator('.review-check').innerText(), /未通过/)
  await click('proposal'); await click('send')
  await frame.locator('[data-review="use-proposal"]').waitFor(); await click('use-proposal')
  assert.match(await frame.locator('.review-stage').innerText(), /待确认/)
  assert.match(await frame.locator('.review-stage').innerText(), /未启用/)
  await click('list')
  const downloadPromise = page.waitForEvent('download'); await click('export')
  const download = await downloadPromise
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(exported.reviews[0].runs.length, 3)
  assert.equal(exported.reviews[0].checks[0].verdict, 'failed')
  assert.equal(exported.reviews[1].sourcePart, 'reasoning')
  await click('close')
  await frame.locator('[data-action="zoom-in"]').click()
  await page.reload()
  await frame.locator('[data-action="reviews"]').first().click()
  await frame.locator('.review-row').first().waitFor()
  await frame.locator('.review-row').filter({ hasText: '推理阶段误读预算单位' }).click()
  assert.equal(await frame.locator('[name="quote"]').inputValue(), '将 1400 当作人均预算')
  assert.match(await frame.locator('.review-evidence summary').innerText(), /模型返回的推理文本/)
  await click('list')
  assert.equal(await frame.locator('[name="applyRules"]').isChecked(), true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${artifacts}/03-窄屏错误集.png`, fullPage: true })
  await click('close')
  await page.setViewportSize({ width: 1440, height: 1050 })
  await frame.locator('.thread-card').first().click()
  const reasoningToggle = frame.locator('.trace-reasoning > button')
  if (await reasoningToggle.getAttribute('aria-expanded') === 'false') await reasoningToggle.click()
  await frame.locator('.reasoning-summary').waitFor()
  assert.equal(translationCalls, 1)
  assert.equal(JSON.stringify(original.events), originalBytes)
  assert.deepEqual(errors, [])
  const report = { result: 'passed', sends: sent.length, translationCalls, savedChineseReusedAfterReload: true, datasetPersisted: true, originalSessionUnchanged: true, externalCalls: 1, internalCallsExcluded: 1, toolReviewAnchorsVerified: true, reasoningRecords: 2, reasoningSelectionAndReviewPersisted: true, pageErrors: errors, note: 'Actual plugin page/API; simulated DSH bridge, reasoning, translation and model responses; no live model claim.' }
  await writeFile(`${artifacts}/browser-report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ ...report, artifacts }))
} catch(error) { await page.screenshot({path:`${artifacts}/failure.png`,fullPage:true}); console.error(await frame.locator('body').innerText()); throw error }
finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
