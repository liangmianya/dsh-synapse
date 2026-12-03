import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const reviewSource = await readFile(new URL('../review-ui.js', import.meta.url), 'utf8')
const context = vm.createContext({ escapeHtml: value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])) })
context.state = { expandedMessageIds: new Set() }
vm.runInContext(reviewSource, context)
vm.runInContext(source.slice(source.indexOf('function inspectorTrace('), source.indexOf('function renderCardInspector(')), context)

test('trace shows public intermediate explanations and actual tools without inventing reasoning or relevance', () => {
  const note = { kind: 'assistant', sourceSeq: 1, text: '先确认预算口径，再计算总额。' }
  Object.defineProperty(note, 'reasoning', { get() { throw new Error('private reasoning must not be read') } })
  const final = { kind: 'assistant', sourceSeq: 4, text: '最终答案不应重复到公开说明' }
  const html = context.inspectorTrace([note, final], { question: '7 人总预算 <1400>', answer: final }, [{ name: 'web_search' }], true)
  assert.match(html, /7 人总预算 &lt;1400&gt;/)
  assert.match(html, /先确认预算口径/)
  assert.match(html, /外部连接调用 1 次：web_search/)
  assert.doesNotMatch(html, /最终答案不应重复/)
  assert.match(html, /是否切题、是否必要/)
})

test('trace distinguishes missing explanations, no tools, and partial records', () => {
  const answer = { kind: 'assistant', sourceSeq: 1, text: '最终结果' }
  const empty = context.inspectorTrace([answer], { question: '问题', answer }, [])
  assert.match(empty, /当前记录未提供单独的执行说明/)
  assert.match(empty, /推理文本请查看下方/)
  assert.match(empty, /本轮未记录已识别的联网、API 或 MCP 工具调用/)
  const partial = context.inspectorTrace([{ ...answer, processTruncated: true }], { question: '问题', answer }, [])
  assert.match(partial, /当前过程记录不完整/)
})

test('public explanations are escaped and bounded', () => {
  const messages = Array.from({ length: 15 }, (_, sourceSeq) => ({ kind: 'assistant', sourceSeq, text: '<script>throw 1</script>' + 'x'.repeat(5000) }))
  const html = context.inspectorTrace(messages, { question: '问题', answer: { sourceSeq: 99 } }, [], true)
  assert.equal((html.match(/<blockquote>/g) ?? []).length, 12)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /当前为节选/)
  assert.ok(html.length < 30_000)
})

test('repeated references to one tool call count once and keep a valid review anchor', () => {
  vm.runInContext(source.slice(source.indexOf('function inspectorProcessEntries('), source.indexOf('function inspectorTrace(')), context)
  const process = [{ callId: 'same-call', name: 'web_fetch', status: 'done' }]
  const messages = [{ kind: 'assistant', sourceSeq: 1, text: '计划', process }, { kind: 'assistant', sourceSeq: 4, text: '答案', process }]
  const entries = context.inspectorProcessEntries(messages)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].sourceSeq, 1)
  const html = context.inspectorTrace(messages, { question: '预算', answer: messages[1] }, entries)
  assert.match(html, /外部连接调用 1 次/)
  assert.doesNotMatch(html, /当前过程记录不完整/)
})

test('internal interactions are excluded from external calls and execution notes point to the separate reasoning view', () => {
  const answer = { kind: 'assistant', sourceSeq: 3, text: '结果' }
  const html = context.inspectorTrace([answer], { question: '问题', answer }, [{ name: 'ask_user_question' }])
  assert.match(html, /本轮未记录已识别的联网、API 或 MCP 工具调用/)
  assert.match(html, /另有 1 次内部交互或编排步骤，不计入外部工具/)
  assert.match(html, /推理文本请查看下方/)
  assert.doesNotMatch(html, /外部连接调用 1 次/)
  assert.match(context.SynapseReviews.toolButton('t', 1, 'ask', 'ask_user_question'), /审查此步骤/)
})

test('actual external, local, internal and unknown tools remain separate without guessing network access', () => {
  const names = ['web_search', 'mcp__crm__lookup', 'mcp__service__ask_user_question', 'read', 'bash', 'ask_user_question', 'todo_write', 'present', 'custom_api']
  const expected = ['external', 'external', 'external', 'local', 'local', 'internal', 'internal', 'internal', 'unknown']
  assert.deepEqual(names.map(name => context.SynapseReviews.toolKind(name).group), expected)
  assert.equal(context.SynapseReviews.toolKind(undefined).group, 'unknown')
  const html = context.inspectorTrace([], { question: '检查', answer: null }, names.map(name => ({ name })))
  assert.match(html, /外部连接调用 3 次：web_search、mcp__crm__lookup、mcp__service__ask_user_question/)
  assert.match(html, /本地文件与代码执行 2 次：read、bash/)
  assert.match(html, /连接类型待识别 1 次：custom_api/)
  assert.match(html, /另有 3 次内部交互或编排步骤/)
})

test('recorded reasoning expands independently, escapes source text and provides exact review anchors', () => {
  const messages = [{ kind: 'assistant', sourceSeq: 7, text: '回答不能混入推理', reasoning: '测试推理 <script>notExecutable</script>', reasoningTruncated: true, hydrated: true }]
  const collapsed = context.reasoningRecords(messages, 'card', 'thread-id')
  assert.match(collapsed, /展开推理过程（1 条）/)
  assert.doesNotMatch(collapsed, /notExecutable/)
  context.state.expandedMessageIds.add('card:reasoning')
  const expanded = context.reasoningRecords(messages, 'card', 'thread-id')
  assert.match(expanded, /&lt;script&gt;notExecutable&lt;\/script&gt;/)
  assert.doesNotMatch(expanded, /<script>|回答不能混入推理/)
  assert.match(expanded, /data-thread="thread-id" data-seq="7" data-source-part="reasoning"/)
  assert.match(expanded, /当前为节选/)
  context.state.expandedMessageIds.clear()
})

test('reasoning view distinguishes unread, unavailable and verified empty records', () => {
  const unread = context.reasoningRecords([{ kind: 'assistant', sourceSeq: 1, text: '答案' }], 'c', 't')
  assert.match(unread, /尚未加载/)
  assert.doesNotMatch(unread, /当前可读取的记录中没有推理文本/)
  const unavailable = context.reasoningRecords([{ kind: 'assistant', sourceSeq: 1, hydrated: true, previewOnly: true }], 'c', 't')
  assert.match(unavailable, /暂不可读/)
  const empty = context.reasoningRecords([{ kind: 'assistant', sourceSeq: 1, reasoning: '', hydrated: true }], 'c', 't')
  assert.match(empty, /当前可读取的记录中没有推理文本，不代表模型没有思考/)
})

test('reasoning-only messages stay visible and long turns disclose omitted records', () => {
  const messages = Array.from({ length: 15 }, (_, sourceSeq) => ({ kind: 'assistant', sourceSeq, text: '', reasoning: '仅推理文本' }))
  context.state.expandedMessageIds.add('c:reasoning')
  const html = context.reasoningRecords(messages, 'c', 't')
  assert.equal((html.match(/class="reasoning-entry"/g) ?? []).length, 12)
  assert.match(html, /仅显示前 12 条/)
  context.state.expandedMessageIds.clear()
})
