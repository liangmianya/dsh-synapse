import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import SynapseI18n from '../i18n.mjs'
import { createLocaleStorage, installI18n, LOCALE_STORAGE_KEY } from './helpers/i18n-vm.js'

// Bilingual app-rendering coverage. The slices below are the real app.js
// functions, executed with the real i18n.js runtime in a vm with small DOM and
// host doubles. English assertions use ASCII-only user fixtures so any Han
// character in rendered chrome is an untranslated fallback.

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const cacheSource = await readFile(new URL('../browser-cache.js', import.meta.url), 'utf8')
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const EN = { languages: ['en-US', 'en'] }
const ZH = { languages: ['zh-CN'] }
const EN_OVERRIDE = { languages: ['zh-CN'], storedLocale: 'en' }
const EN_OPTIONS = [['browser en', EN], ['stored en override', EN_OVERRIDE]]

const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, 'missing source boundary: ' + from)
  return source.slice(start, end)
}

function assertNoHan(value, allowed = []) {
  let text = String(value)
  for (const item of allowed) text = text.split(item).join('')
  const match = CJK.exec(text)
  assert.equal(match, null, 'unexpected Chinese text near: ' + (match === null ? '' : text.slice(Math.max(0, match.index - 36), match.index + 36)))
}

// ---------------------------------------------------------------------------
// Process records and body notices (small function slices)
// ---------------------------------------------------------------------------

function renderProcesses(localeOptions, expanded = true) {
  const start = source.indexOf('function processState')
  const end = source.indexOf('function messagesForCard')
  assert.ok(start >= 0 && end > start, 'processState slice anchors missing')
  const context = vm.createContext({
    globalThis: {},
    state: { expandedMessageIds: new Set(expanded ? ['m:process'] : []) },
    escapeHtml: value => String(value).replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character])),
  })
  installI18n(context, localeOptions)
  vm.runInContext(source.slice(start, end) + ';globalThis.processRecords = processRecords', context)
  return context.globalThis.processRecords([
    { name: 'pws', status: 'done' },
    { name: 'read', status: 'pending' },
    { name: 'edit', status: 'failed' },
  ], 'm')
}

test('process records render reviewed Chinese copy by default and English statuses when selected', () => {
  const zh = renderProcesses(ZH, true)
  assert.match(zh, /process-status-done">完成/)
  assert.match(zh, /process-status-pending">等待结果/)
  assert.match(zh, /process-status-error">失败/)
  assert.match(zh, /收起过程记录/)
  const zhCollapsed = renderProcesses(ZH, false)
  assert.match(zhCollapsed, /过程记录/)
  assert.doesNotMatch(zhCollapsed, /收起过程记录/)

  for (const [label, options] of EN_OPTIONS) {
    const html = renderProcesses(options, true)
    assertNoHan(html, [])
    assert.match(html, /process-status-done">Done</)
    assert.match(html, /process-status-pending">Waiting for result</)
    assert.match(html, /process-status-error">Failed</)
    assert.match(html, /Hide process log/)
    const collapsed = renderProcesses(options, false)
    assertNoHan(collapsed)
    assert.match(collapsed, />Process log</)
    assert.doesNotMatch(collapsed, /Hide process log/)
  }
})

function bodyNoticeHarness(localeOptions) {
  const start = source.indexOf('function bodyNotice(')
  const end = source.indexOf('function threadMessage(')
  assert.ok(start >= 0 && end > start, 'bodyNotice slice anchors missing')
  const context = vm.createContext({
    state: {},
    bodyLoader: { unavailable: () => context.bodyLoader.isUnavailable },
    bodyRevision: () => 'revision',
  })
  context.bodyLoader.isUnavailable = false
  installI18n(context, localeOptions)
  vm.runInContext(source.slice(start, end), context)
  return context
}

test('body notices localize loading, unavailable and truncation explanations', () => {
  const thread = { id: 'thread-a' }
  const preview = { sourceSeq: 1, previewOnly: true }
  const zh = bodyNoticeHarness(ZH)
  assert.match(zh.bodyNotice(thread, preview), /正在加载正文，当前显示预览。/)
  const en = bodyNoticeHarness(EN)
  assert.equal(en.bodyNotice(thread, preview), '<p class="body-notice">Loading content. Showing a preview for now.</p>')
  assert.equal(en.bodyNotice(thread, { sourceSeq: 2, hydrated: true, truncated: true }), '<p class="body-notice">This content is long, so only part of the text or tool log is shown. View the full content in DSH.</p>')
  assert.equal(en.bodyNotice(thread, { sourceSeq: 3, hydrated: true }), '')
  en.bodyLoader.isUnavailable = true
  const unavailable = en.bodyNotice(thread, { sourceSeq: 4 })
  assertNoHan(unavailable)
  assert.match(unavailable, /Showing a preview\./)
  assert.match(unavailable, /data-action="retry-bodies">Reload content</)
})

// ---------------------------------------------------------------------------
// Full canvas render (host/DOM doubles around the real graph + renderer)
// ---------------------------------------------------------------------------

const canvasThread = (id, parentId = null, count = 2) => ({
  id, parentId, dshSessionId: 'session-' + id, title: id, sourceSeedLength: 3,
  messages: Array.from({ length: count * 2 }, (_, index) => ({
    kind: index % 2 ? 'assistant' : 'user', sourceSeq: index + 1, text: id + '-' + index,
  })),
})

class Element {
  constructor(dataset = {}) { this.dataset = dataset }
  closest(selector) {
    if (selector === '[data-action]') return this.dataset.action ? this : null
    if (selector.startsWith('.thread-card')) return this.dataset.cardId ? this : null
    return null
  }
}
class HTMLElement extends Element {}

function canvasHarness(threads = [canvasThread('other'), canvasThread('root'), canvasThread('child', 'root'), canvasThread('grandchild', 'child'), canvasThread('sibling', 'root')], localeOptions = {}) {
  const appListeners = new Map()
  const hostListeners = new Map()
  const frames = []
  const posts = []
  const bodyRequests = []
  const viewport = new HTMLElement()
  viewport.getBoundingClientRect = () => ({ width: 1000, height: 700, left: 0, top: 0 })
  let rendered = ''
  const context = vm.createContext({
    Element, HTMLElement,
    CARD_WIDTH: 310, CARD_HEIGHT: 276, CARD_GAP_Y: 42, CAMERA_INSET_X: 56, CAMERA_INSET_Y: 56,
    state: {
      workspace: { id: 'workspace-a', threads }, activeId: 'root', selectedCardId: null,
      focusedThreadId: null, canvasFocusRevision: 0,
      currentDsh: { id: 'session-root' }, mode: 'canvas', zoom: .4, canvasCamera: { x: -720, y: 125 },
      canvasViewInitialized: true, canvasNeedsCenter: false, draft: null, error: '',
      inspectorCardId: null, inspectorOpening: false, mapVisible: true,
      branchAnchors: new Map(), cardPositions: new Map(), collapsedCardIds: new Set(),
      liveReplies: new Map(), archivedSessionIds: new Set(), mapCardSessionSwitches: new Set(),
      historyBySession: new Map(), detailScrollByThread: new Map(), detailPageByThread: new Map(),
      inspectorScrollByCard: new Map(), expandedMessageIds: new Set(), mountedCardIds: new Set(),
    },
    document: { hidden: false, querySelector: selector => selector === '.canvas-viewport' ? viewport : null },
    window: {
      location: { origin: 'http://local' },
      addEventListener: (type, listener) => hostListeners.set(type, listener),
      requestAnimationFrame: callback => { frames.push(callback); return frames.length },
      clearTimeout() {}, setTimeout() {},
    },
    app: { addEventListener: (type, listener) => appListeners.set(type, listener) },
    messagesFor: value => value.messages,
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    threadListTitle: value => value.title,
    renderCardInspector: card => '<aside>' + card.question + '</aside>',
    bodyLoader: { pause() {}, retainThreads() {}, sync: (wanted, key) => bodyRequests.push({ wanted, key }) },
    bodyRevision: () => 'revision',
    markdownCache: { clear() {} },
    applyCanvasTransform() {}, syncCanvasViewport() {}, clearViewCaches() {}, cancelCanvasZoom() {}, resetCanvasInteraction() {},
    syncCanvasZoomLabel() {}, canvasTool: 'select', activeCanvasMenu: null,
    canvasViewport: () => null,
    canReplaceView: () => true,
    currentDshThread() { return context.state.workspace.threads.find(value => value.dshSessionId === context.state.currentDsh?.id) },
    openCurrentWorkspace: async () => false,
    loadThreadHistory: async () => {},
    post: (type, payload) => posts.push({ type, ...payload }),
    setError: error => { context.state.error = String(error) },
    openCardInspector: id => { context.state.inspectorCardId = id },
    persistCollapsedCards: () => context.invalidateCanvasGraph(),
    persistCardPositions() {},
    localStorage: { setItem() {} },
    pointerDownPosition: null,
    render() {
      rendered = context.renderCanvas()
      context.finishCanvasRender()
    },
  })
  installI18n(context, localeOptions)
  vm.runInContext([
    cacheSource,
    snippet('function resetCanvasCamera(', 'async function api('),
    snippet('function visibleThreads(', 'function persistedMessagesFor('),
    snippet('function sessionSignature(', 'function workspaceChoices('),
    snippet('function overlapsCard(', 'function canvasConnectors('),
    snippet('function draftPlacement(', 'function draftCard('),
    snippet('let canvasGraphRevision =', 'function canvasWorldBounds('),
    snippet('function canvasScopeControls(', 'function isProcessMessage('),
    snippet('function performCanvasAction(', 'function openCanvasMenu('),
    snippet('function setCanvasFocus(', 'let selectionFollowup ='),
    snippet('function pruneWorkspaceCaches(', 'function pauseMapBodies('),
    snippet('function hydrateBodies()', 'function refreshLoadedBodies('),
    snippet("app.addEventListener('click', async event =>", "app.addEventListener('change', event =>"),
    snippet("window.addEventListener('message', event =>", "post('synapse:request-current')"),
    "let cacheWorkspaceId = 'workspace-a'; let cacheThreadIds = new Set(state.workspace.threads.map(thread => thread.id));",
    'function finishCanvasRender() { ' + snippet('  if (state.canvasNeedsCenter) {', '  for (const [cardId, scrollTop]') + ' }',
  ].join('\n'), context)
  context.render()
  return {
    context, state: context.state, posts, bodyRequests, viewport,
    get html() { return rendered },
    render: () => context.render(),
    drainFrames() { while (frames.length) frames.shift()() },
    click: (action, fields = {}) => appListeners.get('click')({ target: new HTMLElement({ action, ...fields }), detail: 1 }),
    async navigate(sessionId, fields = {}) {
      hostListeners.get('message')({ origin: 'http://local', data: { source: 'dsh-synapse', type: 'synapse:current-session', session: { id: sessionId, ...fields } } })
      await Promise.resolve()
    },
  }
}

test('full canvas render shows translated focus, scope and tool controls in English', async () => {
  const zh = canvasHarness(undefined, ZH)
  assert.equal(zh.context.SynapseI18n.getLocale(), 'zh-CN')
  assert.match(zh.html, />全工作区</)
  assert.match(zh.html, />聚焦会话</)
  await zh.click('focus-thread')
  assert.match(zh.html, /聚焦：root/)
  assert.match(zh.html, /含派生分支/)

  for (const [label, options] of EN_OPTIONS) {
    const h = canvasHarness(undefined, options)
    assert.equal(h.context.SynapseI18n.getLocale(), 'en', label)
    assertNoHan(h.html, [])
    assert.match(h.html, />Entire workspace</)
    assert.match(h.html, />Focus session</)
    assert.match(h.html, /data-action="canvas-tool"/)
    assert.match(h.html, /aria-label="[^"]*"/)
    await h.click('focus-thread')
    assert.equal(h.state.focusedThreadId, 'root')
    assertNoHan(h.html)
    assert.match(h.html, /Focus: root/)
    assert.match(h.html, /Includes derived branches/)
    assert.match(h.html, /data-action="focus-thread" aria-pressed="true"/)
  }
})

test('focused empty state and blocked-navigation error render in English', async () => {
  for (const [label, options] of EN_OPTIONS) {
    const h = canvasHarness([canvasThread('root', null, 0), canvasThread('other')], options)
    await h.click('focus-thread')
    assert.equal(h.state.focusedThreadId, 'root')
    assertNoHan(h.html, [])
    assert.match(h.html, /class="canvas-focus-empty">No conversations to show for this session or its branches yet\.</)
    assert.match(h.html, /Focus: root/)
    h.state.draft = { kind: 'continue', parentId: 'root', text: 'draft' }
    await h.click('select-thread', { thread: 'other' })
    await h.click('show-workspace')
    assert.equal(h.state.focusedThreadId, 'root', label)
    assert.ok(h.state.error.length > 0)
    assertNoHan(h.state.error)
    assert.match(h.state.error, /Finish or cancel the follow-up or branch you are editing first\./)
    assert.equal(h.state.draft.text, 'draft')
  }
})

// ---------------------------------------------------------------------------
// Full app shell (real render() with canvas/detail bodies stubbed)
// ---------------------------------------------------------------------------

function shellHarness(localeOptions = {}, { workspaceTitle = 'Workspace A', threads = [], error = '' } = {}) {
  let rendered = ''
  const workspace = { id: 'w1', kind: 'dsh', title: workspaceTitle, cwd: '/work/a', threads }
  const state = {
    summaries: [], workspace, activeId: threads[0]?.id ?? null, selectedCardId: null, focusedThreadId: null,
    dshWorkspaces: [], selectedDshWorkspaceId: null, mode: 'canvas', zoom: 1, canvasCamera: { x: 0, y: 0 },
    currentDsh: null, sidebarCollapsed: false, hostToggleVisible: true, draft: null, error,
    mapVisible: true, inspectorCardId: null, inspectorOpening: false, canvasViewInitialized: true,
    detailThreadId: null, detailScrollByThread: new Map(), inspectorScrollByCard: new Map(),
    mountedCardIds: new Set(), canvasCards: [], canvasCardsById: new Map(), canvasNeedsCenter: false,
    detailTargetCardId: null, expandedMessageIds: new Set(), branchAnchors: new Map(), cardPositions: new Map(),
    collapsedCardIds: new Set(), liveReplies: new Map(), archivedSessionIds: new Set(), historyBySession: new Map(),
    detailPageByThread: new Map(), mapCardSessionSwitches: new Set(), workspaceLoadBusy: false,
  }
  const documentStub = {
    hidden: false,
    documentElement: { lang: 'zh-CN', dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const context = vm.createContext({
    state, document: documentStub,
    window: { requestAnimationFrame: callback => callback(), addEventListener() {}, removeEventListener() {} },
    app: { querySelector: () => null },
    regionElements: new Map(), regionView: null,
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    visibleThreads: value => value,
    workspaceChoices: () => [{ id: 'w1', title: workspaceTitle, path: '/work/a' }],
    currentThread: () => state.workspace.threads.find(thread => thread.id === state.activeId) ?? state.workspace.threads[0] ?? null,
    threadListTitle: value => value.dshSessionTitle ?? value.title ?? value.id,
    renderCanvas: () => '<section class="canvas-view"></section>',
    renderThread: () => '<section class="detail-view"></section>',
    morphInto: (target, html) => { rendered = html },
    syncSelectControls() {}, syncCanvasMenus() {}, syncCanvasDraft() {}, syncCanvasViewport() {}, syncCanvasInteraction() {},
    cancelRegionWork() {}, queueActiveCardFocus() {}, hydrateBodies() {},
  })
  installI18n(context, localeOptions)
  vm.runInContext([
    snippet('function settingsButton(', 'let activeSelectMenu = null'),
    snippet('let activeSelectMenu = null', 'function selectOptions('),
    snippet('function selectionFollowupButton(', 'let canvasGraphRevision = 0'),
    snippet('function render() {', 'function hydrateBodies()'),
  ].join('\n'), context)
  context.render()
  return { context, state, get html() { return rendered } }
}

test('app shell renders the sidebar, brand tagline, tabs and settings in English', () => {
  const threads = [
    { id: 't1', title: 'Alpha', dshSessionTitle: null, parentId: null },
    { id: 't2', title: 'Beta', dshSessionTitle: null, parentId: 't1' },
  ]
  const zh = shellHarness(ZH, { threads })
  assert.match(zh.html, /data-tagline="非线性工作台"/)
  assert.match(zh.html, />新会话</)
  assert.match(zh.html, />工作区</)
  assert.match(zh.html, />会话</)
  assert.match(zh.html, />地图</)
  assert.match(zh.html, />详情</)
  assert.match(zh.html, />设置</)
  assert.match(zh.html, />追问</)

  for (const [label, options] of EN_OPTIONS) {
    const h = shellHarness(options, { threads })
    assertNoHan(h.html, [])
    assert.match(h.html, /data-tagline="Non-linear workspace"/)
    assert.match(h.html, />New session</)
    assert.match(h.html, />Workspace</)
    assert.match(h.html, />Sessions</)
    assert.match(h.html, />Map</)
    assert.match(h.html, />Details</)
    assert.match(h.html, />Settings</)
    assert.match(h.html, />Branch</)
    assert.match(h.html, />Follow up</)
    assert.match(h.html, /aria-label="Create a follow-up from the selected text"/)
    assert.match(h.html, /title="Follow up on the selected text"/)
    assert.match(h.html, /aria-label="Session map views"/)
    assert.equal(h.context.SynapseI18n.getLocale(), 'en', label)
  }

  // The generated canonical workspace title is a display-localized exception;
  // arbitrary user titles stay untouched.
  const generated = shellHarness(EN, { workspaceTitle: 'DSH 任务' })
  assertNoHan(generated.html)
  assert.match(generated.html, /DSH tasks/)
  const custom = shellHarness(EN, { workspaceTitle: '我的项目', threads: [{ id: 't1', title: 'Alpha', dshSessionTitle: null, parentId: null }] })
  assert.match(custom.html, /我的项目/)
  assertNoHan(custom.html, ['我的项目'])
})

// ---------------------------------------------------------------------------
// Settings dialog, language switch, Restore defaults and reload persistence
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(dataset = {}) { this.dataset = dataset }
  closest(selector) { return selector === 'button' ? this : null }
  focus() {}
  setAttribute() {}
  getAttribute() { return null }
}
class FakeSelect extends FakeElement { constructor() { super(); this.value = '' } }
class FakeInput extends FakeElement { constructor() { super(); this.value = '' } }

function createDialogDouble() {
  const listeners = new Map()
  const fields = new Map()
  const attributes = new Map()
  let html = ''
  const dialog = {
    className: '', open: false, removed: false, appended: false,
    setAttribute(name, value) { attributes.set(name, String(value)) },
    getAttribute(name) { return attributes.get(name) ?? null },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(listener)
    },
    removeEventListener() {},
    remove() { dialog.removed = true },
    showModal() { dialog.open = true },
    close() { dialog.open = false },
    focus() {},
    dispatch(type, event) { for (const listener of listeners.get(type) ?? []) listener(event) },
  }
  function field(selector, create) {
    if (!fields.has(selector)) fields.set(selector, create())
    return fields.get(selector)
  }
  dialog.querySelector = selector => {
    if (selector === '.settings-error') return field(selector, () => ({ textContent: '', hidden: true }))
    if (selector === '[data-plugin-info]') return field(selector, () => ({ textContent: '', isConnected: true }))
    if (selector === '[data-settings-phrases]') return field(selector, () => ({ innerHTML: '' }))
    if (selector === '[data-settings-controls]') return field(selector, () => ({ innerHTML: '' }))
    if (selector === '[data-select-trigger="synapse-pref-locale"]') return field(selector, () => ({ focus() { dialog.localeFocusCount = (dialog.localeFocusCount ?? 0) + 1 } }))
    if (selector === '.draft-quick-phrase-add input') return field(selector, () => ({ value: '', focus() {}, closest: () => null }))
    return field(selector, () => ({ textContent: '', hidden: false, innerHTML: '', focus() {}, closest: () => null }))
  }
  dialog.querySelectorAll = () => []
  Object.defineProperty(dialog, 'innerHTML', {
    get: () => html,
    set: value => { html = String(value); fields.clear() },
  })
  return dialog
}

const QUICK_PHRASES_KEY = 'dsh-synapse:quick-phrases:v1'
const PREFERENCES_KEY = 'dsh-synapse:preferences:v1'
const DEFAULT_PREFERENCES = { zoomSpeed: 'standard', wheelBehavior: 'pan', sendShortcut: 'modifier-enter', readingSize: 'standard', theme: 'host' }

function loadSettingsScreen({ languages = ['zh-CN'], storage = createLocaleStorage(), preferencesSeed, quickPhrasesSeed, localeSeed } = {}) {
  if (preferencesSeed !== undefined) storage.setItem(PREFERENCES_KEY, preferencesSeed)
  if (quickPhrasesSeed !== undefined) storage.setItem(QUICK_PHRASES_KEY, quickPhrasesSeed)
  if (localeSeed !== undefined) storage.setItem(LOCALE_STORAGE_KEY, localeSeed)
  const dialog = createDialogDouble()
  const documentStub = {
    hidden: false,
    documentElement: { lang: 'zh-CN', dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement(tag) { assert.equal(tag, 'dialog'); return dialog },
    body: { append(node) { dialog.appended = node === dialog; dialog.open = true } },
  }
  const calls = { render: 0, api: [] }
  const context = vm.createContext({
    state: { quickPhrases: [], workspace: { id: 'w1', threads: [] }, expandedMessageIds: new Set(), error: '' },
    document: documentStub, localStorage: storage,
    QUICK_PHRASES_KEY: 'dsh-synapse:quick-phrases:v1',
    Element: FakeElement, HTMLSelectElement: FakeSelect, HTMLInputElement: FakeInput,
    AbortController,
    cancelCanvasZoom() {}, closeSelectMenu() {}, resetCanvasInteraction() {}, hideSelectionFollowup() {},
    render() { calls.render += 1 },
    setError(message) { context.state.error = String(message ?? '') },
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    api: async path => { calls.api.push(path); return { version: '0.5.13', build: 'release-0.5.13' } },
  })
  installI18n(context, { languages, storage })
  vm.runInContext([
    snippet('const PREFERENCES_KEY =', 'const DEFAULT_QUICK_PHRASES ='),
    snippet('const DEFAULT_QUICK_PHRASES =', 'const savedBranchAnchors ='),
    snippet('function persistQuickPhrases(', 'function rememberCardPosition('),
    snippet('function addQuickPhrase(', 'function settingsButton('),
    snippet('let activeSelectMenu = null', 'function selectOptions('),
    snippet('function quickPhraseEditor(', 'function draftQuickPhrases('),
    snippet('function settingsControls()', 'const SUPPORT_PROMPT_KEY ='),
    'state.quickPhrases = savedQuickPhrases;',
  ].join('\n'), context)
  const scrollTo = () => {}
  const screen = {
    storage, dialog, calls, context, document: documentStub, scrollTo,
    get state() { return context.state },
    get html() { return dialog.innerHTML },
    async open() {
      vm.runInContext('openSettings()', context)
      await new Promise(resolve => setImmediate(resolve))
      return dialog
    },
    async flush() { await new Promise(resolve => setImmediate(resolve)) },
    changeLocale(value) {
      const input = new FakeSelect()
      input.value = value
      input.dataset = { locale: '' }
      dialog.dispatch('change', { target: input })
    },
    clickReset() {
      const button = new FakeElement({ settingsAction: 'reset' })
      dialog.dispatch('click', { target: button })
    },
    savedQuickPhrases() { return JSON.parse(storage.getItem(QUICK_PHRASES_KEY)) },
    savedPreferences() { return JSON.parse(storage.getItem(PREFERENCES_KEY)) },
  }
  return screen
}

test('English settings dialog renders translated controls, quick phrases and version info', async () => {
  const screen = loadSettingsScreen({ languages: ['en-US', 'en'] })
  assert.equal(screen.context.SynapseI18n.getLocale(), 'en')
  assert.deepEqual(Array.from(screen.state.quickPhrases), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  await screen.open()
  assert.equal(screen.context.SynapseI18n.getLocale(), 'en')
  assert.match(screen.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  assert.match(screen.html, /Interface language/)
  assert.match(screen.html, /Changes take effect immediately and are saved on this device only\./)
  assert.match(screen.html, />Follow browser</)
  assert.match(screen.html, />English</)
  assert.match(screen.html, /data-select-value="auto"/)
  assert.match(screen.html, /Wheel behavior/)
  assert.match(screen.html, /Pan canvas/)
  assert.match(screen.html, /Zoom speed/)
  assert.match(screen.html, />Slow</)
  assert.match(screen.html, />Standard</)
  assert.match(screen.html, />Fast</)
  assert.match(screen.html, /Send shortcut/)
  assert.match(screen.html, /Reading size/)
  assert.match(screen.html, /Theme/)
  assert.match(screen.html, /Pastel blue/)
  assert.match(screen.html, /Quick follow-up phrases/)
  assert.match(screen.html, /Up to 12 phrases, 16 characters each\. Edits are saved immediately\./)
  assert.match(screen.html, /About Synapse/)
  assert.match(screen.html, /Restore defaults/)
  assert.match(screen.html, /aria-label="Close settings"/)
  assertNoHan(screen.html, ['简体中文'])
  const pluginInfo = screen.dialog.querySelector('[data-plugin-info]')
  assert.equal(pluginInfo.textContent, 'Loaded version 0.5.13 · build release-0.5.13')
  assert.match(screen.html, /data-settings-phrases/)
  assert.match(screen.html, /value="Explain more"/)
})

test('switching language relocalizes and persists untouched default quick phrases for reload', async () => {
  const shared = createLocaleStorage()
  const first = loadSettingsScreen({ languages: ['zh-CN'], storage: shared })
  await first.open()
  assert.match(first.html, /<h2 id="synapse-settings-title">设置<\/h2>/)
  assert.match(first.html, /界面语言/)
  assert.deepEqual(Array.from(first.state.quickPhrases), ['展开说明', '举例', '通俗易懂', '对比解释'])

  // Restore defaults writes the zh-CN default phrases to storage.
  first.clickReset()
  assert.equal(first.calls.render, 1)
  assert.deepEqual(first.savedQuickPhrases(), ['展开说明', '举例', '通俗易懂', '对比解释'])
  assert.deepEqual(first.savedPreferences(), DEFAULT_PREFERENCES)

  // A language switch of untouched defaults must update both memory and storage.
  first.changeLocale('en')
  assert.equal(first.context.SynapseI18n.getLocale(), 'en')
  assert.equal(first.document.documentElement.lang, 'en')
  assert.equal(first.calls.render, 2)
  assert.deepEqual(Array.from(first.state.quickPhrases), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  assert.deepEqual(first.savedQuickPhrases(), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  assert.equal(shared.getItem(LOCALE_STORAGE_KEY), 'en')
  assert.equal(first.dialog.localeFocusCount, 1)
  assert.match(first.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  assert.match(first.html, /data-select-value="en"/)
  assertNoHan(first.html, ['简体中文'])

  // Reload: a fresh page context using the same persisted storage must start
  // in English with English default phrases, not stale Chinese defaults.
  const reloaded = loadSettingsScreen({ languages: ['zh-CN'], storage: shared })
  assert.equal(reloaded.context.SynapseI18n.getLocale(), 'en')
  assert.equal(reloaded.document.documentElement.lang, 'zh-CN')
  assert.deepEqual(Array.from(reloaded.state.quickPhrases), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  await reloaded.open()
  assert.match(reloaded.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  assert.match(reloaded.html, /data-select-value="en"/)
  assert.match(reloaded.html, /value="Explain more"/)
  assertNoHan(reloaded.html, ['简体中文'])

  // Selecting the other explicit locale and Auto keeps the round trip coherent.
  reloaded.changeLocale('zh-CN')
  assert.equal(reloaded.context.SynapseI18n.getLocale(), 'zh-CN')
  assert.equal(reloaded.document.documentElement.lang, 'zh-CN')
  assert.equal(reloaded.storage.getItem(LOCALE_STORAGE_KEY), 'zh-CN')
  assert.deepEqual(Array.from(reloaded.state.quickPhrases), ['展开说明', '举例', '通俗易懂', '对比解释'])
  assert.deepEqual(reloaded.savedQuickPhrases(), ['展开说明', '举例', '通俗易懂', '对比解释'])
  assert.match(reloaded.html, /<h2 id="synapse-settings-title">设置<\/h2>/)
  assert.match(reloaded.html, /data-select-value="zh-CN"/)

  reloaded.changeLocale('auto')
  assert.equal(reloaded.context.SynapseI18n.getLocale(), 'zh-CN')
  assert.equal(reloaded.storage.getItem(LOCALE_STORAGE_KEY), null)
  assert.match(reloaded.html, /data-select-value="auto"/)
})

test('switching language preserves user-edited quick phrases without rewriting storage', async () => {
  const custom = ['我的自定义短语', 'Custom phrase']
  const shared = createLocaleStorage()
  const screen = loadSettingsScreen({ languages: ['zh-CN'], storage: shared, quickPhrasesSeed: JSON.stringify(custom) })
  assert.deepEqual(Array.from(screen.state.quickPhrases), custom)
  await screen.open()
  const writes = []
  const originalSetItem = shared.setItem
  shared.setItem = (key, value) => { writes.push([key, value]); return originalSetItem(key, value) }
  // installI18n captured storage object; its setItem property lookup sees our wrapper.
  screen.changeLocale('en')
  assert.equal(screen.context.SynapseI18n.getLocale(), 'en')
  assert.deepEqual(Array.from(screen.state.quickPhrases), custom)
  assert.deepEqual(screen.savedQuickPhrases(), custom)
  assert.deepEqual(writes.filter(entry => entry[0] === QUICK_PHRASES_KEY), [])
  assert.equal(screen.storage.getItem(LOCALE_STORAGE_KEY), 'en')
  assert.match(screen.html, /我的自定义短语/)
  assert.match(screen.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  assertNoHan(screen.html, ['简体中文', '我的自定义短语'])

  const reloaded = loadSettingsScreen({ languages: ['zh-CN'], storage: shared })
  assert.equal(reloaded.context.SynapseI18n.getLocale(), 'en')
  assert.deepEqual(Array.from(reloaded.state.quickPhrases), custom)
})

test('English Restore defaults resets preferences and quick phrases to English defaults', async () => {
  const shared = createLocaleStorage()
  const screen = loadSettingsScreen({
    languages: ['en-US', 'en'], storage: shared,
    localeSeed: 'en',
    preferencesSeed: JSON.stringify({ ...DEFAULT_PREFERENCES, theme: 'dark', zoomSpeed: 'fast', readingSize: 'large' }),
    quickPhrasesSeed: JSON.stringify(['My custom phrase']),
  })
  screen.context.setPreference = function setPreferenceStub() {}
  // Real restoreDefaultPreferences is in the slice; seed a non-default preference state.
  vm.runInContext("preferences = normalizePreferences({ theme: 'dark', zoomSpeed: 'fast', readingSize: 'large' }); state.quickPhrases = ['My custom phrase'];", screen.context)
  await screen.open()
  assert.match(screen.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  assert.deepEqual(Array.from(screen.state.quickPhrases), ['My custom phrase'])
  screen.clickReset()
  assert.equal(screen.calls.render, 1)
  assert.deepEqual(screen.savedPreferences(), DEFAULT_PREFERENCES)
  assert.deepEqual(screen.savedQuickPhrases(), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  assert.deepEqual(Array.from(screen.state.quickPhrases), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
  assert.equal(screen.context.SynapseI18n.getLocale(), 'en')
  assert.equal(screen.document.documentElement.dataset.theme, 'light')
  assert.equal(screen.document.documentElement.dataset.readingSize, 'standard')
  assert.match(screen.html, /<h2 id="synapse-settings-title">Settings<\/h2>/)
  const refreshedPhrases = screen.dialog.querySelector('[data-settings-phrases]').innerHTML
  assert.match(refreshedPhrases, /value="Explain more"/)
  assert.match(refreshedPhrases, /value="Give an example"/)
  assert.doesNotMatch(refreshedPhrases, /My custom phrase/)
  assertNoHan(refreshedPhrases, ['简体中文'])
  assertNoHan(screen.html, ['简体中文'])

  const reloaded = loadSettingsScreen({ languages: ['zh-CN'], storage: shared })
  assert.equal(reloaded.context.SynapseI18n.getLocale(), 'en')
  assert.deepEqual(Array.from(reloaded.state.quickPhrases), ['Explain more', 'Give an example', 'In simple terms', 'Compare options'])
})
