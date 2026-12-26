import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  assert.ok(start >= 0 && end > start, `missing source: ${from}`)
  return source.slice(start, end)
}

// Scrollers clamp like a browser does: an offset cannot pass the end of the
// content, and nothing scrolls while the host hides the iframe.
class HTMLElement {
  constructor(page, classes, dataset = {}, parent = null) {
    Object.assign(this, { page, classes, dataset, parent, contentHeight: 0, offset: 0, isConnected: true })
  }
  get clientHeight() { return this.page.displayed ? 100 : 0 }
  get scrollHeight() { return this.page.displayed ? Math.max(100, this.contentHeight) : 0 }
  get scrollTop() { return Math.min(this.offset, this.scrollHeight - this.clientHeight) }
  set scrollTop(value) { this.offset = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)) }
  matches(selector) { return selector.split(', ').includes(this.classes) }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null }
  querySelector() { return this.answer }
  replaceChildren() {
    this.contentHeight = 0
    this.offset = 0
    if (this.matches('.canvas-viewport')) this.page.cards.clear()
  }
  remove() { this.page.nodes.delete(this.classes) }
}

function harness(mode) {
  // Bodies arrive after the first render, so content starts at preview height.
  const page = { displayed: true, bodyHeight: 2000, nodes: new Map(), cards: new Map() }
  const app = { listeners: [], addEventListener(type, handler) { if (type === 'scroll') this.listeners.push(handler) },
    querySelector: selector => selector.startsWith('[data-message-seq=') ? lastMessage
      : page.cards.get(/data-card-id="([^"]+)"/.exec(selector)?.[1])?.answer ?? null }
  const lastMessage = new HTMLElement(page, '.message')
  lastMessage.scrollIntoView = () => {
    lastMessage.parent = page.nodes.get('.detail-scroll')
    lastMessage.parent.scrollTop = Infinity
  }
  const frames = []
  const documentListeners = new Map()
  const newCard = id => {
    const card = new HTMLElement(page, '.thread-card', { cardId: id })
    card.answer = new HTMLElement(page, '.thread-answer', {}, card)
    card.answer.contentHeight = page.bodyHeight
    return card
  }
  const context = vm.createContext({
    HTMLElement, app, CSS: { escape: value => value },
    performance: { now: () => 0 },
    window: { requestAnimationFrame: run => frames.push(run), setTimeout: () => 0, clearTimeout() {} },
    document: {
      hidden: false,
      addEventListener: (type, handler) => documentListeners.set(type, handler),
      querySelector: selector => page.nodes.get(selector) ?? null,
      querySelectorAll: () => [...page.cards.values()].map(card => card.answer),
      createElement: () => ({ set innerHTML(id) { this.content = { firstElementChild: newCard(id) } } }),
    },
    state: {
      mode, mapVisible: true, activeId: 'a', workspace: { threads: [] }, liveReplies: new Map(), mountedCardIds: new Set(),
      detailThreadId: null, detailTargetCardId: null, detailScrollByThread: new Map(),
      expandedMessageIds: new Set(), inspectorCardId: mode === 'canvas' ? 'a:turn:1' : null, inspectorScrollByCard: new Map(), cardScrollByCard: new Map(),
      canvasCardsById: new Map([['a:turn:1', { id: 'a:turn:1' }]]),
    },
    regionGeneration: 1, regionWorkTimer: 0, regionView: null, regionElements: new Map(), regionDirtyCards: new Set(),
    canvasGraphCache: { revision: 1, allById: new Map([['a:turn:1', { id: 'a:turn:1' }]]) },
    supportPromptTimer: 0, inspectorBodyTimer: 0,
    morphInto() {
      const show = (classes, dataset, parent) => {
        if (!page.nodes.has(classes)) page.nodes.set(classes, new HTMLElement(page, classes, dataset, parent))
        page.nodes.get(classes).contentHeight = page.bodyHeight
        return page.nodes.get(classes)
      }
      if (context.state.mode === 'thread') { show('.detail-scroll', {}); return }
      page.nodes.delete('.detail-scroll')
      show('.canvas-viewport', {})
      const layer = show('.cards-layer', {})
      layer.appendChild = card => page.cards.set(card.dataset.cardId, card)
      const inspector = show('.card-inspector', { inspectorCard: 'a:turn:1' })
      inspector.answer = show('.card-inspector-scroll', {}, inspector)
      inspector.remove = () => { page.nodes.delete('.card-inspector'); page.nodes.delete('.card-inspector-scroll') }
      inspector.classList = { contains: () => false, remove() {} }
    },
    patchElementHtml(element) { element.answer.contentHeight = page.bodyHeight; return element },
    conversationCard: card => card.id,
    clearViewCaches() { context.regionElements.clear() },
    visibleThreads: () => [], workspaceChoices: () => [], currentThread: () => null, renderThread: () => '', renderCanvas: () => '',
    settingsButton: () => '', styledSelect: () => '', selectionFollowupButton: () => '', renderCardInspector: () => '',
    syncSelectControls() {}, syncCanvasMenus() {}, syncCanvasDraft() {}, syncCanvasViewport() {}, syncCanvasInteraction() {},
    cancelRegionWork() {}, hydrateBodies() {}, updateRegionStatus() {}, hideSelectionFollowup() {}, closeSelectMenu() {},
    queueFirstUseSupportPrompt() {}, post() {},
  })
  vm.runInContext([
    snippet('function pauseMapBodies(', 'function rememberBranchAnchor('),
    snippet('function mountRegionBatch(', 'function refreshRegionConnectors('),
    snippet('function render() {', '/**\n * Ask the Host'),
    snippet('function refreshCardInspector(', 'let inspectorCloseTimer'),
    `function toggleRecord(button) {
      ${snippet("if (button.dataset.action === 'cancel-draft')", "if (button.dataset.action === 'open-dsh'")}
    }`,
    snippet("app.addEventListener('scroll', hideSelectionFollowup, true)", "document.addEventListener('selectionchange'"),
    snippet("post('synapse:request-current')\ndocument.addEventListener('visibilitychange'", "window.addEventListener('pagehide'"),
  ].join('\n'), context)
  const h = {
    page, state: context.state, context,
    scroller: () => mode === 'thread' ? page.nodes.get('.detail-scroll') : page.cards.get('a:turn:1').answer,
    inspector: () => page.nodes.get('.card-inspector-scroll'),
    render() {
      context.render()
      if (mode === 'canvas') {
        context.regionView = { queue: ['a:turn:1'], overview: false }
        context.mountRegionBatch(1)
        context.refreshCardInspector()
      }
      while (frames.length) frames.shift()()
    },
    scroll(scroller, top) {
      scroller.scrollTop = top
      for (const listener of app.listeners) listener({ target: scroller })
    },
    leave: {
      hidden() { context.document.hidden = true; documentListeners.get('visibilitychange')() },
      // The host hides the iframe first and tells it afterwards.
      // An update can still arrive in between.
      closed() { page.displayed = false; h.render(); context.pauseMapBodies() },
    },
    // Come back to previews; the bodies follow in a later render.
    comeBack() {
      page.bodyHeight = 400
      page.displayed = true
      context.state.mapVisible = true
      context.document.hidden = false
      // Reopening renders more than once before the next frame.
      context.render()
      h.render()
    },
    loadBodies() { h.resize(2000) },
    resize(height) { page.bodyHeight = height; h.render() },
    toggleRecord(scroller, height) {
      page.bodyHeight = height
      context.toggleRecord(new HTMLElement(page, '.process-entry-fold', { action: 'toggle-message', message: 'm' }, scroller))
      h.render()
    },
  }
  h.render()
  return h
}

for (const how of ['hidden', 'closed']) {
  test(`detail returns to its reading position after the map was ${how}`, () => {
    const h = harness('thread')
    h.scroll(h.scroller(), 1200)
    h.leave[how]()
    h.comeBack()
    h.loadBodies()
    assert.equal(h.scroller().scrollTop, 1200)
  })

  test(`cards and the inspector return to their reading positions after the map was ${how}`, () => {
    const h = harness('canvas')
    h.scroll(h.scroller(), 900)
    h.scroll(h.inspector(), 700)
    h.leave[how]()
    h.comeBack()
    h.loadBodies()
    assert.equal(h.scroller().scrollTop, 900)
    assert.equal(h.inspector().scrollTop, 700)
  })
}

test('scrolling while the bodies load replaces the position to return to', () => {
  for (const mode of ['thread', 'canvas']) {
    const h = harness(mode)
    h.scroll(h.scroller(), 1200)
    h.leave.hidden()
    h.comeBack()
    h.scroll(h.scroller(), 50)
    h.loadBodies()
    assert.equal(h.scroller().scrollTop, 50)
  }
})

test('folding a record at the bottom keeps the view there when messages arrive', () => {
  for (const [mode, target] of [['thread', 'scroller'], ['canvas', 'inspector']]) {
    const h = harness(mode)
    h.scroll(h[target](), 1900)
    h.toggleRecord(h[target](), 1000)
    assert.equal(h[target]().scrollTop, 900)
    h.resize(1500)
    h.resize(3000)
    assert.equal(h[target]().scrollTop, 900)
  }
})

test('opening a record while the bodies load keeps the view where it is', () => {
  const h = harness('thread')
  h.scroll(h.scroller(), 1200)
  h.leave.hidden()
  h.comeBack()
  h.toggleRecord(h.scroller(), 800)
  h.loadBodies()
  assert.equal(h.scroller().scrollTop, 300)
})

test('jumping to a message replaces the position that waits for bodies', () => {
  const h = harness('thread')
  h.scroll(h.scroller(), 1200)
  h.state.mode = 'canvas'
  h.context.render()
  h.page.bodyHeight = 400
  h.state.mode = 'thread'
  h.state.detailTargetCardId = 'a:turn:9'
  h.render()
  h.loadBodies()
  assert.equal(h.scroller().scrollTop, 300)
})
