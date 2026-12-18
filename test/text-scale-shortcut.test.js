import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')

class EventTarget {
  listeners = new Map()
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  dispatch(type, fields = {}) {
    const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...fields }
    for (const listener of [...this.listeners.get(type) ?? []]) listener(event)
    return event
  }
}

function harness({ desktop = true } = {}) {
  const window = new EventTarget()
  if (desktop) window.parent = { document: { documentElement: { dataset: { platform: 'darwin' } } } }
  else window.parent = window
  const document = { documentElement: { dataset: desktop ? { platform: 'darwin' } : {} } }
  const calls = []
  const preferences = { textScale: 1 }
  const context = vm.createContext({
    window, document, preferences,
    TEXT_SCALE_MIN: 0.8, TEXT_SCALE_MAX: 1.6, TEXT_SCALE_STEP: 0.05,
    DEFAULT_PREFERENCES: { textScale: 1 },
    setTextScale(value) { calls.push(['set', value]); preferences.textScale = value },
    adjustTextScale(direction) { calls.push(['adjust', direction]); preferences.textScale += direction * 0.05 },
  })
  const start = source.indexOf('function isDesktopHost()')
  const marker = "window.addEventListener('keydown', handleTextScaleShortcut)"
  const end = source.indexOf(marker, start)
  assert.ok(start >= 0 && end > start, 'missing text scale shortcut source')
  vm.runInContext(source.slice(start, end + marker.length), context)
  return {
    context, window, calls,
    press(fields = {}) { return window.dispatch('keydown', { code: 'Equal', metaKey: true, preventDefault() { this.defaultPrevented = true }, ...fields }) },
  }
}

test('Cmd/Ctrl + = and - adjust map text only when the desktop host owns the map', () => {
  const h = harness()
  for (const fields of [
    { code: 'Equal' }, { code: 'Equal', shiftKey: true }, { code: 'NumpadAdd' },
  ]) {
    const event = h.press(fields)
    assert.equal(event.defaultPrevented, true)
    assert.deepEqual(h.calls.at(-1), ['adjust', 1])
  }
  for (const fields of [{ code: 'Minus' }, { code: 'NumpadSubtract' }]) {
    const event = h.press(fields)
    assert.equal(event.defaultPrevented, true)
    assert.deepEqual(h.calls.at(-1), ['adjust', -1])
  }
  h.press({ code: 'Digit0' })
  assert.deepEqual(h.calls.at(-1), ['set', 1])
  assert.equal(h.context.preferences.textScale, 1)
})

test('web and standalone pages leave Cmd/Ctrl +/- to the browser zoom', () => {
  const h = harness({ desktop: false })
  const event = h.press()
  assert.equal(event.defaultPrevented, false)
  assert.deepEqual(h.calls, [])
})

test('Alt, Ctrl+Cmd, repeat, composing and already-handled input are ignored', () => {
  const h = harness()
  for (const fields of [
    { altKey: true }, { ctrlKey: true }, { repeat: true }, { isComposing: true },
  ]) {
    const event = h.press(fields)
    assert.equal(event.defaultPrevented, false)
  }
  const handled = h.press()
  handled.defaultPrevented = true
  const second = h.window.dispatch('keydown', { code: 'Equal', metaKey: true, defaultPrevented: true })
  assert.equal(second.defaultPrevented, true)
  assert.equal(h.calls.length, 1)
})
