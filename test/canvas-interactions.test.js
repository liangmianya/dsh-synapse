import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `missing boundary: ${from}`)
  return source.slice(start, end)
}
const plain = value => JSON.parse(JSON.stringify(value))

class EventTarget {
  listeners = new Map()
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener) }
  dispatch(type, fields = {}) {
    const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...fields }
    for (const listener of [...this.listeners.get(type) ?? []]) listener(event)
    return event
  }
}
class Element extends EventTarget {
  dataset = {}
  matches = new Map()
  style = {}
  isConnected = true
  captured = new Set()
  classes = new Set()
  classList = {
    add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)),
    toggle: (name, force) => force ? this.classes.add(name) : this.classes.delete(name),
  }
  closest(selector) { return this.matches.get(selector) ?? null }
  setPointerCapture(id) { this.captured.add(id) }
  hasPointerCapture(id) { return this.captured.has(id) }
  releasePointerCapture(id) { this.captured.delete(id) }
}
class HTMLElement extends Element {}
class HTMLTextAreaElement extends HTMLElement {}
class HTMLFormElement extends HTMLElement {}
class HTMLDialogElement extends HTMLElement {}

function harness() {
  const document = new EventTarget()
  const window = new EventTarget()
  const app = new EventTarget()
  const viewport = new HTMLElement()
  const card = new HTMLElement()
  const title = new HTMLElement()
  const frames = new Map()
  const saves = []
  const actions = []
  let nextFrame = 0
  viewport.focus = () => { document.activeElement = viewport }
  viewport.matches.set('.canvas-viewport, .canvas-controls', viewport)
  viewport.matches.set('.canvas-viewport', viewport)
  viewport.getBoundingClientRect = () => ({ width: 1000, height: 700, left: 0, top: 0 })
  card.style = { left: '100px', top: '200px' }
  card.dataset = { cardId: 'a', positionKey: 'alias' }
  for (const [selector, result] of [
    ['.canvas-viewport', viewport], ['.thread-card', card],
    ['[data-drag-card], [data-card-drag-title]', title],
    ['button, a, select, [role="button"]', title],
  ]) title.matches.set(selector, result)
  document.activeElement = viewport
  document.querySelector = selector => selector === '.canvas-viewport' ? viewport : null
  app.querySelectorAll = () => []
  window.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id }
  window.cancelAnimationFrame = id => frames.delete(id)
  const dataCard = { id: 'a', position: { x: 100, y: 200 } }
  const context = vm.createContext({
    document, window, app, Element, HTMLElement, HTMLTextAreaElement, HTMLFormElement, HTMLDialogElement,
    state: { zoom: .5, mode: 'canvas', mapVisible: true, canvasCamera: { x: -20, y: 30 },
      canvasCardsById: new Map([['a', dataCard]]), inspectorCardId: null },
    preferences: { sendShortcut: 'modifier-enter' },
    canvasGraphCache: { index: { set() {} } }, regionView: null,
    activeSelectMenu: null, activeCanvasMenu: null, canvasZoomAnimation: null, pendingWheelPan: null,
    refreshCardConnectors() {}, applyCanvasTransform() {}, syncCanvasViewport() {}, deferCanvasRefresh() {},
    rememberCardPosition: (id, position, aliases) => saves.push({ id, position: plain(position), aliases: [...aliases] }),
    cancelCanvasZoom() {}, closeSelectMenu() {}, closeCanvasMenu() {}, closeCardInspector() {},
    zoomCanvasAtCenter: delta => actions.push(['zoom', delta]),
    fitCanvasCards: selected => actions.push(['fit', selected]),
    focusActiveCard: options => actions.push(['focus', plain(options)]),
    openShortcutHelp: () => actions.push(['help']),
  })
  vm.runInContext([
    snippet('const DRAG_THRESHOLD =', 'function zoomCanvasAtCenter('),
    snippet("app.addEventListener('pointerdown', event => {\n  const viewport = canvasViewport", "app.addEventListener('wheel', event =>"),
    snippet('function isEditableTarget(', "app.addEventListener('dblclick', event =>"),
  ].join('\n'), context)
  const pointer = (type, fields = {}) => ({ pointerId: 1, button: 0, clientX: 10, clientY: 10, target: title, ...fields })
  return {
    context, state: context.state, viewport, title, card, dataCard, saves, frames, document, window, app, actions,
    down: fields => app.dispatch('pointerdown', pointer('pointerdown', fields)),
    move: fields => document.dispatch('pointermove', pointer('pointermove', fields)),
    up: fields => document.dispatch('pointerup', pointer('pointerup', fields)),
    step() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()) },
    key: (key, fields = {}) => document.dispatch('keydown', { key, target: document.activeElement, ...fields }),
  }
}

test('only primary left title drags move cards, and subthreshold clicks never save a position', () => {
  const h = harness()
  for (const fields of [{ button: 2 }, { isPrimary: false }]) {
    h.down(fields)
    assert.equal(h.state.dragging, undefined)
  }
  h.down()
  h.move({ clientX: 12, clientY: 12 })
  h.up({ clientX: 12, clientY: 12 })
  assert.deepEqual(h.saves, [])
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  h.down()
  h.move({ pointerId: 2, clientX: 110 })
  assert.equal(h.frames.size, 0)
  h.move({ clientX: 20, clientY: 15 })
  h.step()
  assert.deepEqual(plain(h.dataCard.position), { x: 120, y: 210 })
  assert.equal(h.card.hasPointerCapture(1), true)
  h.up({ clientX: 25, clientY: 20 })
  assert.deepEqual(h.saves, [{ id: 'a', position: { x: 130, y: 220 }, aliases: ['alias'] }])
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.equal(h.state.dragging, false)
})

test('touch pans the map from a card but preserves native answer scrolling and controls', async () => {
  const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.canvas-viewport\s*\{[^}]*touch-action:\s*none/)
  const h = harness()
  h.card.matches.set('.canvas-viewport', h.viewport)
  h.card.matches.set('.thread-card', h.card)
  const touch = { pointerType: 'touch', target: h.card }
  h.down(touch)
  h.move({ clientX: 70, clientY: 40 })
  h.step()
  h.viewport.dispatch('lostpointercapture', { pointerId: 1, target: h.card })
  h.up({ clientX: 90, clientY: 50 })
  assert.deepEqual(plain(h.state.canvasCamera), { x: 60, y: 70 })
  assert.deepEqual(h.saves, [])
  h.card.matches.set('.thread-answer', { scrollHeight: 500, clientHeight: 100 })
  assert.equal(h.down(touch).defaultPrevented, false)
  h.card.matches.delete('.thread-answer')
  h.card.matches.set('button, a, select, [role="button"]', h.card)
  assert.equal(h.down(touch).defaultPrevented, false)
  assert.equal(h.state.canvasGesture, false)
})

test('pinching tracks the moving midpoint and hands panning back to either finger', () => {
  for (const lifted of [1, 2]) {
    const h = harness()
    h.viewport.getBoundingClientRect = () => ({ left: 20, top: 40 })
    const touch = { pointerType: 'touch', target: h.viewport, clientY: 140 }
    h.down({ ...touch, clientX: 70 })
    h.down({ ...touch, clientX: 170, pointerId: 2, isPrimary: false })
    h.move({ ...touch, clientX: 270, pointerId: 2 })
    h.step()
    // The world point (240, 140) under the original midpoint stays under the new one.
    assert.equal(h.state.zoom, 1)
    assert.deepEqual(plain(h.state.canvasCamera), { x: -90, y: -40 })
    h.up({ ...touch, clientX: lifted === 1 ? 70 : 270, pointerId: lifted })
    h.up({ ...touch, clientX: lifted === 1 ? 290 : 90, pointerId: 3 - lifted })
    assert.deepEqual(plain(h.state.canvasCamera), { x: -70, y: -40 })
    assert.equal(h.viewport.captured.size, 0)
    assert.equal(h.frames.size, 0)
    assert.equal(h.state.canvasGesture, false)
  }
})

test('Escape restores a pinch and pointer cancellation releases both contacts', () => {
  const h = harness()
  for (const escape of [true, false]) {
    const touch = { pointerType: 'touch', target: h.viewport }
    h.down(touch)
    h.down({ ...touch, pointerId: 2, isPrimary: false, clientX: 20 })
    h.move({ pointerId: 2, clientX: 210 })
    h.step()
    assert.equal(h.state.zoom, 4)
    if (escape) h.key('Escape')
    else h.document.dispatch('pointercancel', { pointerId: 2 })
    assert.equal(h.state.zoom, escape ? .5 : 4)
    if (escape) assert.deepEqual(plain(h.state.canvasCamera), { x: -20, y: 30 })
    assert.equal(h.viewport.captured.size, 0)
    assert.equal(h.document.listeners.get('pointermove').size, 0)
  }
})

test('Escape restores an unfinished card drag and cleans up pending frames', () => {
  const h = harness()
  h.down()
  h.move({ clientX: 60, clientY: 40 })
  h.step()
  h.move({ clientX: 70 })
  h.key('Escape')
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  assert.equal(h.frames.size, 0)
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.deepEqual(h.saves, [])
  assert.equal(h.document.listeners.get('pointermove').size, 0)
  h.move({ clientX: 100 })
  assert.equal(h.frames.size, 0)
})

test('window blur commits an unfinished card drag instead of snapping it back', () => {
  // A release that moves focus out of the iframe arrives after the user has
  // already positioned the card; the gesture commits at that position (the
  // bug was restoring the drag origin on this path).
  const h = harness()
  h.down()
  h.move({ clientX: 60, clientY: 40 })
  h.step()
  h.move({ clientX: 70 })
  h.window.dispatch('blur')
  assert.deepEqual(plain(h.dataCard.position), { x: 220, y: 200 })
  assert.equal(h.frames.size, 0)
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.equal(h.saves.length, 1)
  assert.deepEqual(h.saves[0].position, { x: 220, y: 200 })
  assert.equal(h.document.listeners.get('pointermove').size, 0)
  h.move({ clientX: 100 })
  assert.equal(h.frames.size, 0)
})

test('Space and middle button pan in screen pixels, then release temporary mode on blur', () => {
  for (const mode of ['space', 'middle', 'hand']) {
    const h = harness()
    if (mode === 'space') h.key(' ')
    if (mode === 'hand') h.key('h')
    h.down({ button: mode === 'middle' ? 1 : 0 })
    h.move({ clientX: 60, clientY: 30 })
    h.up({ clientX: 60, clientY: 30 })
    assert.deepEqual(plain(h.state.canvasCamera), { x: 30, y: 50 })
    assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
    assert.deepEqual(h.saves, [])
    h.window.dispatch('blur')
    assert.equal(vm.runInContext('spacePan', h.context), false)
  }
})

test('map keys respect focus, modifiers and composition; fit uses physical Digit keys', () => {
  const h = harness()
  h.key('!', { shiftKey: true, code: 'Digit1' })
  h.key('@', { shiftKey: true, code: 'Digit2' })
  h.key('f')
  assert.deepEqual(h.actions, [['fit', false], ['fit', true], ['focus', { preferSelection: true }]])
  const input = new HTMLTextAreaElement()
  input.matches.set('input, textarea, select', input)
  h.document.activeElement = input
  h.key('h')
  h.key('+')
  h.document.activeElement = h.viewport
  h.key('+', { ctrlKey: true })
  h.key('h', { isComposing: true })
  h.document.activeElement = new HTMLElement()
  h.key('f')
  assert.equal(h.actions.length, 3)
  assert.equal(vm.runInContext('canvasTool', h.context), 'select')
})

test('Space keeps native button activation instead of entering temporary pan mode', () => {
  const h = harness()
  const button = new HTMLElement()
  button.matches.set('.canvas-viewport, .canvas-controls', button)
  button.matches.set('button, [role="button"]', button)
  h.document.activeElement = button
  const event = h.key(' ')
  assert.equal(event.defaultPrevented, false)
  assert.equal(vm.runInContext('spacePan', h.context), false)
})

test('composer submit ignores IME, repeats and newline chords in both preferences', () => {
  const h = harness()
  const input = new HTMLTextAreaElement()
  const form = new HTMLFormElement()
  let sends = 0
  input.value = '未发送文字'
  input.matches.set('form[data-draft], form[data-compose]', form)
  form.requestSubmit = () => { sends++ }
  const enter = fields => h.app.dispatch('keydown', { key: 'Enter', target: input, ...fields })
  enter({})
  enter({ ctrlKey: true, shiftKey: true })
  enter({ ctrlKey: true, isComposing: true })
  enter({ ctrlKey: true, keyCode: 229 })
  h.app.dispatch('compositionstart', { target: input })
  enter({ ctrlKey: true })
  h.app.dispatch('compositionend', { target: input })
  enter({ ctrlKey: true, repeat: true })
  assert.equal(sends, 0)
  assert.equal(enter({ ctrlKey: true }).defaultPrevented, true)
  enter({ metaKey: true })
  assert.equal(sends, 2)
  h.context.preferences.sendShortcut = 'enter'
  assert.equal(enter({ shiftKey: true }).defaultPrevented, false)
  assert.equal(enter({}).defaultPrevented, true)
  assert.equal(sends, 3)
  input.value = ' '
  enter({})
  assert.equal(sends, 3)
})

test('a draft already being sent cannot submit a second new session or fork', async () => {
  for (const kind of ['new', 'branch', 'continue']) {
    const context = vm.createContext({
      state: { draft: { kind, text: '内容', sending: true } },
      render() { throw new Error('duplicate submission must not render or invoke RPC') },
    })
    vm.runInContext(snippet('async function submitDraft()', 'function threadsById()'), context)
    await context.submitDraft()
    assert.equal(context.state.draft.sending, true)
  }
})

test('a failed branch fork never clears the parent session pending reply', async () => {
  let reported = null
  const parent = { id: 'thread-parent', dshSessionId: 'session-parent' }
  const context = vm.createContext({
    state: {
      activeId: parent.id,
      workspace: { threads: [parent] },
      draft: { kind: 'branch', parentId: parent.id, atSeq: 2, text: '尝试分支', sending: false },
      pendingReplies: new Map([['session-parent', { text: '进行中', at: Date.now() }]]),
      error: '',
    },
    conversationCards: () => [],
    draftPlacement: () => null,
    render() {},
    invalidateCanvasGraph() {},
    setError(error) { reported = error },
    dshRpc: async () => { throw new Error('DSH 分支创建失败') },
  })
  vm.runInContext(snippet('async function submitDraft()', 'function threadsById()'), context)
  await context.submitDraft()
  assert.equal(context.state.pendingReplies.has('session-parent'), true)
  assert.equal(context.state.draft.sending, false)
  assert.match(reported.message, /分支创建失败/)
})

test('open-dsh ignores empty data-seq instead of sending seq 0 and guards missing threads', async () => {
  const posted = []
  let error = ''
  const clickListeners = []
  class FakeElement {
    constructor(dataset = {}) { this.dataset = dataset }
    closest(selector) { return selector === '[data-action]' ? this : null }
  }
  const context = vm.createContext({
    Element: FakeElement,
    HTMLElement: FakeElement,
    app: { addEventListener(type, fn) { if (type === 'click') clickListeners.push(fn) } },
    canvasViewport: () => null,
    performCanvasAction: () => false,
    post(type, payload) { posted.push({ type, payload }) },
    setError(message) { error = message },
    openBranch() { throw new Error('should not open branch without answer seq') },
    latestMessage: () => null,
    state: { workspace: { threads: [{ id: 't1', dshSessionId: 's1' }] } },
  })
  vm.runInContext(snippet("app.addEventListener('click', async event =>", "app.addEventListener('change', event =>"), context)
  const click = async dataset => clickListeners[0]({ target: new FakeElement(dataset), detail: 1 })
  await click({ action: 'open-dsh', thread: 't1', seq: '' })
  await click({ action: 'open-dsh', thread: 't1', seq: '12' })
  await click({ action: 'open-dsh', thread: 'missing', seq: '5' })
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [
    { type: 'synapse:open-session', payload: { sessionId: 's1' } },
    { type: 'synapse:open-session', payload: { sessionId: 's1', seq: 12 } },
  ])
  await click({ action: 'open-branch', thread: 't1', card: 't1:turn:1', seq: '' })
  assert.match(error, /最终回答/)
})
