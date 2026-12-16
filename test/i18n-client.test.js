import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

// Focused coverage for the host-page half's self-contained localization. The
// bridge mounts through the Host's ModuleLoader facade and never imports the
// iframe runtime, so these tests load client.js in a bare vm context and vary
// only window.navigator / window.localStorage.

const ORIGIN = 'http://127.0.0.1:3080'
const LOCALE_KEY = 'dsh-synapse:locale:v1'

const TAG = /<([a-z]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>/gi
const ATTRIBUTE = /([a-z-]+)(?:="([^"]*)")?/gi

function element(tagName) {
  const attributes = new Map()
  const listeners = new Map()
  const classes = new Set()
  const node = {
    tagName: tagName.toUpperCase(),
    children: [],
    hidden: false,
    removed: false,
    textContent: '',
    style: {},
    dataset: {},
    className: '',
    classList: {
      add: name => { classes.add(name) },
      remove: name => { classes.delete(name) },
      contains: name => classes.has(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : force
        if (on) classes.add(name)
        else classes.delete(name)
      },
    },
    setAttribute(name, value) { attributes.set(name, String(value)) },
    getAttribute(name) { return attributes.get(name) ?? null },
    hasAttribute(name) { return attributes.has(name) },
    addEventListener(type, listener) { listeners.set(type, listener) },
    removeEventListener(type) { listeners.delete(type) },
    append(child) { child.parent = node; node.children.push(child) },
    remove() {
      node.removed = true
      const parent = node.parent
      if (parent === undefined || parent === null) return
      const index = parent.children.indexOf(node)
      if (index !== -1) parent.children.splice(index, 1)
      node.parent = undefined
    },
    querySelector(selector) { return descendants(node).find(child => matches(child, selector)) ?? null },
    dispatch(type, event) { listeners.get(type)?.(event) },
  }
  let innerHTML = ''
  Object.defineProperty(node, 'innerHTML', {
    get: () => innerHTML,
    set: value => {
      innerHTML = value
      node.children = []
      for (const tag of value.matchAll(TAG)) {
        const child = element(tag[1])
        for (const attribute of tag[2].matchAll(ATTRIBUTE)) {
          const name = attribute[1]
          const attributeValue = attribute[2] ?? ''
          child.setAttribute(name, attributeValue)
          if (name === 'class') {
            child.className = attributeValue
            for (const className of attributeValue.split(/\s+/)) if (className !== '') child.classList.add(className)
          }
          if (name === 'hidden') child.hidden = true
        }
        node.children.push(child)
      }
    },
  })
  return node
}

function descendants(node) {
  return node.children.flatMap(child => [child, ...descendants(child)])
}

function matches(node, selector) {
  if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1))
  const attribute = /^\[([a-z-]+)="([^"]*)"\]$/.exec(selector)
  if (attribute !== null) return node.getAttribute(attribute[1]) === attribute[2]
  return node.tagName.toLowerCase() === selector.toLowerCase()
}

function sessionRow(id, fields = {}) {
  return {
    id,
    displayTitle: fields.displayTitle ?? id,
    cwd: fields.cwd,
    parentId: fields.parentId ?? null,
    blank: fields.blank ?? false,
    running: fields.running ?? false,
    retainedBy: fields.retainedBy ?? {},
  }
}

/** Minimal Storage double; the locale resolver re-reads it on every lookup. */
function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: key => { values.delete(key) },
  }
}

async function loadBridge(options = {}) {
  const rows = new Map((options.sessions ?? []).map(row => [row.id, row]))
  const retained = new Set(options.retained ?? [])
  const record = (list, value) => { list.push(structuredClone(value)) }
  const calls = { retain: [], released: [], prompts: [], opened: [], created: [], forked: [], archived: [], fetches: [], consumed: 0 }
  const posted = []
  const listListeners = new Set()
  const workspaceListeners = new Set()
  const chatListeners = new Set()
  const windowListeners = new Map()
  const addWindowListener = (type, listener) => {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set())
    windowListeners.get(type).add(listener)
  }
  const removeWindowListener = (type, listener) => { windowListeners.get(type)?.delete(listener) }

  const sessionFace = id => ({
    sessionId: id,
    getSnapshot: () => ({ sessionId: id, running: rows.get(id)?.running ?? false }),
    subscribe: listener => { chatListeners.add(listener); return () => chatListeners.delete(listener) },
    loadThrough: async () => {},
    prompt: async (content, mode) => {
      record(calls.prompts, { id, content, mode })
      if (options.promptThrows !== undefined) throw new Error(options.promptThrows)
      return options.promptResult ?? { ok: true }
    },
  })

  const bindings = new Map()
  const bindingOf = id => {
    if (!retained.has(id) || !rows.has(id)) return undefined
    let binding = bindings.get(id)
    if (binding === undefined) {
      binding = { sessionId: id, session: sessionFace(id) }
      bindings.set(id, binding)
    }
    return binding
  }

  const sessions = {
    list: {
      getSnapshot: () => ({ ids: [...rows.keys()], byId: Object.fromEntries(rows), phase: 'ready', projectionsBySession: {} }),
      subscribe: listener => { listListeners.add(listener); return () => listListeners.delete(listener) },
    },
    binding: bindingOf,
    retain: (id, retainOptions) => {
      if (!rows.has(id) || rows.get(id)?.retainFails === true) throw new Error(`unknown session ${id}`)
      record(calls.retain, { id, ...retainOptions })
      retained.add(id)
      return {
        sessionId: id,
        binding: bindingOf(id),
        ready: Promise.resolve(),
        release: () => {
          record(calls.released, id)
          retained.delete(id)
          bindings.delete(id)
        },
      }
    },
    create: async createOptions => {
      record(calls.created, createOptions)
      if (options.createError === true) throw new Error('create failed')
      const id = 'session-new'
      rows.set(id, sessionRow(id, { cwd: createOptions.cwd }))
      retained.add(id)
      return id
    },
    fork: async forkOptions => {
      record(calls.forked, forkOptions)
      if (options.forkError === true) throw new Error('fork failed')
      const id = 'session-fork'
      rows.set(id, sessionRow(id, { displayTitle: 'DSH 分支' }))
      return id
    },
  }

  const archivedSessionIds = new Set(options.archivedSessionIds ?? [])
  const workspaces = {
    list: {
      getSnapshot: () => ({
        items: options.workspaces ?? [],
        archivedSessionIds: [...archivedSessionIds],
        pinnedSessionIds: [],
        state: 'idle',
        phase: 'ready',
        error: null,
      }),
      subscribe: listener => { workspaceListeners.add(listener); return () => workspaceListeners.delete(listener) },
    },
  }
  if (options.archiveUnsupported !== true) {
    workspaces.archiveSession = async sessionId => {
      if (options.archiveError !== undefined) throw new Error(options.archiveError)
      archivedSessionIds.add(sessionId)
      record(calls.archived, sessionId)
      return { ok: true }
    }
  }

  const uiWorkspace = {
    openSession: target => {
      if (options.openSessionError === true) throw new Error('open failed')
      record(calls.opened, target)
    },
  }

  const uiConversation = {
    binding: id => {
      if (!retained.has(id)) throw new Error(`uiConversation.binding: unknown session "${id}"`)
      return {
        target: name => ({
          getSnapshot: () => ({ nodes: { values: () => [] }, legacy: { partial: null } }),
          subscribe: listener => { chatListeners.add(listener); return () => chatListeners.delete(listener) },
        }),
      }
    },
  }

  let dispose = () => {}
  const ctx = {
    sessions, workspaces, uiWorkspace, uiConversation,
    effect: effect => { dispose = effect() },
  }

  class HTMLElement {}
  class MutationObserver {
    constructor(callback) { this.callback = callback }
    observe() {}
    disconnect() {}
  }
  const documentElement = element('html')
  documentElement.hasAttribute = () => false
  const documentStub = {
    head: element('head'),
    body: element('body'),
    documentElement,
    createElement: tagName => element(tagName),
    querySelector: () => null,
    querySelectorAll: selector => {
      const selectors = selector.split(',').map(part => part.trim()).filter(part => part !== '')
      return [...descendants(documentStub.body), ...descendants(documentStub.head)]
        .filter(child => selectors.some(item => matches(child, item)))
    },
  }
  documentStub.body.hasAttribute = () => false

  let clock = 0
  let nextTimer = 0
  const timers = new Map()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const advance = async milliseconds => {
    const target = clock + milliseconds
    await settle()
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (next === undefined) break
      clock = next[1].at
      timers.delete(next[0])
      next[1].callback()
      await settle()
    }
    clock = target
    await settle()
  }
  const windowStub = {
    location: { origin: ORIGIN },
    addEventListener: addWindowListener,
    removeEventListener: removeWindowListener,
    innerWidth: 1024,
    innerHeight: 768,
    setTimeout: (callback, delay = 0) => {
      const id = ++nextTimer
      timers.set(id, { callback, at: clock + delay })
      return id
    },
    clearTimeout: id => { timers.delete(id) },
    requestAnimationFrame: callback => { callback(); return 1 },
  }
  const storage = options.storage === undefined ? undefined : createStorage(options.storage)
  if (storage !== undefined) windowStub.localStorage = storage
  if (options.storageThrows === true) {
    Object.defineProperty(windowStub, 'localStorage', { get: () => { throw new Error('SecurityError') } })
  }
  if (options.navigator !== undefined) windowStub.navigator = options.navigator
  else if (options.languages !== undefined || options.language !== undefined) {
    const navigator = {}
    if (options.languages !== undefined) navigator.languages = options.languages
    if (options.language !== undefined) navigator.language = options.language
    windowStub.navigator = navigator
  }

  let factory
  const context = {
    window: windowStub,
    document: documentStub,
    location: { origin: ORIGIN },
    queueMicrotask,
    fetch: async (url, init) => {
      record(calls.fetches, { url, body: JSON.parse(init.body), bytes: Buffer.byteLength(init.body) })
      return options.fetch === undefined
        ? { ok: true, status: 200, text: async () => { calls.consumed++; return '{}' } }
        : options.fetch(url, init)
    },
    TextEncoder,
    AbortController,
    CSS: { escape: value => value },
    HTMLElement,
    MutationObserver,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    console: options.quiet === true ? { ...console, warn: () => {} } : console,
  }
  windowStub.__ModuleLoader__ = { load: descriptor => { factory = descriptor.factory } }
  vm.createContext(context)
  vm.runInContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), context)
  const module = factory({})
  module.apply(ctx)
  const shell = documentStub.body.children[0]
  const frame = shell.querySelector('iframe')
  frame.contentWindow = { postMessage: message => { record(posted, message) } }

  const storageChanged = event => {
    for (const listener of [...(windowListeners.get('storage') ?? [])]) listener(event)
  }
  const switchEl = () => shell.querySelector('.dsh-synapse-switch')
  return {
    calls, posted, dispose, advance, settle, storage, storageChanged, switchEl,
    shell: () => shell,
    overlay: () => shell.querySelector('.dsh-synapse-overlay'),
    grip: () => shell.querySelector('.dsh-synapse-grip'),
    dialogButton: () => shell.querySelector('[data-view="dialog"]'),
    mapButton: () => shell.querySelector('[data-view="map"]'),
    frameTitle: () => shell.querySelector('iframe').getAttribute('title'),
    message: data => { for (const listener of [...(windowListeners.get('message') ?? [])]) listener({ origin: ORIGIN, data: { source: 'dsh-synapse', ...data } }) },
    listChanged: () => { for (const listener of [...listListeners]) listener() },
    workspaceChanged: () => { for (const listener of [...workspaceListeners]) listener() },
    post: type => posted.filter(message => message.type === type),
    storageListeners: () => windowListeners.get('storage')?.size ?? 0,
  }
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

function assertChinesePill(bridge) {
  assert.equal(bridge.switchEl().getAttribute('aria-label'), '视图切换')
  assert.equal(bridge.grip().getAttribute('aria-label'), '拖动位置')
  assert.equal(bridge.grip().getAttribute('title'), '拖动位置（双击复位，方向键微调）')
  assert.equal(bridge.dialogButton().textContent, '对话')
  assert.equal(bridge.mapButton().textContent, '会话地图')
  assert.equal(bridge.frameTitle(), '会话地图')
}

function assertEnglishPill(bridge) {
  assert.equal(bridge.switchEl().getAttribute('aria-label'), 'View switcher')
  assert.equal(bridge.grip().getAttribute('aria-label'), 'Drag to move')
  assert.equal(bridge.grip().getAttribute('title'), 'Drag to move (double-click to reset, arrow keys to nudge)')
  assert.equal(bridge.dialogButton().textContent, 'Dialogue')
  assert.equal(bridge.mapButton().textContent, 'Session Map')
  assert.equal(bridge.frameTitle(), 'Session Map')
}

test('bare host context defaults to Chinese with identical source copy and ungrouped title', async () => {
  const bridge = await loadBridge({ quiet: true })
  assertChinesePill(bridge)

  bridge.message({ type: 'synapse:request-current' })
  const workspaces = bridge.post('synapse:workspaces').at(-1).workspaces
  assert.equal(workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, '未分组')

  bridge.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: '   ' })
  assert.equal(bridge.post('synapse:bridge-error')[0].message, '消息不能为空')

  bridge.message({ type: 'synapse:send-message', requestId: 'r2', sessionId: 'missing', text: 'hello' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, '关联的 DSH 会话已不可用')
  bridge.dispose()
})

test('navigator languages select English and unsupported languages fall back to Chinese', async () => {
  const english = await loadBridge({ languages: ['fr-FR', 'en-US'], quiet: true })
  assertEnglishPill(english)
  english.message({ type: 'synapse:request-current' })
  assert.equal(english.post('synapse:workspaces').at(-1).workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, 'Ungrouped')
  english.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: '' })
  assert.equal(english.post('synapse:bridge-error')[0].message, 'Message cannot be empty.')
  english.dispose()

  const byLanguage = await loadBridge({ languages: [], language: 'en-GB', quiet: true })
  assertEnglishPill(byLanguage)
  byLanguage.dispose()

  const unsupported = await loadBridge({ languages: ['fr-FR', 'de-DE'], language: 'fr-FR', quiet: true })
  assertChinesePill(unsupported)
  unsupported.dispose()
})

test('localStorage override wins over navigator and invalid or inaccessible storage falls back cleanly', async () => {
  const forcedChinese = await loadBridge({ languages: ['en-US'], storage: { [LOCALE_KEY]: 'zh-CN' }, quiet: true })
  assertChinesePill(forcedChinese)
  forcedChinese.dispose()

  const forcedEnglish = await loadBridge({ languages: ['zh-CN'], storage: { [LOCALE_KEY]: 'en-US' }, quiet: true })
  assertEnglishPill(forcedEnglish)
  forcedEnglish.dispose()

  const invalidOverride = await loadBridge({ languages: ['en-US'], storage: { [LOCALE_KEY]: 'fr-FR' }, quiet: true })
  assertEnglishPill(invalidOverride)
  invalidOverride.dispose()

  const inaccessible = await loadBridge({ languages: ['en-US'], storageThrows: true, quiet: true })
  assertEnglishPill(inaccessible)
  inaccessible.dispose()
})

test('storage events update pill labels, titles, and the ungrouped snapshot live', async () => {
  const bridge = await loadBridge({ languages: ['zh-CN'], storage: {}, quiet: true })
  assertChinesePill(bridge)
  bridge.message({ type: 'synapse:map-ready' })
  assert.equal(bridge.overlay().hidden, false)
  assert.equal(bridge.post('synapse:workspaces').at(-1).workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, '未分组')

  // Same-origin storage events are how the iframe's setLocale() reaches this
  // host document; the pill must follow without re-applying or reloading.
  bridge.storage.setItem(LOCALE_KEY, 'en')
  bridge.storageChanged({ key: LOCALE_KEY, newValue: 'en' })
  assertEnglishPill(bridge)
  assert.equal(bridge.overlay().hidden, false)
  assert.equal(bridge.post('synapse:workspaces').at(-1).workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, 'Ungrouped')

  bridge.storage.setItem(LOCALE_KEY, 'zh-CN')
  bridge.storageChanged({ key: LOCALE_KEY, newValue: 'zh-CN' })
  assertChinesePill(bridge)
  assert.equal(bridge.post('synapse:workspaces').at(-1).workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, '未分组')

  // Writes to other keys and the switch-position key are ignored.
  bridge.storage.setItem(LOCALE_KEY, 'en')
  bridge.storageChanged({ key: 'dsh-synapse:switch-position:v1', newValue: 'x' })
  assertChinesePill(bridge)

  // localStorage.clear() arrives with key null and re-evaluates the locale.
  bridge.storageChanged({ key: null, newValue: null })
  assertEnglishPill(bridge)

  bridge.dispose()
  assert.equal(bridge.storageListeners(), 0)
  const afterDispose = bridge.dialogButton().textContent
  bridge.storage.setItem(LOCALE_KEY, 'zh-CN')
  bridge.storageChanged({ key: LOCALE_KEY, newValue: 'zh-CN' })
  assert.equal(bridge.dialogButton().textContent, afterDispose)
})

test('English bridge errors interpolate params and keep the oversized-row retry sentinel language-independent', async () => {
  let bridge = await loadBridge({
    languages: ['en-US'],
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => ({ ok: false, status: 503, text: async () => '{"error":"temporary"}' }),
    quiet: true,
  })
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'Session sync failed (HTTP 503)')
  // A retryable HTTP failure still retries; only the user-facing text changed.
  await bridge.advance(1_000)
  assert.equal(bridge.calls.fetches.length, 2)
  bridge.dispose()

  bridge = await loadBridge({
    languages: ['en-US'],
    sessions: [sessionRow('a', { cwd: '/work', displayTitle: '中'.repeat(9_000) })],
    quiet: true,
  })
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 0)
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, "A session's metadata is too large to sync.")
  // The oversized row must still halt the retry loop under English labels.
  await bridge.advance(60_000)
  assert.equal(bridge.calls.fetches.length, 0)
  bridge.dispose()
})

test('English diagnostics cover missing sessions, host refusals, and archive, fork, and create failures', async () => {
  let bridge = await loadBridge({ languages: ['en-US'], openSessionError: true, quiet: true })
  bridge.message({ type: 'synapse:activate-session', sessionId: 'gone' })
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'The linked DSH session is no longer available.')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], sessions: [sessionRow('session-live')], promptResult: { ok: false }, quiet: true })
  bridge.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: 'hello' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'DSH did not accept this message.')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], sessions: [sessionRow('session-live')], promptResult: { ok: false, error: { message: 'host refusal' } }, quiet: true })
  bridge.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: 'hello' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'host refusal')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], sessions: [sessionRow('session-a')], archiveError: 'locked by host', quiet: true })
  bridge.message({ type: 'synapse:archive-session', requestId: 'r-a', sessionId: 'session-a' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'Failed to archive in DSH: locked by host')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], sessions: [sessionRow('session-a')], archiveUnsupported: true, quiet: true })
  bridge.message({ type: 'synapse:archive-session', requestId: 'r-a', sessionId: 'session-a' })
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'This version of DSH does not support archiving.')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], sessions: [sessionRow('session-parent')], forkError: true, quiet: true })
  bridge.message({ type: 'synapse:fork-session', requestId: 'r-f', sessionId: 'session-parent' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'Could not create a DSH branch. Make sure the source session has finished its current turn.')
  bridge.dispose()

  bridge = await loadBridge({ languages: ['en-US'], createError: true, quiet: true })
  bridge.message({ type: 'synapse:create-session', requestId: 'r-c' })
  await flush()
  assert.equal(bridge.post('synapse:bridge-error').at(-1).message, 'Could not create a DSH session. Select a working directory in DSH first.')
  bridge.dispose()
})

test('the real iframe runtime setLocale() reaches the host pill through cross-document storage events', async () => {
  const bridge = await loadBridge({ languages: ['zh-CN'], storage: {}, quiet: true })
  assertChinesePill(bridge)
  bridge.message({ type: 'synapse:map-ready' })

  // A second document (the map iframe) shares localStorage. Writes there fire
  // storage events in the host document, which is the bridge for setLocale().
  const iframeStorage = {
    getItem: key => bridge.storage.getItem(key),
    setItem: (key, value) => {
      bridge.storage.setItem(key, value)
      bridge.storageChanged({ key, oldValue: null, newValue: String(value), storageArea: iframeStorage })
    },
    removeItem: key => {
      bridge.storage.removeItem(key)
      bridge.storageChanged({ key, oldValue: 'en', newValue: null, storageArea: iframeStorage })
    },
  }
  const iframeWindow = { navigator: { languages: ['zh-CN'], language: 'zh-CN' }, localStorage: iframeStorage }
  const iframeContext = vm.createContext({ window: iframeWindow })
  vm.runInContext(await readFile(new URL('../i18n.js', import.meta.url), 'utf8'), iframeContext)
  const iframeI18n = iframeContext.SynapseI18n
  assert.equal(iframeI18n.getLocale(), 'zh-CN')

  assert.equal(iframeI18n.setLocale('en'), 'en')
  assertEnglishPill(bridge)
  assert.equal(bridge.post('synapse:workspaces').at(-1).workspaces.find(workspace => workspace.id === 'dsh-ungrouped').title, 'Ungrouped')

  assert.equal(iframeI18n.setLocale('zh-CN'), 'zh-CN')
  assertChinesePill(bridge)

  assert.equal(iframeI18n.setLocale('en'), 'en')
  assertEnglishPill(bridge)
  assert.equal(iframeI18n.setLocale(null), 'zh-CN')
  assertChinesePill(bridge)
  bridge.dispose()
})
