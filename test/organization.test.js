import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import vm from 'node:vm'
import test from 'node:test'
import { WorkspaceStore, apply } from '../index.js'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const cache = await readFile(new URL('../browser-cache.js', import.meta.url), 'utf8')
const snippet = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))
const plain = value => JSON.parse(JSON.stringify(value))
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-organization-'))
  const dataFile = join(directory, 'state.json')
  const store = new WorkspaceStore(dataFile)
  await store.ready
  t.after(async () => { clearTimeout(store.flushTimer); await rm(directory, { recursive: true, force: true }) })
  return { store, dataFile }
}
const question = (seq, text = '问题') => ({ type: 'user/message', seq, time: seq + 1, data: { content: [{ type: 'text', text }] } })
const session = (id, parent, cut = 0, events = []) => ({ id, inheritedEventCount: cut, header: { cwd: '/project', parentSession: parent }, snapshotEvents: () => events })

test('persists per-workspace groups, tags and world positions; rejected batches are atomic; deletion keeps cards', async t => {
  const { store, dataFile } = await fixture(t)
  const key = 'dsh:workspace-a'
  let organization = await store.updateOrganization(key, { group: { title: '蛋白质', position: { x: 8000, y: -3000 } } })
  const groupId = organization.groups[0].id
  organization = await store.updateOrganization(key, { cards: [{ id: 'thread-a:turn:0', groupId, tags: ['重点', '重点'], position: { x: 8100.4, y: -2999.6 } }], session: { id: 's-a', groupId, tags: ['待复习'] } })
  assert.deepEqual(organization.cards['thread-a:turn:0'].tags, ['重点'])
  assert.deepEqual(organization.cards['thread-a:turn:0'].position, { x: 8100, y: -3000 })
  assert.deepEqual(await new WorkspaceStore(dataFile).getOrganization(key), organization)
  assert.deepEqual((await store.getOrganization('dsh:workspace-b')).groups, [])
  const before = await readFile(dataFile, 'utf8')
  for (const input of [
    { cards: [{ id: 'thread-a:turn:0', tags: ['改动'] }, { id: 'thread-b:turn:0', groupId: 'missing' }] },
    { cards: [{ id: '__proto__', tags: ['bad'] }] },
    { cards: [{ id: 't:turn:0', tags: ['a'.repeat(25)] }] },
    { cards: [{ id: 't:turn:0', position: { x: '1', y: 2 } }] },
    { session: { id: '__proto__', tags: ['bad'] } },
  ]) await assert.rejects(store.updateOrganization(key, input))
  assert.equal(await readFile(dataFile, 'utf8'), before)
  assert.deepEqual(await store.getOrganization(key), organization)
  organization = await store.updateOrganization(key, { removeGroup: groupId })
  assert.equal(organization.cards['thread-a:turn:0'].groupId, null)
  assert.deepEqual(organization.cards['thread-a:turn:0'].tags, ['重点'])
  assert.equal(organization.sessions['s-a'].groupId, null)
  assert.equal(organization.groups.length, 0)
})

test('native forks snapshot the source turn group at the durable cut and preserve explicit ungrouping', async t => {
  const { store } = await fixture(t)
  await store.projectSession(session('parent', undefined, 0, [question(0), question(2)]))
  const [parent] = await store.threadsForSessions(['parent'])
  const key = 'dsh:workspace-a'
  let org = await store.updateOrganization(key, { group: { title: '早期分区' } })
  const early = org.groups[0].id
  org = await store.updateOrganization(key, { group: { title: '后期分区' } })
  const late = org.groups[1].id
  await store.updateOrganization(key, { cards: [{ id: `${parent.id}:turn:0`, groupId: early }, { id: `${parent.id}:turn:2`, groupId: late }] })
  await store.projectSession(session('child', 'parent', 2, [question(0), question(2), question(3)]), 2)
  assert.equal((await store.getOrganization(key)).sessions.child.groupId, early)
  await store.updateOrganization(key, { cards: [{ id: `${parent.id}:turn:0`, groupId: late }] })
  await store.projectSession(session('child', 'parent', 2, [question(3)]), 2)
  assert.equal((await store.getOrganization(key)).sessions.child.groupId, early)
  await store.updateOrganization(key, { session: { id: 'child', groupId: null } })
  await store.projectSession(session('child', 'parent', 2, [question(3)]), 2)
  assert.equal((await store.getOrganization(key)).sessions.child.groupId, null)
})

function graphHarness(organization) {
  const context = vm.createContext({
    CARD_WIDTH: 310, CARD_HEIGHT: 276, CARD_GAP_Y: 42,
    messagesFor: thread => thread.messages,
    state: { workspace: { organization }, liveReplies: new Map(), branchAnchors: new Map(), cardPositions: new Map(), collapsedCardIds: new Set() },
  })
  vm.runInContext(cache + '\n' + snippet('function overlapsCard(', 'function canvasConnectors('), context)
  return context
}
const thread = (id, parentId = null, messages = [{ kind: 'user', sourceSeq: 0, text: '问题' }]) => ({ id, dshSessionId: id, parentId, sourceSeedLength: 2, messages })
test('one frame encloses a group, continuations and forks inherit it, tags follow session defaults and saved positions beat local cache', () => {
  const org = { groups: [{ id: 'g', title: '主题', position: { x: 8000, y: 200 } }], sessions: { a: { tags: ['重点'] } }, cards: { 'a:turn:0': { groupId: 'g', position: { x: 8000, y: 200 } } } }
  const h = graphHarness(org)
  h.state.cardPositions.set('a:turn:0', { x: 100, y: 100 })
  const threads = [thread('a', null, [{ kind: 'user', sourceSeq: 0, text: '一' }, { kind: 'user', sourceSeq: 2, text: '二' }]), thread('b', 'a')]
  const cards = h.conversationCards(threads)
  assert.ok(cards.every(card => card.groupId === 'g'))
  assert.deepEqual(plain(cards[0].position), { x: 8000, y: 200 })
  assert.deepEqual(plain(cards[1].tags), ['重点'])
  assert.deepEqual(plain(cards[2].tags), [])
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) assert.ok(!h.overlapsCard(cards[i].position, cards[j].position))
  vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups('), h)
  const bounds = h.canvasGroupBounds(cards)
  assert.equal(bounds.length, 1)
  assert.equal(bounds[0].count, 3)
  org.cards['a:turn:2'] = { groupId: null }
  org.sessions.b = { groupId: null, tags: ['待复习'] }
  const next = h.conversationCards(threads)
  assert.equal(next[1].groupId, null)
  assert.equal(next[2].groupId, null)
})

test('organization API validates metadata and preserves Host checks', async t => {
  const { dataFile } = await fixture(t)
  let handler
  apply({ logger: { warn() {}, error() {} }, sessions: { list: () => [] }, effect: effect => effect(),
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } } }, { dataFile, autoProjection: false })
  async function request(body, { method = 'PATCH', host = 'localhost', key = 'dsh%3Aworkspace-a' } = {}) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { headers: { host }, method, url: `/synapse/api/organization/${key}` })
    let status, result
    await handler(req, { writeHead(code) { status = code }, end(value) { result = JSON.parse(value) } })
    return { status, body: result }
  }
  assert.equal((await request({ group: { title: '主题' } })).status, 200)
  assert.equal((await request(undefined, { method: 'GET' })).body.organization.groups.length, 1)
  assert.equal((await request({ cards: [{ id: 'bad' }] })).status, 400)
  assert.equal((await request({}, { host: 'untrusted.example' })).status, 403)
  assert.equal((await request({}, { key: '__proto__' })).status, 400)
})

test('saving metadata is ordered, retains retries on failure and cannot overwrite a newly selected workspace', async () => {
  let release
  let fail = true
  const h = vm.createContext({ structuredClone, canvasGraphCache: null, state: { workspace: { id: 'dsh:a' }, organizationPending: 0 }, render() {}, invalidateCanvasGraph() {},
    api: async () => { await new Promise(resolve => { release = resolve }); if (fail) throw new Error('disk full'); return { organization: { groups: [], cards: {}, sessions: {} } } } })
  vm.runInContext(snippet('let organizationWriteQueue =', 'function newSessionOrganizationFields('), h)
  const write = h.saveOrganization({ cards: [{ id: 't:turn:0', tags: ['重点'] }] })
  await Promise.resolve()
  release()
  await assert.rejects(write, /未保存/)
  assert.equal(h.state.organizationRetry.workspaceId, 'dsh:a')
  assert.equal(h.state.organizationPending, 0)
  fail = false
  const retry = h.saveOrganization(h.state.organizationRetry.input)
  await Promise.resolve(); await Promise.resolve()
  h.state.workspace = { id: 'dsh:b' }
  release()
  await retry
  assert.equal(h.state.workspace.organization, undefined)
  assert.equal(h.state.organizationPending, 0)
})

test('new session tags are validated before creation and a failed send retries the same session', async () => {
  const calls = []
  let fail = true
  const h = vm.createContext({
    state: { workspace: { id: 'dsh:a' }, draft: { kind: 'new', text: '开始学习', tags: '重点，待复习,重点', groupId: 'g' }, selectedDshWorkspaceId: 'a', error: '' },
    render() {}, window: { setTimeout() {} }, setError: error => calls.push(['error', error.message]),
    saveOrganization: async input => calls.push(['save', plain(input)]),
    dshRpc: async (method, input) => { calls.push([method, plain(input)]); if (method === 'synapse:create-session') return { id: 'new-session' }; if (fail) throw new Error('发送失败') },
  })
  vm.runInContext(snippet('function parseCanvasTags(', 'let organizationWriteQueue =') + snippet('async function submitDraft()', 'function threadsById()'), h)
  await h.submitDraft()
  assert.equal(h.state.draft.session.id, 'new-session')
  fail = false
  await h.submitDraft()
  assert.equal(h.state.draft, null)
  assert.equal(calls.filter(call => call[0] === 'synapse:create-session').length, 1)
  assert.deepEqual(calls.find(call => call[0] === 'save')[1], { session: { id: 'new-session', tags: ['重点', '待复习'], groupId: 'g' } })
  assert.ok(calls.findIndex(call => call[0] === 'save') < calls.findIndex(call => call[0] === 'synapse:send-message'))
  h.state.draft = { kind: 'new', text: '下一次', tags: 'a'.repeat(25) }
  await h.submitDraft()
  assert.equal(calls.filter(call => call[0] === 'synapse:create-session').length, 1)
})

test('retrying group creation is idempotent and automatic layout clears only positions', async t => {
  const { store } = await fixture(t)
  const key = 'dsh:a'
  const input = { group: { id: '12345678-1234-1234-1234-123456789abc', title: '复习', position: { x: 500, y: 200 } } }
  const groupId = input.group.id
  await store.updateOrganization(key, input)
  await store.updateOrganization(key, input)
  await store.updateOrganization(key, { cards: [{ id: 't:turn:0', groupId, tags: ['重点'], position: { x: 600, y: 300 } }] })
  const org = await store.updateOrganization(key, { resetPositions: true })
  assert.equal(org.groups.length, 1)
  assert.deepEqual(org.cards['t:turn:0'], { groupId, tags: ['重点'] })
})


test('regrouping a selected turn preserves the membership of existing unselected turns', async () => {
  let request
  const workspace = { id: 'dsh:a', organization: { groups: [], cards: {}, sessions: {} } }
  const h = vm.createContext({ structuredClone,
    state: { workspace, organizationPending: 0, error: '' }, render() {}, invalidateCanvasGraph() {},
    canvasGraphCache: { workspace, allById: new Map([['a:turn:0', { id: 'a:turn:0', groupId: null, position: { x: 86, y: 82 } }], ['a:turn:2', { id: 'a:turn:2', groupId: null, position: { x: 451, y: 82 } }]]) },
    api: async (path, options) => { request = JSON.parse(options.body); return { organization: workspace.organization } },
  })
  vm.runInContext(snippet('let organizationWriteQueue =', 'function newSessionOrganizationFields('), h)
  await h.saveOrganization({ cards: [{ id: 'a:turn:0', groupId: 'g' }] })
  assert.deepEqual(request.cards, [{ id: 'a:turn:0', groupId: 'g' }, { id: 'a:turn:2', groupId: null, position: { x: 451, y: 82 } }])
})

test('assigning selected turns to a group preserves positions, branch lanes, camera and zoom', async () => {
  const organization = { groups: [], cards: {}, sessions: {} }
  const h = graphHarness(organization)
  h.state.workspace.id = 'dsh:a'
  h.state.zoom = .42
  h.state.canvasCamera = { x: -200, y: 70 }
  const threads = [thread('a', null, [{ kind: 'user', sourceSeq: 0 }, { kind: 'user', sourceSeq: 2 }]), thread('b', 'a')]
  const before = h.conversationCards(threads)
  h.canvasGraphCache = { allById: new Map(before.map(card => [card.id, card])) }
  organization.groups.push({ id: 'g', title: '主题', position: { x: 9000, y: 100 } })
  h.saveOrganization = async input => {
    for (const card of input.cards) organization.cards[card.id] = { ...card }
  }
  h.render = () => { throw new Error('group assignment must not reframe the map') }
  h.fitCanvasCards = h.render
  vm.runInContext(snippet('async function assignCanvasGroup(', 'function openOrganizationDialog('), h)
  await h.assignCanvasGroup(['a:turn:2', 'b:turn:0'], 'g')
  const after = h.conversationCards(threads)
  assert.deepEqual(plain(after.map(card => card.position)), plain(before.map(card => card.position)))
  assert.ok(after[2].position.y > after[1].position.y)
  assert.deepEqual(plain(h.state.canvasCamera), { x: -200, y: 70 })
  assert.equal(h.state.zoom, .42)
})

test('a continuation follows its moved parent, avoids saved obstacles, and keeps its position when its source seq arrives', () => {
  const organization = { groups: [{ id: 'g', title: '主题', position: { x: 86, y: 82 } }], cards: {
    'a:turn:0': { groupId: 'g', position: { x: 1800, y: -200 } },
    'obstacle:turn:0': { position: { x: 2165, y: -200 } },
  }, sessions: {} }
  const h = graphHarness(organization)
  const threads = [thread('a'), thread('obstacle')]
  const before = h.conversationCards(threads)
  for (const card of before) h.state.cardPositions.set(card.id, { ...card.position })
  const expected = h.firstAvailableCardPosition({ x: 2165, y: -200 }, before.map(card => card.position))
  threads[0].messages.push({ kind: 'user', text: '继续', pending: true })
  const pending = h.conversationCards(threads).find(card => card.turnIndex === 1)
  assert.deepEqual(plain(pending.position), plain(expected))
  assert.equal(pending.groupId, 'g')
  h.state.cardPositions.set(pending.positionKey, { ...pending.position })
  threads[0].messages[1] = { kind: 'user', sourceSeq: 100, text: '继续' }
  const committed = h.conversationCards(threads)
  assert.deepEqual(plain(committed.find(card => card.sourceSeq === 100).position), plain(pending.position))
  for (const old of before) assert.deepEqual(plain(committed.find(card => card.id === old.id).position), plain(old.position))
})

test('automatic layout clears coordinates re-cached by the save completion render', async () => {
  let renders = 0
  const h = vm.createContext({
    LEGACY_CARD_POSITIONS_KEY: 'legacy', localStorage: { removeItem() {} },
    state: { workspace: { id: 'dsh:a', organization: { cards: { 'a:turn:0': { position: { x: 9000, y: 100 } } } } }, cardPositions: new Map([['a:turn:0', { x: 9000, y: 100 }]]) },
    invalidateCanvasGraph() {}, persistCardPositions() {}, resetCanvasCamera() {}, render() { renders++ }, setError(error) { throw error },
    saveOrganization: async () => { delete h.state.workspace.organization.cards['a:turn:0'].position; h.state.cardPositions.set('a:turn:0', { x: 9000, y: 100 }) },
  })
  vm.runInContext(snippet('function resetCardPositions()', 'function resetCanvasCamera()'), h)
  h.resetCardPositions()
  await Promise.resolve()
  assert.equal(h.state.cardPositions.size, 0)
  assert.equal(renders, 1)
})

function branchDraftHarness() {
  const cards = [
    { id: 'parent:turn:0', dshThreadId: 'parent', groupId: 'g1' },
    { id: 'parent:turn:2', dshThreadId: 'parent', groupId: 'g2' },
  ]
  const parent = { id: 'parent', dshSessionId: 'session-parent' }
  const writes = []
  let change
  const h = vm.createContext({
    state: { workspace: { id: 'dsh:a', threads: [parent], organization: { groups: [{ id: 'g1', title: '来源分区' }, { id: 'g2', title: '其他分区' }] } },
      draft: null, pendingReplies: new Map(), error: '' },
    activeSelectMenu: null, escapeHtml: value => String(value ?? ''),
    render() {}, window: { setTimeout() {} }, app: { addEventListener: (type, listener) => { change = listener } },
    conversationCards: () => cards, draftPlacement: () => ({ parent: cards[0], position: { x: 451, y: 82 } }),
    draftActions: () => '', draftQuickPhrases: () => '', invalidateCanvasGraph() {}, rememberBranchAnchor() {},
    setError(error) { throw error }, loadThreadHistory: async () => {}, refreshProjection: async () => {},
    saveOrganization: async input => writes.push(plain(input)),
    dshRpc: async () => ({ id: 'session-child', title: '新分支' }),
    api: async () => ({ thread: { id: 'child', dshSessionId: 'session-child' } }),
  })
  vm.runInContext([
    snippet('function openBranch(', 'async function sendMessage('),
    snippet('async function submitDraft()', 'function threadsById()'),
    snippet('function styledSelect(', 'function selectOptions('),
    snippet('function draftCard(', 'function selectionFollowupButton('),
    snippet('function newSessionOrganizationFields(', 'function canvasGroupBounds('),
    snippet("app.addEventListener('change', event => {", "app.addEventListener('input', event =>"),
  ].join('\n'), h)
  return { h, parent, cards, writes, change: value => change({ target: { value, matches: selector => selector === '[data-draft-group]' } }) }
}

test('new branch selector defaults to the source card group, supports no group, and preserves manual selection across renders', () => {
  const { h, parent, cards, change } = branchDraftHarness()
  h.openBranch(parent, 1, 'parent:turn:0')
  assert.equal(h.state.draft.groupId, 'g1')
  assert.match(h.draftCard(cards), /aria-label="新分支分区：来源分区"/)
  change('g2')
  assert.match(h.draftCard(cards), /aria-label="新分支分区：其他分区"/)
  change('')
  assert.match(h.draftCard(cards), /aria-label="新分支分区：未分区"/)
  h.openBranch(parent)
  assert.equal(h.state.draft.groupId, 'g2')
  cards[0].groupId = null
  h.openBranch(parent, 1, 'parent:turn:0')
  assert.equal(h.state.draft.groupId, '')
  h.state.draft.sending = true
  assert.match(h.draftGroupField(h.state.draft), /disabled/)
})

test('fork submission saves the inherited, overridden or explicitly empty group selection', async () => {
  for (const selected of [undefined, 'g2', '']) {
    const { h, parent, writes, change } = branchDraftHarness()
    h.openBranch(parent, 1, 'parent:turn:0')
    if (selected !== undefined) change(selected)
    h.state.draft.text = '新问题'
    await h.submitDraft()
    assert.equal(h.state.draft, null)
    assert.deepEqual(writes, [{ session: { id: 'session-child', groupId: selected === undefined ? 'g1' : selected || null, tags: [] } }])
  }
})
