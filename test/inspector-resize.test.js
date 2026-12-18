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
  classes = new Set()
  attributes = new Map()
  matches = new Map()
  classList = {
    add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)),
    toggle: (name, force) => force ? this.classes.add(name) : this.classes.delete(name),
    contains: name => this.classes.has(name),
  }
  closest(selector) { return this.matches.get(selector) ?? null }
  setAttribute(name, value) { this.attributes.set(name, value) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  focus() {}
}
class HTMLElement extends Element {}

function harness({ inspectorWidth = 460, viewportWidth = 1200 } = {}) {
  const document = new EventTarget()
  const rootStyle = new Map()
  document.documentElement = { style: { setProperty: (name, value) => rootStyle.set(name, value) } }
  document.body = new HTMLElement()
  const view = new HTMLElement()
  view.clientWidth = viewportWidth
  document.querySelector = selector => selector === '.canvas-view' ? view : null
  const inspector = new HTMLElement()
  inspector.getBoundingClientRect = () => ({ width: inspectorWidth })
  const handle = new HTMLElement()
  handle.captured = new Set()
  handle.setPointerCapture = id => handle.captured.add(id)
  handle.hasPointerCapture = id => handle.captured.has(id)
  handle.releasePointerCapture = id => handle.captured.delete(id)
  handle.matches.set('.card-inspector', inspector)
  handle.matches.set('.canvas-view', view)
  const frames = new Map()
  let nextFrame = 0
  const window = {
    requestAnimationFrame(callback) { const id = ++nextFrame; frames.set(id, callback); return id },
    cancelAnimationFrame(id) { frames.delete(id) },
  }
  const preferences = { inspectorWidth }
  const saves = []
  let applied = 0
  const context = vm.createContext({
    document, window, HTMLElement, Element,
    preferences, activeInspectorResize: null,
    INSPECTOR_CANVAS_GUTTER: 320, INSPECTOR_WIDTH_MIN: 320, INSPECTOR_WIDTH_MAX: 1600,
    applyPreferences() {
      applied += 1
      rootStyle.set('--card-inspector-pref-width', `${preferences.inspectorWidth}px`)
    },
    setPreference(key, value) { preferences[key] = value; saves.push([key, value]) },
  })
  vm.runInContext([
    snippet('function inspectorWidthMax(', 'function detailPage('),
    snippet('function beginInspectorResize(', 'function canvasViewport('),
  ].join('\n'), context)
  return {
    context, document, inspector, handle, preferences, saves, rootStyle, frames,
    get applied() { return applied },
    step() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()) },
  }
}

const pointer = (fields = {}) => ({ pointerId: 1, clientX: 500, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...fields })

test('dragging the inspector handle widens the panel and persists the final width', () => {
  const h = harness()
  const event = pointer()
  h.context.beginInspectorResize(event, h.handle)
  assert.equal(event.defaultPrevented, true)
  h.document.dispatch('pointermove', pointer({ clientX: 300 }))
  h.step()
  assert.equal(h.rootStyle.get('--card-inspector-pref-width'), '660px')
  assert.equal(h.inspector.classes.has('is-resizing'), true)
  assert.equal(h.document.body.classes.has('is-resizing-inspector'), true)
  assert.equal(h.handle.getAttribute('aria-valuenow'), '660')
  h.document.dispatch('pointerup', pointer({ clientX: 300 }))
  assert.deepEqual(h.saves, [['inspectorWidth', 660]])
  assert.equal(h.inspector.classes.has('is-resizing'), false)
  assert.equal(h.document.body.classes.has('is-resizing-inspector'), false)
  assert.equal(h.handle.hasPointerCapture(1), false)
  assert.equal(h.document.listeners.get('pointermove')?.size ?? 0, 0)
  assert.equal(h.context.activeInspectorResize, null)
})

test('inspector width is clamped to the canvas bounds and cancellable', () => {
  const h = harness({ viewportWidth: 1000 })
  h.context.beginInspectorResize(pointer(), h.handle)
  h.document.dispatch('pointermove', pointer({ clientX: -500 }))
  h.step()
  assert.equal(h.rootStyle.get('--card-inspector-pref-width'), '680px')
  assert.equal(h.handle.getAttribute('aria-valuenow'), '680')
  h.context.activeInspectorResize.stop(true)
  assert.equal(h.preferences.inspectorWidth, 460)
  assert.equal(h.rootStyle.get('--card-inspector-pref-width'), '460px')
  assert.deepEqual(h.saves, [])
  assert.equal(h.applied, 1)
})

test('sub-threshold presses on the handle never resize or persist', () => {
  const h = harness()
  h.context.beginInspectorResize(pointer(), h.handle)
  h.document.dispatch('pointermove', pointer({ clientX: 501 }))
  h.document.dispatch('pointerup', pointer({ clientX: 501 }))
  assert.equal(h.rootStyle.get('--card-inspector-pref-width'), undefined)
  assert.deepEqual(h.saves, [])
  assert.equal(h.context.activeInspectorResize, null)
})
