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
  await store.updateOrganization(key, { session: { id: 'child', groupId, position: { x: 1000, y: 1000 } } })
  const org = await store.updateOrganization(key, { resetPositions: true })
  assert.equal(org.sessions.child.position, undefined)
  assert.equal(org.sessions.child.groupId, groupId)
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
  let scheduled = 0
  h.scheduleNewCardLayout = (cards, force) => { assert.equal(force, true); scheduled++; assert.equal(cards.length, before.length) }
  h.render = () => { throw new Error('group assignment must not reframe the map') }
  h.fitCanvasCards = h.render
  vm.runInContext(snippet('async function assignCanvasGroup(', 'function openOrganizationDialog('), h)
  await h.assignCanvasGroup(['a:turn:2', 'b:turn:0'], 'g')
  assert.equal(scheduled, 1)
  const after = h.conversationCards(threads)
  assert.deepEqual(plain(after.map(card => card.position)), plain(before.map(card => card.position)))
  assert.ok(after[2].position.y > after[1].position.y)
  assert.deepEqual(plain(h.state.canvasCamera), { x: -200, y: 70 })
  assert.equal(h.state.zoom, .42)
})

test('leaving a partition saves membership without an intermediate move and schedules one final layout', async () => {
  for (const ids of [['middle'], ['top', 'middle', 'bottom']]) {
    const organization = { groups: [{ id: 'g', position: { x: 0, y: 0 } }, { id: 'other', position: { x: 1700, y: 0 } }], cards: {}, sessions: {} }
    const h = graphHarness(organization)
    const cards = [
      { id: 'parent', groupId: 'g', position: { x: 86, y: 82 } },
      ...['top', 'middle', 'bottom'].map((id, row) => ({ id, parentId: 'parent', groupId: 'g', tags: ['重点'], position: { x: 496, y: 82 + row * 380 } })),
      { id: 'obstacle', groupId: null, position: { x: 906, y: 462 } },
      { id: 'other-top', groupId: 'other', position: { x: 1700, y: 82 } },
      { id: 'other-bottom', groupId: 'other', position: { x: 1700, y: 842 } },
    ]
    const before = JSON.stringify(cards)
    let writes
    let scheduled = 0
    h.scheduleNewCardLayout = (cards, force) => { assert.equal(force, true); scheduled++ }
    Object.assign(h, { canvasGraphCache: { allById: new Map(cards.map(card => [card.id, card])) }, saveOrganization: async input => { writes = plain(input.cards) } })
    vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups(') + snippet('async function assignCanvasGroup(', 'function openOrganizationDialog('), h)
    await h.assignCanvasGroup(ids, null)
    assert.equal(scheduled, 1)
    assert.deepEqual(writes.map(card => card.id), ids)
    const offsets = new Set()
    for (const update of writes) {
      const old = cards.find(card => card.id === update.id)
      offsets.add(update.position.x - old.position.x)
      assert.equal(update.groupId, null)
      assert.equal(update.position.y, old.position.y)
      assert.equal(update.position.x, old.position.x)
    }
    assert.equal(offsets.size, 1)
    assert.equal(JSON.stringify(cards), before)
    h.saveOrganization = async () => { throw new Error('disk full') }
    await assert.rejects(h.assignCanvasGroup(ids, null), /disk full/)
    assert.equal(scheduled, 1)
    assert.equal(JSON.stringify(cards), before)
  }
})

test('a continuation follows its moved parent, avoids saved obstacles, and keeps its position when its source seq arrives', () => {
  const organization = { groups: [{ id: 'g', title: '主题', position: { x: 86, y: 82 } }], cards: {
    'a:turn:0': { groupId: 'g', position: { x: 1800, y: -200 } },
    'obstacle:turn:0': { position: { x: 2210, y: -200 } },
  }, sessions: {} }
  const h = graphHarness(organization)
  const threads = [thread('a'), thread('obstacle')]
  const before = h.conversationCards(threads)
  for (const card of before) h.state.cardPositions.set(card.id, { ...card.position })
  const expected = h.firstAvailableCardPosition({ x: 2210, y: -200 }, before.map(card => card.position))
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

test('automatic layout aligns the conversation tree, saves positions only and limits selected edits', async () => {
  const org = { groups: [{ id: 'g', position: { x: 0, y: 0 } }, { id: 'h', position: { x: 0, y: 0 } }], sessions: { a: { groupId: 'g' }, b: { groupId: 'h' } }, cards: {} }
  const h = graphHarness(org)
  const threads = [thread('a', null, [{ kind: 'user', sourceSeq: 0 }, { kind: 'user', sourceSeq: 2 }]), thread('b')]
  const cards = h.conversationCards(threads)
  Object.assign(h.state.workspace, { id: 'test', threads })
  Object.assign(h.state, { selectedCardIds: new Set(), canvasCards: cards })
  let writes
  Object.assign(h, { canvasGraphCache: { allById: new Map(cards.map(card => [card.id, card])) },
    document: { querySelector: () => null }, rememberCardPosition() {}, persistCardPositions() {}, render() {}, fitCanvasCards() {},
    saveOrganization: async input => { writes = plain(input.cards) } })
  vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups(') + snippet('function resetCardPositions(', 'function resetCanvasCamera()'), h)
  await h.resetCardPositions()
  assert.equal(writes.length, 3)
  assert.ok(writes.every(card => Object.keys(card).sort().join() === 'id,position'))
  const placed = cards.map(card => ({ ...card, position: writes.find(update => update.id === card.id).position }))
  const [g, other] = h.canvasGroupBounds(placed)
  assert.ok(g.right <= other.left || other.right <= g.left || g.bottom <= other.top || other.bottom <= g.top)
  assert.equal(placed[1].position.x - placed[0].position.x, 410)
  assert.equal(placed[1].position.y, placed[0].position.y)
  h.state.selectedCardIds.add(cards[0].id)
  await h.resetCardPositions()
  assert.deepEqual(writes.map(card => card.id), [cards[0].id])
  h.state.zoom = .41
  h.state.canvasCamera = { x: -700, y: 240 }
  h.fitCanvasCards = () => { h.state.zoom = .2; h.state.canvasCamera = { x: 0, y: 0 } }
  await h.resetCardPositions({ automatic: true })
  assert.equal(writes.length, 3)
  assert.equal(h.state.zoom, .41)
  assert.deepEqual(plain(h.state.canvasCamera), { x: -700, y: 240 })
  await h.resetCardPositions()
  assert.equal(h.state.zoom, .2)
  h.state.draft = { kind: 'branch' }
  await assert.rejects(h.resetCardPositions(), /草稿/)
})

test('automatic layout retains the extra column of an ungrouped turn and its descendants without restoring membership', async () => {
  const organization = { groups: [{ id: 'g', position: { x: 0, y: 0 } }], sessions: { a: { groupId: 'g' }, b: { groupId: 'g' } }, cards: { 'a:turn:2': { groupId: null } } }
  const h = graphHarness(organization)
  const threads = [thread('a', null, [0, 2, 4].map(sourceSeq => ({ kind: 'user', sourceSeq }))), thread('b', 'a')]
  h.state.workspace.id = 'test'
  h.state.selectedCardIds = new Set()
  const setup = () => {
    const cards = h.conversationCards(threads)
    h.state.canvasCards = cards
    h.canvasGraphCache = { allById: new Map(cards.map(card => [card.id, card])) }
    return cards
  }
  setup()
  Object.assign(h, { rememberCardPosition() {}, persistCardPositions() {}, render() {}, fitCanvasCards() {},
    saveOrganization: async input => { for (const card of input.cards) organization.cards[card.id] = { ...organization.cards[card.id], ...plain(card) } } })
  vm.runInContext(snippet('function resetCardPositions(', 'function resetCanvasCamera()') + snippet('function canvasGroupBounds(', 'function syncCanvasGroups('), h)
  await h.resetCardPositions()
  let cards = setup()
  const parent = cards.find(card => card.id === 'a:turn:0')
  const removed = cards.find(card => card.id === 'a:turn:2')
  const descendant = cards.find(card => card.id === 'a:turn:4')
  assert.equal(removed.groupId, null)
  assert.equal(descendant.groupId, null)
  assert.equal(removed.position.x - parent.position.x, 820)
  assert.equal(descendant.position.x - removed.position.x, 410)
  assert.ok(removed.position.x > h.canvasGroupBounds(cards)[0].right)
  const first = plain(cards.map(card => card.position))
  await h.resetCardPositions()
  cards = setup()
  assert.deepEqual(plain(cards.map(card => card.position)), first)
  assert.equal(organization.cards['a:turn:2'].groupId, null)
})

test('layout keeps non-members outside a frame extended by later member turns, including selected-only layout', async () => {
  for (const selectedOnly of [false, true]) {
    const organization = { groups: [{ id: 'g', position: { x: 0, y: 0 } }], sessions: { a: { groupId: 'g' } }, cards: {
      'a:turn:2': { groupId: null }, 'a:turn:4': { groupId: 'g' }, 'a:turn:6': { groupId: null },
    } }
    const h = graphHarness(organization)
    const threads = [thread('a', null, [0, 2, 4, 6].map(sourceSeq => ({ kind: 'user', sourceSeq })))]
    h.state.workspace.id = 'test'
    h.state.selectedCardIds = new Set(selectedOnly ? ['a:turn:2', 'a:turn:6'] : [])
    const setup = () => {
      const cards = h.conversationCards(threads)
      h.state.canvasCards = cards
      h.canvasGraphCache = { allById: new Map(cards.map(card => [card.id, card])) }
      return cards
    }
    const before = setup()
    for (const card of before) h.state.cardPositions.set(card.id, { ...card.position })
    Object.assign(h, { rememberCardPosition() {}, persistCardPositions() {}, render() {}, fitCanvasCards() {},
      saveOrganization: async input => { for (const card of input.cards) organization.cards[card.id] = { ...organization.cards[card.id], ...plain(card) } } })
    vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups(') + snippet('function resetCardPositions(', 'function resetCanvasCamera()'), h)
    await h.resetCardPositions()
    let cards = setup()
    const frame = h.canvasGroupBounds(cards)[0]
    const outside = cards.filter(card => card.groupId === null)
    for (const card of outside) assert.ok(card.position.x >= frame.right || card.position.y >= frame.bottom || card.position.y + 276 <= frame.top, JSON.stringify({ selectedOnly, card, frame }))
    assert.ok(!h.overlapsCard(outside[0].position, outside[1].position))
    if (selectedOnly) for (const card of cards.filter(card => card.groupId === 'g')) assert.deepEqual(plain(card.position), plain(before.find(old => old.id === card.id).position))
    else {
      assert.ok(outside.every(card => card.position.y === cards[0].position.y))
      const first = plain(cards.map(card => card.position))
      await h.resetCardPositions()
      cards = setup()
      assert.deepEqual(plain(cards.map(card => card.position)), first)
    }
  }
})

test('tree grid matches a multi-partition conversation: continuation first, forks reserve their whole subtree', async () => {
  const h = graphHarness({ groups: [], cards: {}, sessions: {} })
  const specs = [
    ['root', null, 'main', 0, 0], ['hello', 'root', 'main', 1, 0],
    ['123', 'hello', 'main', 2, 0], ['ok', '123', 'main', 3, 0], ['last', 'ok', 'main', 4, 0],
    ['fork', 'ok', 'fork', 4, 1], ['21', 'ok', '21', 4, 2], ['hi', 'hello', 'hi', 2, 3],
    ['time', 'root', 'time', 1, 4], ['reply', 'time', 'time', 2, 4],
    ['one', 'time', 'one', 2, 5], ['branch-ok', 'time', 'branch-ok', 2, 6],
  ]
  // Put branches before continuations to verify that arrival order does not choose the main row.
  const cards = [...specs].reverse().map(([id, parentId, dshThreadId]) => ({ id, parentId, dshThreadId, groupId: id.length % 2 ? 'blue' : 'purple', position: { x: 9000, y: 9000 } }))
  Object.assign(h.state.workspace, { id: 'test' })
  Object.assign(h.state, { selectedCardIds: new Set(), canvasCards: cards })
  let writes
  Object.assign(h, { canvasGraphCache: { allById: new Map(cards.map(card => [card.id, card])) },
    rememberCardPosition() {}, persistCardPositions() {}, render() {}, fitCanvasCards() {},
    saveOrganization: async input => { writes = plain(input.cards) } })
  // Stable sibling order follows the source order; continuation is always promoted ahead of forks.
  cards.reverse()
  const fork = cards.splice(cards.findIndex(card => card.id === 'fork'), 1)[0]
  cards.unshift(fork)
  h.canvasGraphCache.allById = new Map(cards.map(card => [card.id, card]))
  vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups(') + snippet('function resetCardPositions(', 'function resetCanvasCamera()'), h)
  await h.resetCardPositions()
  for (const [id, , , column, row] of specs) {
    assert.deepEqual(writes.find(card => card.id === id).position, { x: 86 + column * 410, y: 82 + row * 380 }, id)
  }
  const first = JSON.stringify(writes)
  await h.resetCardPositions()
  assert.equal(JSON.stringify(writes), first)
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
    render() {}, focusDraftInput() {}, window: { setTimeout() {} }, app: { addEventListener: (type, listener) => { change = listener } },
    conversationCards: () => cards, draftPlacement: () => ({ parent: cards[0], position: { x: 451, y: 82 } }),
    draftActions: () => '', draftQuickPhrases: () => '', invalidateCanvasGraph() {}, rememberBranchAnchor() {},
    rememberCardPosition(id, position) { h.savedPosition = { id, position: plain(position) } }, persistCardPositions() {},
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

test('automatic layout keeps cross-partition ancestry left to right even when children arrive first', async () => {
  const org = { groups: [{ id: 'g', position: { x: 0, y: 0 } }], sessions: { b: { groupId: 'g' } }, cards: {} }
  const h = graphHarness(org)
  const threads = [thread('c', 'b'), thread('b', 'a'), thread('a')]
  const cards = h.conversationCards(threads)
  const lineage = cards.map(card => card.parentId)
  Object.assign(h.state.workspace, { id: 'test', threads })
  Object.assign(h.state, { selectedCardIds: new Set(), canvasCards: cards })
  let updates
  Object.assign(h, { canvasGraphCache: { allById: new Map(cards.map(card => [card.id, card])) },
    document: { querySelector: () => null }, rememberCardPosition() {}, persistCardPositions() {}, render() {}, fitCanvasCards() {},
    saveOrganization: async input => { updates = input.cards } })
  vm.runInContext(snippet('function canvasGroupBounds(', 'function syncCanvasGroups(') + snippet('function resetCardPositions(', 'function resetCanvasCamera()'), h)
  await h.resetCardPositions()
  const positions = new Map(updates.map(card => [card.id, card.position]))
  for (const card of cards) if (card.parentId) {
    assert.ok(positions.get(card.id).x > positions.get(card.parentId).x + 310)
  }
  assert.deepEqual(cards.map(card => card.parentId), lineage)
})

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

test('follow-up selector inherits its source group and submits an explicit different or empty group', async () => {
  for (const choice of ['g1', '']) {
    const { h, parent, cards, change } = branchDraftHarness()
    h.state.canvasCards = cards
    vm.runInContext(snippet('function openContinue(', 'function openBranch('), h)
    h.openContinue(parent, 'parent:turn:2')
    assert.equal(h.state.draft.groupId, 'g2')
    assert.match(h.draftCard(cards), /aria-label="追问分区：其他分区"/)
    change(choice)
    let sent
    h.sendMessage = async (...args) => { sent = args }
    h.state.draft.text = '追问'
    await h.submitDraft()
    assert.equal(sent[3], choice || null)
  }
})

test('pending follow-up applies its selected group only to the new turn and saves it under the durable ID', async () => {
  for (const groupId of ['g2', null]) {
    const h = graphHarness({ groups: [{ id: 'g1' }, { id: 'g2' }], sessions: { a: { groupId: 'g1' } }, cards: {} })
    const parent = thread('a')
    const writes = []
    Object.assign(h.state, { pendingReplies: new Map(), error: '' })
    Object.assign(h, { Date, rememberCardPosition() {}, persistCardPositions() {}, invalidateCanvasGraph() {}, render() {},
      dshRpc: async () => {}, loadThreadHistory: async () => {}, saveOrganization: async input => writes.push(plain(input)), setError(error) { throw error } })
    vm.runInContext(snippet('async function sendMessage(', 'async function submitDraft()') + snippet('function pendingUserIndex(', 'function messagesFor('), h)
    await h.sendMessage(parent, '追问', undefined, groupId)
    parent.messages.push({ kind: 'user', sourceSeq: 42, text: '追问', at: new Date().toISOString() })
    const cards = h.conversationCards([parent])
    assert.equal(cards[0].groupId, 'g1')
    assert.equal(cards[1].groupId, groupId)
    assert.equal(h.settlePendingReply(parent, [...parent.messages, { kind: 'assistant', text: '回复' }]), true)
    assert.deepEqual(writes, [{ cards: [{ id: 'a:turn:42', groupId }] }])
  }
})

test('fork submission saves the inherited, overridden or explicitly empty group selection', async () => {
  for (const selected of [undefined, 'g2', '']) {
    const { h, parent, writes, change } = branchDraftHarness()
    h.openBranch(parent, 1, 'parent:turn:0')
    if (selected !== undefined) change(selected)
    h.state.draft.text = '新问题'
    await h.submitDraft()
    assert.equal(h.state.draft, null)
    assert.deepEqual(h.savedPosition, { id: 'child:turn-index:0', position: { x: 451, y: 82 } })
    assert.deepEqual(plain(h.state.pendingReplies.get('session-child').position), { x: 451, y: 82 })
    assert.deepEqual(writes, [{ session: { id: 'session-child', groupId: selected === undefined ? 'g1' : selected || null, tags: [], position: { x: 451, y: 82 } } }])
  }
})

test('fork submission retains the displayed draft position rather than recomputing against offscreen cards', async () => {
  const { h, parent } = branchDraftHarness()
  h.openBranch(parent, 1, 'parent:turn:0')
  h.state.canvasCards = [{ id: 'visible' }]
  h.draftPlacement = cards => ({ position: { x: 451, y: cards === h.state.canvasCards ? 400 : 9000 } })
  h.state.draft.text = '问题'
  await h.submitDraft()
  assert.deepEqual(h.savedPosition, { id: 'child:turn-index:0', position: { x: 451, y: 400 } })
  assert.deepEqual(plain(h.state.pendingReplies.get('session-child').position), { x: 451, y: 400 })
})

test('fork drafts append below direct children without following unrelated cards down the column', () => {
  const h = graphHarness({ groups: [], cards: {}, sessions: {} })
  vm.runInContext(snippet('function draftPlacement(', 'function draftCard('), h)
  const parent = { id: 'p', dshThreadId: 't', position: { x: 100, y: 200 } }
  const cards = [parent,
    { id: 'continue', parentId: 'p', position: { x: 510, y: 200 } },
    { id: 'fork', parentId: 'p', position: { x: 510, y: 518 } },
    { id: 'distant', parentId: null, position: { x: 510, y: 9000 } },
    { id: 'descendant', parentId: 'fork', position: { x: 510, y: 6000 } },
  ]
  h.state.draft = { kind: 'branch', parentId: 't', anchorId: 'p' }
  assert.deepEqual(plain(h.draftPlacement(cards).position), { x: 510, y: 836 })
  h.state.draft.position = { x: 800, y: -100 }
  assert.deepEqual(plain(h.draftPlacement(cards).position), { x: 800, y: -100 })
  h.state.draft = { kind: 'continue', parentId: 't', anchorId: 'p' }
  assert.deepEqual(plain(h.draftPlacement(cards).position), { x: 510, y: 200 })
  h.state.draft = { kind: 'branch', parentId: 't', anchorId: 'p' }
  assert.deepEqual(plain(h.draftPlacement(cards).position), { x: 510, y: 836 })
})

test('a fork keeps its first-card position through pending and durable turn IDs, while explicit card moves take precedence', () => {
  const org = { groups: [], cards: {}, sessions: { child: { position: { x: 465, y: 518 } } } }
  const h = graphHarness(org)
  const parent = thread('parent')
  const child = thread('child', 'parent', [{ kind: 'user', text: '新问题', pending: true }])
  assert.deepEqual(plain(h.conversationCards([parent, child]).find(card => card.dshThreadId === 'child').position), { x: 465, y: 518 })
  child.messages[0] = { kind: 'user', sourceSeq: 100, text: '新问题' }
  assert.deepEqual(plain(h.conversationCards([parent, child]).find(card => card.dshThreadId === 'child').position), { x: 465, y: 518 })
  org.cards['child:turn:100'] = { position: { x: 900, y: 700 } }
  assert.deepEqual(plain(h.conversationCards([parent, child]).find(card => card.dshThreadId === 'child').position), { x: 900, y: 700 })
})

test('a moved follow-up draft pins its turn alias before rendering and saves the durable position once the reply arrives', async () => {
  const remembered = [], writes = []
  const parent = { id: 'parent', dshSessionId: 'session-parent', messages: [{ kind: 'user', sourceSeq: 0, text: '之前的问题' }] }
  const h = vm.createContext({
    Date, state: { pendingReplies: new Map(), error: '', liveReplies: new Map() },
    messagesFor: thread => thread.messages, rememberCardPosition: (id, position) => remembered.push({ id, position: plain(position) }),
    persistCardPositions() {}, invalidateCanvasGraph() {}, render() {}, dshRpc: async () => {}, loadThreadHistory: async () => {},
    saveOrganization: async input => writes.push(plain(input)), setError(error) { throw error },
  })
  vm.runInContext(snippet('async function sendMessage(', 'async function submitDraft()')
    + snippet('function pendingUserIndex(', 'function messagesFor('), h)
  const position = { x: 800, y: -100 }
  await h.sendMessage(parent, '追问', position)
  assert.deepEqual(remembered, [{ id: 'parent:turn-index:1', position }])
  const at = new Date(h.state.pendingReplies.get('session-parent').at).toISOString()
  const messages = [...parent.messages, { kind: 'user', sourceSeq: 42, text: '追问', at }, { kind: 'assistant', sourceSeq: 43, text: '回复' }]
  assert.equal(h.settlePendingReply(parent, messages), true)
  assert.equal(h.settlePendingReply(parent, messages), false)
  assert.deepEqual(writes, [{ cards: [{ id: 'parent:turn:42', position }] }])
})

test('focusing a draft avoids native scrolling and only pans the canvas enough to reveal it', () => {
  let focusOptions, syncs = 0
  class HTMLElement {}
  class HTMLTextAreaElement extends HTMLElement {}
  const input = new HTMLTextAreaElement(), viewport = new HTMLElement(), draft = new HTMLElement()
  input.value = '草稿'
  input.focus = options => { focusOptions = options }
  input.setSelectionRange = () => {}
  input.closest = () => draft
  viewport.getBoundingClientRect = () => ({ left: 100, right: 1100, top: 50, bottom: 750 })
  let box = { left: 900, right: 1210, top: 600, bottom: 900 }
  draft.getBoundingClientRect = () => box
  const h = vm.createContext({ HTMLElement, HTMLTextAreaElement,
    document: { querySelector: selector => selector === '[data-draft] textarea' ? input : viewport },
    state: { canvasCamera: { x: 0, y: 0 } }, applyCanvasTransform() {}, syncCanvasViewport() { syncs++ },
  })
  vm.runInContext(snippet('function focusDraftInput()', 'function openContinue('), h)
  h.focusDraftInput()
  assert.deepEqual(plain(focusOptions), { preventScroll: true })
  assert.deepEqual(plain(h.state.canvasCamera), { x: -134, y: -174 })
  box = { left: 200, right: 510, top: 200, bottom: 500 }
  h.focusDraftInput()
  assert.equal(syncs, 1)
})

test('legacy removed cards are visible again with their positions, groups, tags and descendants intact', () => {
  const organization = { groups: [{ id: 'g' }], sessions: {}, cards: {
    'a:turn:2': { hidden: true, groupId: 'g', tags: ['重点'], position: { x: 900, y: 400 } },
  } }
  const h = graphHarness(organization)
  const threads = [thread('a', null, [0, 2, 4].map(sourceSeq => ({ kind: 'user', sourceSeq }))), thread('b', 'a')]
  const cards = h.conversationCards(threads)
  const view = h.conversationGraphView(cards)
  assert.equal(view.cards.length, 4)
  const restored = view.cards.find(card => card.id === 'a:turn:2')
  assert.deepEqual(plain(restored.position), { x: 900, y: 400 })
  assert.equal(restored.groupId, 'g')
  assert.deepEqual(plain(restored.tags), ['重点'])
  h.state.collapsedCardIds.add(restored.id)
  assert.ok(!h.conversationGraphView(cards).cards.some(card => card.id === 'a:turn:4'))
})

test('card corner badges show current partition names or ungrouped in normal and overview modes', () => {
  const organization = { groups: [{ id: 'g', title: '分区<测试>' }], cards: {}, sessions: {} }
  const h = graphHarness(organization)
  Object.assign(h.state, { selectedCardIds: new Set() })
  Object.assign(h, { hydratedCard: card => card, escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;') })
  vm.runInContext(snippet('function conversationCard(', 'function draftActions('), h)
  const card = { id: 'a:turn:0', dshThreadId: 'a', position: { x: 0, y: 0 }, groupId: 'g', parentId: null, turnIndex: 0, question: '问题', answer: null, error: null }
  const graph = { childCounts: new Map() }
  for (const overview of [false, true]) {
    let html = h.conversationCard(card, graph, overview)
    assert.match(html, /class="card-group-badge" title="分区：分区&lt;测试&gt;"/)
    organization.groups[0].title = '新名称'
    assert.match(h.conversationCard(card, graph, overview), /aria-label="分区：新名称"/)
    card.groupId = null
    html = h.conversationCard(card, graph, overview)
    assert.match(html, /class="card-group-badge ungrouped" title="分区：未分区"/)
    card.groupId = 'g'
    organization.groups[0].title = '分区<测试>'
  }
})

test('new-card automatic layout runs once per added turn, coalesces additions and waits for draft or durable IDs', () => {
  const timers = new Map(), calls = []
  let next = 1
  const h = vm.createContext({ Set, state: { workspace: { id: 'a' }, mapVisible: true, mode: 'canvas' }, document: { hidden: false },
    window: { setTimeout(fn) { const id = next++; timers.set(id, fn); return id }, clearTimeout(id) { timers.delete(id) } },
    canvasGraphCache: { allById: new Map() }, resetCardPositions: options => { calls.push(plain(options)); return Promise.resolve(true) }, setError(error) { throw error } })
  vm.runInContext(snippet('let canvasAutoLayout =', 'function canvasWorldBounds('), h)
  const observe = cards => {
    h.canvasGraphCache.allById = new Map(cards.map(card => [card.id, card]))
    h.scheduleNewCardLayout(cards)
  }
  const tick = () => { const [id, fn] = timers.entries().next().value; timers.delete(id); fn() }
  const first = { id: 'a:turn:0', positionKey: 'a:turn-index:0' }
  observe([first])
  assert.equal(timers.size, 0)
  const pending = { id: 'a:turn:1', positionKey: 'a:turn-index:1', questionMessage: { pending: true } }
  observe([first, pending])
  observe([first, pending])
  assert.equal(timers.size, 1)
  tick()
  assert.equal(calls.length, 0)
  const durable = { ...pending, id: 'a:turn:42', questionMessage: { pending: false } }
  h.state.draft = { kind: 'branch' }
  observe([first, durable])
  tick()
  assert.equal(calls.length, 0)
  h.state.draft = null
  tick()
  assert.deepEqual(calls, [{ automatic: true }])
  observe([first, durable])
  assert.equal(timers.size, 0)
  observe([first, durable, { id: 'child:turn:0' }])
  observe([first, durable, { id: 'child:turn:0' }, { id: 'other:turn:0' }])
  tick()
  assert.equal(calls.length, 2)
  observe([first, durable, { id: 'new:turn:0' }])
  h.state.workspace = { id: 'b' }
  observe([{ id: 'existing:turn:0' }])
  assert.equal(timers.size, 0)
  assert.equal(calls.length, 2)
  h.scheduleNewCardLayout([{ id: 'existing:turn:0' }], true)
  h.scheduleNewCardLayout([{ id: 'existing:turn:0' }], true)
  assert.equal(timers.size, 1)
  tick()
  assert.equal(calls.length, 3)
})

test('reply completion keeps newer layout and membership instead of restoring the fork or follow-up draft', () => {
  for (const kind of ['fork', 'follow-up']) {
    const writes = []
    const id = `${kind}:turn:42`
    const position = { x: 1726, y: 842 }
    const h = vm.createContext({ Date, state: {
      workspace: { organization: { cards: { [id]: { position, groupId: null } } } },
      pendingReplies: new Map([['session', { text: '问题', at: Date.now(), position: { x: 906, y: 780 }, groupId: 'old' }]]),
    }, saveOrganization: async input => writes.push(plain(input)), setError(error) { throw error } })
    vm.runInContext(snippet('function pendingUserIndex(', 'function messagesFor('), h)
    const messages = [{ kind: 'user', sourceSeq: 42, text: '问题', at: new Date().toISOString() }, { kind: 'assistant', text: '回复完成' }]
    assert.equal(h.settlePendingReply({ id: kind, dshSessionId: 'session' }, messages), true)
    assert.deepEqual(writes, [{ cards: [{ id, position, groupId: null }] }])
    assert.equal(h.settlePendingReply({ id: kind, dshSessionId: 'session' }, messages), false)
    assert.equal(writes.length, 1)
  }
})
