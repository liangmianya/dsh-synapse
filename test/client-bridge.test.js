import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

/**
 * These tests drive the browser half against doubles of the v0.1.7-rc.2 Client
 * services. Every double mirrors the published contract of the service it
 * replaces (`@deepseek-ai/dsh-api-session-controller/client`,
 * `@deepseek-ai/dsh-api-workspace-controller/client`,
 * `@deepseek-ai/dsh-client-ui-workspace`, `@deepseek-ai/dsh-client-ui-conversation`),
 * so a call the real Client does not answer fails here instead of in the page.
 */

const TAG = /<([a-z]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>/gi
const ATTRIBUTE = /([a-z-]+)(?:="([^"]*)")?/gi
const ORIGIN = 'http://127.0.0.1:3080'

/**
 * Element double covering the DOM surface `client.js` touches: attributes, a
 * class list, recorded listeners, and flat children parsed from the single
 * static `innerHTML` assignment that builds the plugin's shell.
 * @param tagName - element tag name.
 * @returns the element double.
 */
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
    // `append`/`remove` keep the parent link so removal really detaches, which
    // is what the bridge relies on when it clears a previous instance's pill.
    append(child) { child.parent = node; node.children.push(child) },
    remove() {
      node.removed = true
      const parent = node.parent
      if (parent === undefined || parent === null) return
      const index = parent.children.indexOf(node)
      if (index !== -1) parent.children.splice(index, 1)
      node.parent = undefined
    },
    scrollIntoView() { node.scrolled = true },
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

/**
 * @param node - subtree root.
 * @returns every descendant element.
 */
function descendants(node) {
  return node.children.flatMap(child => [child, ...descendants(child)])
}

/**
 * @param node - candidate element.
 * @param selector - `.class`, `[attr="value"]`, or a bare tag name.
 * @returns whether the element matches.
 */
function matches(node, selector) {
  if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1))
  const attribute = /^\[([a-z-]+)="([^"]*)"\]$/.exec(selector)
  if (attribute !== null) return node.getAttribute(attribute[1]) === attribute[2]
  return node.tagName.toLowerCase() === selector.toLowerCase()
}

/** One Client Session row as `SessionSummary` publishes it. */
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

/**
 * Build the browser half's environment and doubles.
 * @param options - Session rows, retained ids, Workspace rows, Chat state, and the anchor row key.
 * @returns the declared inject list, recorded calls, and the page-side controls.
 */
async function loadBridge(options = {}) {
  const rows = new Map((options.sessions ?? []).map(row => [row.id, row]))
  const retained = new Set(options.retained ?? [])
  // Values produced inside the vm carry that realm's prototypes, which strict
  // deep equality rejects; every recorded value crosses back through
  // `structuredClone` so assertions compare this realm's objects.
  const record = (list, value) => { list.push(structuredClone(value)) }
  const calls = { retain: [], released: [], prompts: [], opened: [], created: [], forked: [], archived: [], fetches: [], subscriptions: 0, consumed: 0, scans: 0 }
  const posted = []
  const listListeners = new Set()
  const workspaceListeners = new Set()
  const chatListeners = new Set()
  const sessionListeners = new Set()
  const chatActivated = []
  const windowListeners = new Map()

  const chatSnapshot = {
    // The activated view source `target('chat')` resolves to is the only place
    // the in-flight reply and the anchor seq -> key index remain observable.
    nodes: { values: () => options.chatNodes ?? [] },
    // DSH 0.4 dropped the legacy partial; tests that model its ChatSnapshot
    // omit this field entirely.
    ...(options.withLegacy === false ? {} : { legacy: { partial: options.partial ?? null } }),
  }

  const sessionFace = id => ({
    sessionId: id,
    getSnapshot: () => ({ sessionId: id, running: rows.get(id)?.running ?? false }),
    subscribe: listener => {
      calls.subscriptions += 1
      sessionListeners.add(listener)
      return () => sessionListeners.delete(listener)
    },
    loadThrough: options.loadThrough ?? (async () => {}),
    prompt: async (content, mode) => {
      record(calls.prompts, { id, content, mode })
      return { ok: true }
    },
  })

  // `ClientSessions.binding(id)` returns `scopes.get(id)?.binding`, so the
  // object is identity-stable for one generation and replaced by the next.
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
      subscribe: listener => {
        calls.subscriptions += 1
        listListeners.add(listener)
        return () => listListeners.delete(listener)
      },
    },
    binding: bindingOf,
    retain: (id, retainOptions) => {
      if (!rows.has(id)) throw new Error(`unknown session ${id}`)
      record(calls.retain, { id, ...retainOptions })
      retained.add(id)
      return {
        sessionId: id,
        binding: bindingOf(id),
        ready: Promise.resolve(),
        release: () => {
          record(calls.released, id)
          retained.delete(id)
          // Retiring the generation retires its binding object.
          bindings.delete(id)
        },
      }
    },
    create: async createOptions => {
      record(calls.created, createOptions)
      const id = 'session-new'
      rows.set(id, sessionRow(id, { cwd: createOptions.cwd }))
      retained.add(id)
      return id
    },
    fork: async forkOptions => {
      if (options.forkError !== undefined) throw options.forkError
      record(calls.forked, forkOptions)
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
      subscribe: listener => {
        calls.subscriptions += 1
        workspaceListeners.add(listener)
        return () => workspaceListeners.delete(listener)
      },
    },
    // Mirrors the Workspace Controller's archive action: it is the only archive
    // set, so the double refuses nothing and records the call.
    archiveSession: async sessionId => {
      archivedSessionIds.add(sessionId)
      record(calls.archived, sessionId)
      return { ok: true }
    },
  }

  const uiWorkspace = {
    openSession: target => {
      if (options.openSessionError !== undefined) throw options.openSessionError
      record(calls.opened, target)
    },
  }

  const uiConversation = {
    binding: id => {
      if (options.chatUnavailable === true) throw new Error('uiConversation.binding: no Chat target registered')
      if (!retained.has(id)) throw new Error(`uiConversation.binding: unknown session "${id}"`)
      return {
        target: name => ({
          getSnapshot: () => chatSnapshot,
          subscribe: listener => {
            calls.subscriptions += 1
            chatActivated.push(name)
            chatListeners.add(listener)
            return () => chatListeners.delete(listener)
          },
        }),
      }
    },
  }

  let dispose = () => {}
  const ctx = {
    sessions,
    workspaces,
    uiWorkspace,
    uiConversation,
    effect: effect => { dispose = effect() },
  }

  class HTMLElement {}
  const observers = []
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe() {}
    disconnect() {}
  }
  let anchorScrolled = false
  const documentElement = element('html')
  documentElement.hasAttribute = () => false
  const documentStub = {
    head: element('head'),
    body: element('body'),
    documentElement,
    createElement: tagName => element(tagName),
    querySelector: selector => options.anchorKey !== undefined && selector.includes(options.anchorKey)
      ? Object.assign(new HTMLElement(), { scrollIntoView: () => { anchorScrolled = true } })
      : null,
    // The bridge clears leftovers from a previous instance with a
    // comma-separated selector list, so the double supports that shape.
    querySelectorAll: selector => {
      calls.scans += 1
      const selectors = selector.split(',').map(part => part.trim()).filter(part => part !== '')
      return [...descendants(documentStub.body), ...descendants(documentStub.head)]
        .filter(child => selectors.some(item => matches(child, item)))
    },
  }
  documentStub.body.hasAttribute = () => false
  // A pill a previous plugin instance left on the page.
  const stalePill = element('div')
  stalePill.className = 'dsh-synapse-switch'
  stalePill.classList.add('dsh-synapse-switch')
  if (options.stalePill === true) documentStub.body.append(stalePill)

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
    addEventListener: (type, listener) => { windowListeners.set(type, listener) },
    removeEventListener: type => { windowListeners.delete(type) },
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
    console,
  }
  // The registration facade the Host shell provides: it only captures the lazy
  // factory, because the bridge registers no side effect before `apply`.
  windowStub.__ModuleLoader__ = { load: descriptor => { factory = descriptor.factory } }
  vm.createContext(context)
  vm.runInContext(await readFile(new URL('../client.js', import.meta.url), 'utf8'), context)

  const module = factory({})
  module.apply(ctx)
  // Keep the mounted shell addressable: disposal detaches it from the body, so
  // `body.children[0]` no longer resolves to it afterwards.
  const shell = documentStub.body.children[0]
  // `send` posts through `frame.contentWindow`, which a real iframe populates.
  const frame = shell.querySelector('iframe')
  frame.contentWindow = { postMessage: message => { record(posted, message) } }

  return {
    inject: [...module.inject],
    calls,
    posted,
    chatActivated,
    dispose: () => dispose(),
    advance,
    settle,
    setSession: row => { rows.set(row.id, row) },
    deleteSession: id => { rows.delete(id) },
    workspaceChanged: () => { for (const listener of [...workspaceListeners]) listener() },
    mutations: () => { for (const observer of [...observers]) observer.callback() },
    activeSubscriptions: () => listListeners.size + workspaceListeners.size + chatListeners.size + sessionListeners.size,
    // Replace a same-id generation without dropping its retention.
    retire: id => { bindings.delete(id) },
    // Flip the Host-reported running bit the list row carries.
    setRunning: (id, running) => { rows.set(id, { ...rows.get(id), running }) },
    message: data => windowListeners.get('message')?.({ origin: ORIGIN, data: { source: 'dsh-synapse', ...data } }),
    keydown: event => windowListeners.get('keydown')?.(event),
    shell: () => shell,
    switchElement: () => shell.querySelector('.dsh-synapse-switch'),
    stalePill: () => stalePill,
    overlay: () => shell.querySelector('.dsh-synapse-overlay'),
    anchorScrolled: () => anchorScrolled,
    chatChanged: () => { for (const listener of [...chatListeners]) listener() },
    listChanged: () => { for (const listener of [...listListeners]) listener() },
    sessionChanged: () => { for (const listener of [...sessionListeners]) listener() },
    postedOf: type => posted.filter(message => message.type === type),
  }
}

test('declares the v0.1.7 Client services it calls', async () => {
  const bridge = await loadBridge()

  assert.deepEqual(bridge.inject, ['sessions', 'workspaces', 'uiWorkspace', 'uiConversation', 'layout'])
})

test('mounts one switch and one hidden map overlay into the page', async () => {
  const bridge = await loadBridge()

  assert.equal(bridge.shell().className, 'dsh-synapse-host')
  assert.equal(descendants(bridge.shell()).filter(node => matches(node, '.dsh-synapse-switch')).length, 1)
  assert.equal(descendants(bridge.shell()).filter(node => matches(node, 'iframe')).length, 1)
  assert.equal(bridge.overlay().hidden, true)
  // The iframe asks for visibility once its message listener is ready.
  bridge.message({ type: 'synapse:request-current' })
  assert.equal(bridge.postedOf('synapse:map-closed').length, 1)
})

test('derives the current session from the Main view reference count', async () => {
  const bridge = await loadBridge({
    sessions: [
      sessionRow('session-idle', { displayTitle: '闲置' }),
      sessionRow('session-current', { displayTitle: '当前', cwd: '/work', retainedBy: { mainView: 1 } }),
    ],
  })

  bridge.message({ type: 'synapse:request-current' })

  assert.deepEqual(bridge.postedOf('synapse:current-session')[0].session, { id: 'session-current', title: '当前', cwd: '/work' })
})

test('reports no current session while nothing retains the Main view', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-idle')] })

  bridge.message({ type: 'synapse:request-current' })

  assert.equal(bridge.postedOf('synapse:current-session')[0].session, null)
})

test('syncs every catalogued session to the canvas endpoint', async () => {
  const bridge = await loadBridge({
    sessions: [
      sessionRow('session-a', { displayTitle: 'A', cwd: '/a' }),
      sessionRow('session-b', { displayTitle: 'B', cwd: '/a', parentId: 'session-a', blank: true }),
    ],
  })

  bridge.message({ type: 'synapse:map-ready' })
  await bridge.advance(300)

  assert.equal(new URL(bridge.calls.fetches[0].url, `${ORIGIN}/`).href, `${ORIGIN}/synapse/api/sessions/sync`)
  assert.deepEqual(bridge.calls.fetches[0].body.sessions, [
    { id: 'session-a', title: 'A', cwd: '/a', parentId: null, blank: false },
    { id: 'session-b', title: 'B', cwd: '/a', parentId: 'session-a', blank: true },
  ])
})

test('activates a session through the Workspace UI without closing the map', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-target', { retainedBy: { mainView: 1 } })] })
  bridge.message({ type: 'synapse:map-ready' })

  bridge.message({ type: 'synapse:activate-session', sessionId: 'session-target' })

  assert.deepEqual(bridge.calls.opened, ['session-target'])
  assert.equal(bridge.overlay().hidden, false)
})

test('host Escape delegates to the map and preserves the visible overlay', async () => {
  const bridge = await loadBridge()
  let prevented = 0
  const event = { key: 'Escape', preventDefault() { prevented++ } }
  bridge.keydown(event)
  assert.equal(prevented, 0)
  bridge.message({ type: 'synapse:map-ready' })
  bridge.keydown(event)
  assert.equal(prevented, 1)
  assert.equal(bridge.postedOf('synapse:escape').length, 1)
  assert.equal(bridge.overlay().hidden, false)
  bridge.keydown({ ...event, isComposing: true })
  bridge.keydown({ ...event, defaultPrevented: true })
  assert.equal(bridge.postedOf('synapse:escape').length, 1)
})

test('opens a session and closes the map without a controller-level open call', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-target', { retainedBy: { mainView: 1 } })] })
  bridge.message({ type: 'synapse:map-ready' })

  bridge.message({ type: 'synapse:open-session', sessionId: 'session-target' })

  assert.deepEqual(bridge.calls.opened, ['session-target'])
  assert.equal(bridge.overlay().hidden, true)
})

test('pages history and scrolls when the requested turn is outside the loaded window', async () => {
  const chatNodes = []
  const bridge = await loadBridge({
    sessions: [sessionRow('session-target', { retainedBy: { mainView: 1 } })],
    retained: ['session-target'],
    chatNodes,
    anchorKey: 'node-9',
    loadThrough: async () => {
      if (!chatNodes.some(node => node.anchorSeq === 9)) chatNodes.push({ anchorSeq: 9, key: 'node-9' })
    },
  })
  bridge.message({ type: 'synapse:map-ready' })

  bridge.message({ type: 'synapse:open-session', sessionId: 'session-target', seq: 9 })
  await bridge.advance(800)

  assert.equal(bridge.anchorScrolled(), true)
})

test('does not throw when the opened session has no chat target yet', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-target')], retained: [] })
  bridge.message({ type: 'synapse:map-ready' })

  assert.doesNotThrow(() => bridge.message({ type: 'synapse:open-session', sessionId: 'session-target', seq: 7 }))
})

test('scrolls the opened conversation to the requested turn anchor', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-target', { retainedBy: { mainView: 1 } })],
    retained: ['session-target'],
    chatNodes: [{ anchorSeq: 7, key: 'node-7' }],
    anchorKey: 'node-7',
  })
  bridge.message({ type: 'synapse:map-ready' })

  bridge.message({ type: 'synapse:open-session', sessionId: 'session-target', seq: 7 })
  await bridge.advance(300)

  assert.equal(bridge.anchorScrolled(), true)
})

test('sends a prompt through an owned Session reference and releases it', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-live')] })

  bridge.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: '  继续分析  ' })
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.deepEqual(bridge.calls.retain, [{ id: 'session-live', source: 'synapse' }])
  assert.deepEqual(bridge.calls.prompts, [{ id: 'session-live', content: [{ type: 'text', text: '继续分析' }], mode: 'queue' }])
  assert.deepEqual(bridge.calls.released, ['session-live'])
  assert.deepEqual(bridge.postedOf('synapse:message-sent')[0], { source: 'dsh-synapse', type: 'synapse:message-sent', requestId: 'r1', sessionId: 'session-live' })
})

test('rejects an empty message without acquiring a reference', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-live')] })

  bridge.message({ type: 'synapse:send-message', requestId: 'r1', sessionId: 'session-live', text: '   ' })

  assert.deepEqual(bridge.calls.retain, [])
  assert.equal(bridge.postedOf('synapse:bridge-error')[0].message, '消息不能为空')
})

test('mirrors the streaming reply the activated Chat view publishes', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-live', { retainedBy: { mainView: 1 }, running: true })],
    retained: ['session-live'],
    partial: { turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: '略' }, { kind: 'text', text: '正在分析' }] },
  })
  bridge.message({ type: 'synapse:map-ready' })

  assert.deepEqual(bridge.chatActivated, ['chat'])
  assert.deepEqual(bridge.postedOf('synapse:live-reply')[0], { source: 'dsh-synapse', type: 'synapse:live-reply', sessionId: 'session-live', running: true, text: '正在分析' })

  bridge.chatChanged()
  assert.equal(bridge.postedOf('synapse:live-reply').length, 2)
  assert.equal(bridge.postedOf('synapse:live-reply')[1].text, '正在分析')
})

test('reads the streaming reply from the DSH 0.4 ChatSnapshot nodes', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-live', { retainedBy: { mainView: 1 }, running: true })],
    retained: ['session-live'],
    withLegacy: false,
    chatNodes: [
      { anchorSeq: 1, key: 'settled', kind: 'assistant-step', data: { status: 'settled', turn: 1, step: 1, blocks: [{ kind: 'text', text: '上一段' }] } },
      { anchorSeq: 2, key: 'running', kind: 'assistant-step', data: { status: 'running', turn: 1, step: 2, blocks: [{ kind: 'reasoning', text: '略' }, { kind: 'text', text: '正在分析' }] } },
    ],
  })
  bridge.message({ type: 'synapse:map-ready' })

  assert.deepEqual(bridge.postedOf('synapse:live-reply')[0], { source: 'dsh-synapse', type: 'synapse:live-reply', sessionId: 'session-live', running: true, text: '正在分析' })
})

test('keeps syncing sessions when the DSH 0.4 ChatSnapshot has no legacy partial', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-live', { retainedBy: { mainView: 1 }, running: true })],
    retained: ['session-live'],
    withLegacy: false,
    chatNodes: [
      { anchorSeq: 2, key: 'running', kind: 'assistant-step', data: { status: 'running', turn: 1, step: 1, blocks: [{ kind: 'text', text: '正在分析' }] } },
    ],
  })
  bridge.message({ type: 'synapse:map-ready' })
  assert.deepEqual(bridge.postedOf('synapse:workspaces').at(-1).workspaces.at(-1).sessionIds, ['session-live'])
  assert.deepEqual(bridge.postedOf('synapse:live-reply')[0].text, '正在分析')

  bridge.setSession(sessionRow('session-new', { displayTitle: '新会话', cwd: '/work' }))
  bridge.listChanged()

  assert.deepEqual(bridge.postedOf('synapse:workspaces').at(-1).workspaces.at(-1).sessionIds, ['session-live', 'session-new'])
  assert.equal(bridge.postedOf('synapse:current-session').at(-1).session.id, 'session-live')
})

test('rebuilds the live record when a same-id generation is replaced', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-live', { retainedBy: { mainView: 1 } })],
    retained: ['session-live'],
    partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: '第一代' }] },
  })
  bridge.message({ type: 'synapse:map-ready' })
  assert.equal(bridge.calls.subscriptions, 4)
  assert.equal(bridge.postedOf('synapse:live-reply').length, 1)

  bridge.retire('session-live')
  bridge.listChanged()

  // The retired generation's two subscriptions are gone and exactly one fresh
  // pair replaced them.
  assert.equal(bridge.calls.subscriptions, 6)
  assert.equal(bridge.postedOf('synapse:live-reply').length, 2)
  bridge.chatChanged()
  assert.equal(bridge.postedOf('synapse:live-reply').length, 3)
})

test('observes a running Session the Client has not retained', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-bg', { running: true })],
    partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: '后台在跑' }] },
  })

  bridge.message({ type: 'synapse:map-ready' })

  // The plugin owns the reference that makes this Chat view readable: 0.1.7
  // mints no Session scope implicitly, so a running card would otherwise show
  // no live state at all.
  assert.deepEqual(bridge.calls.retain, [{ id: 'session-bg', source: 'synapse' }])
  assert.deepEqual(bridge.chatActivated, ['chat'])
  assert.deepEqual(bridge.postedOf('synapse:live-reply')[0], { source: 'dsh-synapse', type: 'synapse:live-reply', sessionId: 'session-bg', running: true, text: '后台在跑' })
})

test('releases its own reference once the Session stops running', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-bg', { running: true })] })
  bridge.message({ type: 'synapse:map-ready' })
  assert.deepEqual(bridge.calls.retain, [{ id: 'session-bg', source: 'synapse' }])

  bridge.setRunning('session-bg', false)
  bridge.listChanged()

  assert.deepEqual(bridge.calls.released, ['session-bg'])
  assert.deepEqual(bridge.postedOf('synapse:live-reply').at(-1), { source: 'dsh-synapse', type: 'synapse:live-reply', sessionId: 'session-bg', running: false, text: '' })
})

test('still reports a running Session whose Chat view is unavailable', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-bg', { running: true })],
    chatUnavailable: true,
  })

  bridge.message({ type: 'synapse:map-ready' })

  assert.deepEqual(bridge.chatActivated, [])
  assert.deepEqual(bridge.postedOf('synapse:live-reply')[0], { source: 'dsh-synapse', type: 'synapse:live-reply', sessionId: 'session-bg', running: true, text: '' })
})

test('leaves an idle Session it neither owns nor needs unobserved', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-idle')] })

  bridge.message({ type: 'synapse:request-current' })

  assert.deepEqual(bridge.chatActivated, [])
  assert.deepEqual(bridge.postedOf('synapse:live-reply'), [])
})

test('creates a session without moving the DSH current selection', async () => {
  const bridge = await loadBridge({ sessions: [] })

  bridge.message({ type: 'synapse:create-session', requestId: 'r1', workspaceId: 'workspace-1' })
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.deepEqual(bridge.calls.created, [{ workspaceId: 'workspace-1' }])
  assert.deepEqual(bridge.calls.opened, [])
  assert.deepEqual(bridge.postedOf('synapse:created-session')[0].session, { id: 'session-new', title: 'session-new', cwd: null })
})

test('forks through the Session Controller and reports the child', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-parent')] })

  bridge.message({ type: 'synapse:fork-session', requestId: 'r1', sessionId: 'session-parent', atSeq: 12 })
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.deepEqual(bridge.calls.forked, [{ sessionId: 'session-parent', atSeq: 12, increaseTitle: true }])
  assert.deepEqual(bridge.postedOf('synapse:forked-session')[0].session, { id: 'session-fork', title: 'DSH 分支' })
})

test('archives through the Workspace action and acknowledges the map', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('session-archive')] })

  bridge.message({ type: 'synapse:archive-session', requestId: 'r-archive', sessionId: 'session-archive' })
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))

  // One archive set: the map asks DSH, DSH archives, the map is told so it can
  // hide the card instead of diverging.
  assert.deepEqual(bridge.calls.archived, ['session-archive'])
  assert.equal(bridge.postedOf('synapse:archived-session').at(-1).requestId, 'r-archive')
  assert.deepEqual(bridge.postedOf('synapse:workspaces').at(-1).archivedSessionIds, ['session-archive'])
})

test('releases every subscription and removes the shell when disposed', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-live', { retainedBy: { mainView: 1 } })],
    retained: ['session-live'],
    partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: '正在分析' }] },
  })
  bridge.message({ type: 'synapse:map-ready' })
  const before = bridge.postedOf('synapse:live-reply').length
  // The two service lists plus one Chat and one Session subscription.
  assert.equal(bridge.calls.subscriptions, 4)

  bridge.dispose()
  bridge.chatChanged()
  bridge.listChanged()
  bridge.sessionChanged()

  assert.equal(bridge.postedOf('synapse:live-reply').length, before)
  assert.equal(bridge.shell().removed, true)
})

test('declares the client package of every service the bridge injects', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  // `dsh.client.inject` edges order factory arrival, so every service the
  // browser half waits on needs its own provider package listed.
  const providers = {
    sessions: '@deepseek-ai/dsh-api-session-controller',
    workspaces: '@deepseek-ai/dsh-api-workspace-controller',
    uiWorkspace: '@deepseek-ai/dsh-client-ui-workspace',
    uiConversation: '@deepseek-ai/dsh-client-ui-conversation',
    layout: '@deepseek-ai/dsh-client-ui-layout',
  }
  const bridge = await loadBridge()

  assert.equal(manifest.dsh.client.platform, 'web')
  for (const service of bridge.inject) {
    assert.ok(providers[service] !== undefined, `${service} has no known provider package`)
    assert.ok(manifest.dsh.client.inject.includes(providers[service]), `${service} needs ${providers[service]} in dsh.client.inject`)
  }
})

test('clears a pill a previous instance left on the page', async () => {
  const bridge = await loadBridge({ stalePill: true })

  // A hot reload or a second apply must not stack a second switch: the old one
  // is detached before the fresh shell mounts.
  assert.equal(bridge.stalePill().removed, true)
  assert.equal(bridge.shell().className, 'dsh-synapse-host')
  assert.ok(bridge.switchElement() !== null, 'the fresh pill is still mounted')
})

const response = (status = 200, text = async () => '{}') => ({ status, ok: status >= 200 && status < 300, text })
function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const manySessions = () => Array.from({ length: 650 }, (_, index) => sessionRow(`session-${index}`, {
  displayTitle: `${index}：中文会话标题😀`.repeat(20), cwd: `C:\\项目\\${'目录'.repeat(60)}`,
}))

test('syncs 650 Chinese sessions in UTF-8 bounded batches and ignores streaming-only changes', async () => {
  const bridge = await loadBridge({ sessions: manySessions() })
  bridge.message({ type: 'synapse:map-ready' })
  await bridge.advance(300)
  assert.ok(bridge.calls.fetches.length > 1)
  assert.ok(bridge.calls.fetches.every(call => call.bytes <= 24 * 1024))
  assert.equal(new Set(bridge.calls.fetches.flatMap(call => call.body.sessions.map(row => row.id))).size, 650)
  assert.equal(bridge.calls.consumed, bridge.calls.fetches.length)
  const before = bridge.calls.fetches.length
  for (let i = 0; i < 20; i++) {
    bridge.setRunning('session-0', i % 2 === 0)
    bridge.listChanged()
    bridge.workspaceChanged()
    await bridge.advance(50)
  }
  assert.equal(bridge.calls.fetches.length, before)
  bridge.setSession(sessionRow('session-0', { displayTitle: '改名', cwd: 'C:\\项目' }))
  bridge.listChanged()
  await bridge.advance(300)
  assert.deepEqual(bridge.calls.fetches.at(-1).body.sessions.map(row => row.id), ['session-0'])
})

test('bounds removal-only batches as well as session batches', async () => {
  const rows = Array.from({ length: 650 }, (_, i) => sessionRow(`${i}-${'会话'.repeat(40)}`, { cwd: 'C:\\work' }))
  const bridge = await loadBridge({ sessions: rows })
  bridge.message({ type: 'synapse:map-ready' })
  await bridge.advance(300)
  const before = bridge.calls.fetches.length
  for (const row of rows) bridge.deleteSession(row.id)
  bridge.listChanged()
  await bridge.advance(300)
  const removals = bridge.calls.fetches.slice(before)
  assert.ok(removals.length > 1)
  assert.ok(removals.every(call => call.bytes <= 24 * 1024 && call.body.sessions.length === 0))
  assert.equal(removals.flatMap(call => call.body.removedSessionIds).length, 650)
})

test('coalesces changes across event-loop turns without starving sync', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('a', { cwd: '/work' })] })
  for (let i = 0; i < 6; i++) {
    bridge.setSession(sessionRow('a', { cwd: '/work', displayTitle: `标题${i}` }))
    bridge.listChanged()
    await bridge.advance(50)
  }
  assert.equal(bridge.calls.fetches.length, 1)
  assert.equal(bridge.calls.fetches[0].body.sessions[0].title, '标题5')
})

test('serializes uploads through response-body completion and catches changes in flight', async () => {
  const body = deferred()
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => response(200, () => body.promise),
  })
  bridge.listChanged()
  await bridge.advance(300)
  bridge.setSession(sessionRow('a', { cwd: '/work', displayTitle: '新标题' }))
  for (let i = 0; i < 10; i++) { bridge.listChanged(); await bridge.advance(100) }
  assert.equal(bridge.calls.fetches.length, 1)
  body.resolve('{}')
  await bridge.settle()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 2)
  assert.equal(bridge.calls.fetches[1].body.sessions[0].title, '新标题')
})

test('retries transient errors with backoff that store emissions cannot reset', async () => {
  let consumed = 0
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => response(500, async () => { consumed++; return '{"error":"temporary"}' }),
  })
  bridge.listChanged()
  await bridge.advance(300)
  for (let i = 0; i < 9; i++) { bridge.listChanged(); await bridge.advance(100) }
  assert.equal(bridge.calls.fetches.length, 1)
  await bridge.advance(100)
  assert.equal(bridge.calls.fetches.length, 2)
  await bridge.advance(1_999)
  assert.equal(bridge.calls.fetches.length, 2)
  await bridge.advance(1)
  assert.equal(bridge.calls.fetches.length, 3)
  assert.equal(consumed, 3)
  bridge.dispose()
})

test('halts stable 400 errors, consumes their body, and resumes on metadata change or reopen', async () => {
  let consumed = 0
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => response(400, async () => { consumed++; return '{"error":"bad"}' }),
  })
  bridge.listChanged()
  await bridge.advance(300)
  for (let i = 0; i < 20; i++) { bridge.listChanged(); await bridge.advance(300) }
  assert.equal(bridge.calls.fetches.length, 1)
  bridge.setSession(sessionRow('a', { cwd: '/work', displayTitle: '新标题' }))
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 2)
  bridge.message({ type: 'synapse:map-ready' })
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 3)
  assert.equal(consumed, 3)
})

test('retries unacknowledged deletions until a successful response', async () => {
  let count = 0
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => response(++count === 2 ? 503 : 200),
  })
  bridge.listChanged()
  await bridge.advance(300)
  bridge.deleteSession('a')
  bridge.listChanged()
  await bridge.advance(300)
  await bridge.advance(1_000)
  assert.deepEqual(bridge.calls.fetches[1].body.removedSessionIds, ['a'])
  assert.deepEqual(bridge.calls.fetches[2].body.removedSessionIds, ['a'])
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 3)
})

test('reconciles a deleted session even when its first upload was never acknowledged', async () => {
  const upload = deferred()
  let count = 0
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async () => ++count === 1 ? upload.promise : response(),
  })
  bridge.listChanged()
  await bridge.advance(300)
  bridge.deleteSession('a')
  bridge.listChanged()
  upload.reject(new Error('lost response after commit'))
  await bridge.settle()
  await bridge.advance(1_000)
  assert.deepEqual(bridge.calls.fetches.at(-1).body, { sessions: [], removedSessionIds: ['a'] })
})

test('repairs reverted metadata after a possibly committed failed upload', async () => {
  const upload = deferred()
  let count = 0
  const original = sessionRow('a', { cwd: '/work', displayTitle: '原名' })
  const bridge = await loadBridge({ sessions: [original], fetch: async () => ++count === 2 ? upload.promise : response() })
  bridge.listChanged()
  await bridge.advance(300)
  bridge.setSession(sessionRow('a', { cwd: '/work', displayTitle: '临时改名' }))
  bridge.listChanged()
  await bridge.advance(300)
  bridge.setSession(original)
  bridge.listChanged()
  upload.reject(new Error('response lost'))
  await bridge.settle()
  await bridge.advance(1_000)
  assert.equal(bridge.calls.fetches[2].body.sessions[0].title, '原名')
})

test('acknowledges each batch independently when a later batch fails', async () => {
  let count = 0
  const bridge = await loadBridge({
    sessions: manySessions(),
    fetch: async () => response(++count === 2 ? 500 : 200),
  })
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 2)
  const acknowledged = new Set(bridge.calls.fetches[0].body.sessions.map(row => row.id))
  await bridge.advance(1_000)
  const retried = bridge.calls.fetches.slice(2).flatMap(call => call.body.sessions.map(row => row.id))
  assert.equal(retried.length, 650 - acknowledged.size)
  assert.ok(retried.every(id => !acknowledged.has(id)))
})

test('rejects a single oversized metadata row without sending an oversized request', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('a', { cwd: '/work', displayTitle: '中'.repeat(9_000) })] })
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 0)
  assert.equal(bridge.postedOf('synapse:bridge-error').at(-1).message, '单条会话信息过大')
  bridge.setSession(sessionRow('a', { cwd: '/work' }))
  bridge.listChanged()
  await bridge.advance(300)
  assert.equal(bridge.calls.fetches.length, 1)
})

test('times out stalled response bodies and aborts outstanding requests on disposal', async () => {
  const signals = []
  const bridge = await loadBridge({
    sessions: [sessionRow('a', { cwd: '/work' })],
    fetch: async (_url, init) => {
      signals.push(init.signal)
      return response(200, () => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }))
    },
  })
  bridge.listChanged()
  await bridge.advance(300)
  await bridge.advance(15_000)
  assert.equal(signals[0].aborted, true)
  await bridge.advance(1_000)
  assert.equal(signals.length, 2)
  bridge.dispose()
  await bridge.settle()
  assert.equal(signals[1].aborted, true)
  bridge.listChanged()
  await bridge.advance(60_000)
  assert.equal(signals.length, 2)
})

test('keeps owned running references stable and releases live subscriptions while hidden', async () => {
  const bridge = await loadBridge({ sessions: [sessionRow('a', { running: true })] })
  bridge.listChanged()
  assert.deepEqual(bridge.calls.retain, [])
  bridge.message({ type: 'synapse:map-ready' })
  for (let i = 0; i < 20; i++) bridge.listChanged()
  assert.equal(bridge.calls.retain.length, 1)
  assert.deepEqual(bridge.calls.released, [])
  assert.equal(bridge.activeSubscriptions(), 4)
  bridge.message({ type: 'synapse:close' })
  assert.deepEqual(bridge.calls.released, ['a'])
  assert.equal(bridge.activeSubscriptions(), 2)
  const scans = bridge.calls.scans
  for (let i = 0; i < 20; i++) { bridge.listChanged(); bridge.mutations() }
  assert.equal(bridge.calls.retain.length, 1)
  assert.equal(bridge.calls.scans, scans)
  bridge.message({ type: 'synapse:map-ready' })
  assert.equal(bridge.calls.retain.length, 2)
  assert.equal(bridge.activeSubscriptions(), 4)
  bridge.dispose()
})

test('fork failure includes requestId so the map settles the pending RPC immediately', async () => {
  const bridge = await loadBridge({
    sessions: [sessionRow('session-parent')],
    forkError: new Error('turn still running'),
  })
  bridge.message({ type: 'synapse:fork-session', requestId: 'req-fork-fail', sessionId: 'session-parent', atSeq: 12 })
  await bridge.settle()
  const err = bridge.postedOf('synapse:bridge-error').at(-1)
  assert.equal(err.requestId, 'req-fork-fail')
  assert.match(err.message, /分支创建失败/)
  bridge.dispose()
})

test('open-session failure does not schedule scroll retry attempts', async () => {
  let loadCalls = 0
  const bridge = await loadBridge({
    sessions: [sessionRow('session-missing')],
    retained: ['session-missing'],
    openSessionError: new Error('gone'),
    loadThrough: async () => { loadCalls += 1 },
  })
  bridge.message({ type: 'synapse:open-session', sessionId: 'session-missing', seq: 5 })
  await bridge.advance(4_000)
  assert.equal(loadCalls, 0)
  assert.equal(bridge.postedOf('synapse:bridge-error').at(-1).message, '关联的 DSH 会话已不可用')
  bridge.dispose()
})
