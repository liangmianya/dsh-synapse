import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { zstdCompressSync } from 'node:zlib'
import test from 'node:test'
import { apply, WorkspaceStore } from '../index.js'
import { LOG_LIMITS } from '../session-bodies.js'
import { getLocale, t as translate } from '../i18n.mjs'

// Focused server-side localization coverage. The shared EN_CATALOG is merged by
// the translator/lead in a later commit, so English requests are exercised
// against a temporary copy of the plugin whose i18n.js carries a test catalog.
// The production code under test (index.js + session-bodies.js + i18n.mjs) is
// copied verbatim; only EN_CATALOG data is injected. zh-CN default coverage runs
// against the real workspace modules.

const MISSING_ID = '00000000-0000-0000-0000-000000000000'

// Assertions use the translator's established English copy for backend keys and
// proposed copy for the log-limit notice, which is not in translator memory yet.
const FIXTURE_CATALOG = {
  '会话日志超出读取上限（{kind}），请在 DSH 中查看全文': 'Session log exceeds the read limit ({kind}); open the full content in DSH.',
  '压缩文件': 'compressed file',
  '解压窗口': 'decompression window',
  '单帧解压': 'single-frame decompression',
  '解压容量': 'decompression capacity',
  '总解压': 'total decompressed size',
  '并发读取': 'concurrent reads',
  '单行内容': 'single line content',
  '所选正文容量': 'selected body size',
  'sessionIds 必须是非空字符串数组': 'sessionIds must be an array of non-empty strings.',
  '分支来源不存在': 'Branch source not found.',
  'sessions 必须是数组': 'sessions must be an array.',
  'removedSessionIds 必须是字符串数组': 'removedSessionIds must be an array of strings.',
  'position 必须包含有效坐标': 'position must contain valid coordinates.',
  '{field} 必须是文本': '{field} must be a string.',
  '{field} 不能为空': '{field} must not be empty.',
  '{field} 超过长度限制': '{field} exceeds the maximum length.',
  '工作空间不存在': 'Workspace not found.',
  '节点不存在': 'Node not found.',
  '请求内容过大': 'Request is too large.',
  '请求读取超时': 'Timed out while reading the request.',
  '请求不是有效 JSON': 'Request is not valid JSON.',
  '会话不存在': 'Session not found.',
  '不被信任的 Host': 'Untrusted host.',
  '{name} 超出范围': '{name} is out of range.',
  'seqs 过长': 'seqs is too long.',
  'seqs 必须是至多 40 个非负整数': 'seqs must contain at most 40 non-negative integers.',
  'limit 必须大于 0': 'limit must be greater than 0.',
  '接口不存在': 'Endpoint not found.',
  'Synapse 数据暂时不可用': 'Synapse data is temporarily unavailable.',
}
const FIXTURE_KEYS = new Set(Object.keys(FIXTURE_CATALOG))

const BOMB = zstdCompressSync(Buffer.alloc(LOG_LIMITS.frameBytes + 1, 65))

/**
 * Import index.js from a temp copy whose i18n.js has exactly the test catalog.
 * Any shipped EN_CATALOG table is replaced, so these assertions do not depend
 * on whether translator copy has been merged into the shared runtime yet.
 */
async function englishModules(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-i18n-catalog-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const file of ['index.js', 'session-bodies.js', 'i18n.js', 'i18n.mjs', 'package.json']) {
    await copyFile(new URL(`../${file}`, import.meta.url), join(directory, file))
  }
  const i18nFile = join(directory, 'i18n.js')
  const original = await readFile(i18nFile, 'utf8')
  const marker = 'const EN_CATALOG = Object.freeze({'
  assert.ok(original.includes(marker), 'i18n.js must expose the EN_CATALOG table for the test fixture')
  const closing = '\n  })'
  const end = original.indexOf(closing, original.indexOf(marker) + marker.length)
  assert.ok(end > 0, 'i18n.js must close the EN_CATALOG table for the test fixture')
  const entries = Object.entries(FIXTURE_CATALOG).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)},`).join('\n')
  const fixtureCatalog = `${marker}\n${entries}${closing}`
  await writeFile(i18nFile, original.slice(0, original.indexOf(marker)) + fixtureCatalog + original.slice(end + closing.length), 'utf8')
  return import(pathToFileURL(join(directory, 'index.js')).href)
}

async function fixture(t, { english = false, seed = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-i18n-api-'))
  const dataFile = join(directory, 'state.json')
  const modules = english ? await englishModules(t) : { apply, WorkspaceStore }
  if (!seed) await writeFile(dataFile, '{not json', 'utf8')
  const store = new modules.WorkspaceStore(dataFile)
  t.after(() => { clearTimeout(store.flushTimer); return rm(directory, { recursive: true, force: true }) })
  let thread
  let workspace
  if (!seed) await store.ready.catch(() => {})
  if (seed) {
    await store.ready
    const events = [{ seq: 1, time: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'answer' }] } } }]
    const session = { id: 'session-log', header: { cwd: 'C:\\test' }, snapshotEvents: () => events }
    await store.projectSession(session)
    await store.flush()
    ;[thread] = await store.threadsForSessions(['session-log'])
    ;[workspace] = await store.list()
  }
  let handler
  const errors = []
  modules.apply({
    logger: { warn() {}, error(error) { errors.push(error) } },
    sessions: { list: () => [] },
    effect: effect => effect(),
    webServer: {
      register(route) {
        if (route.path === '/synapse/api') handler = route.handler
        return () => {}
      },
    },
  }, { dataFile, sessionsDir: directory, autoProjection: false })
  assert.ok(handler !== undefined, 'the API route must be mounted')

  async function request(method, path, { headers = {}, body, locale } = {}) {
    const chunks = body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const req = Readable.from(chunks)
    Object.assign(req, { method, url: path, headers: { host: 'localhost', ...(locale === undefined ? {} : { 'accept-language': locale }), ...headers }, aborted: false })
    let status = 200
    let responseHeaders = {}
    let raw = ''
    const res = {
      destroyed: false,
      writeHead(code, values) { status = code; responseHeaders = values ?? {}; return res },
      setHeader(name, value) { responseHeaders[name] = value },
      once() { return res },
      end(value) { raw = value === undefined ? '' : String(value) },
    }
    await handler(req, res)
    let parsed = null
    try { parsed = raw === '' ? null : JSON.parse(raw) } catch { /* non-JSON bodies are asserted via raw */ }
    return { status, headers: responseHeaders, body: parsed, raw }
  }

  async function writeBomb() {
    const logDirectory = join(directory, 'workspace', 'session-log')
    await mkdir(logDirectory, { recursive: true })
    await writeFile(join(logDirectory, 'session.v4.jsonl.zstd'), BOMB)
  }

  return { store, modules, thread, workspace, request, writeBomb, errors, directory }
}

test('default Chinese API messages and the log-limit warning are unchanged without a supported locale header', async t => {
  const f = await fixture(t)

  assert.equal((await f.request('GET', '/synapse/api/missing')).body.error, '接口不存在')
  assert.equal((await f.request('GET', '/synapse/api/info', { headers: { host: 'untrusted.example' } })).body.error, '不被信任的 Host')
  assert.equal((await f.request('GET', `/synapse/api/workspaces/${MISSING_ID}`)).body.error, '工作空间不存在')
  assert.equal((await f.request('GET', `/synapse/api/threads/${MISSING_ID}/full?seqs=1`)).body.error, '会话不存在')
  assert.equal((await f.request('GET', `/synapse/api/threads/${f.thread.id}/full?cursor=-1`)).body.error, 'cursor 超出范围')
  assert.equal((await f.request('GET', `/synapse/api/threads/${f.thread.id}/full?limit=0`)).body.error, 'limit 必须大于 0')
  assert.equal((await f.request('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=${'1,'.repeat(450)}`)).body.error, 'seqs 过长')
  assert.equal((await f.request('POST', '/synapse/api/workspaces', { body: {} })).body.error, 'title 必须是文本')
  assert.equal((await f.request('POST', '/synapse/api/workspaces', { body: { title: '   ' } })).body.error, 'title 不能为空')
  assert.equal((await f.request('POST', '/synapse/api/workspaces', { body: '{broken' })).body.error, '请求不是有效 JSON')
  assert.equal((await f.request('POST', '/synapse/api/workspaces', { body: JSON.stringify({ title: '中'.repeat(40 * 1024) }) })).body.error, '请求内容过大')
  // Unsupported languages fall back to zh-CN; zh-CN itself stays Chinese.
  assert.equal((await f.request('GET', '/synapse/api/missing', { locale: 'fr-FR, de-DE;q=0.9' })).body.error, '接口不存在')
  assert.equal((await f.request('GET', '/synapse/api/missing', { locale: 'zh-CN' })).body.error, '接口不存在')
  assert.equal((await f.request('GET', '/synapse/api/missing', { locale: '*' })).body.error, '接口不存在')

  await f.writeBomb()
  const limited = await f.request('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=1`)
  assert.equal(limited.status, 200)
  assert.equal(limited.body.warning, '会话日志超出读取上限（单帧解压），请在 DSH 中查看全文')
  assert.match(limited.body.warning, /DSH/)
  assert.equal(limited.body.messages['1'].reason, 'limit')
  assert.equal(f.errors.length, 0)
  assert.equal(getLocale(), 'zh-CN')
})

test('explicit English Accept-Language localizes error paths, placeholders, and the log-limit warning per request', async t => {
  const f = await fixture(t, { english: true })
  const en = { 'accept-language': 'en-US, en;q=0.9' }
  const zh = { 'accept-language': 'zh-CN' }
  const ask = (method, path, options = {}) => f.request(method, path, { ...options, headers: { ...en, ...(options.headers ?? {}) } })

  // Route, host, and lookup failures.
  assert.deepEqual([(await ask('GET', '/synapse/api/missing')).status, (await ask('GET', '/synapse/api/missing')).body.error], [404, 'Endpoint not found.'])
  assert.equal((await ask('GET', '/synapse/api/info', { headers: { host: 'untrusted.example' } })).body.error, 'Untrusted host.')
  assert.equal((await ask('GET', `/synapse/api/workspaces/${MISSING_ID}`)).body.error, 'Workspace not found.')
  assert.equal((await ask('GET', `/synapse/api/threads/${MISSING_ID}/full?seqs=1`)).body.error, 'Session not found.')
  assert.equal((await ask('PATCH', `/synapse/api/threads/${MISSING_ID}`, { body: { title: 'x' } })).body.error, 'Node not found.')

  // Query validation with {name} and static messages.
  assert.equal((await ask('GET', `/synapse/api/threads/${f.thread.id}/full?cursor=-1`)).body.error, 'cursor is out of range.')
  assert.equal((await ask('GET', `/synapse/api/threads/${f.thread.id}/full?limit=0`)).body.error, 'limit must be greater than 0.')
  assert.equal((await ask('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=`)).body.error, 'seqs must contain at most 40 non-negative integers.')
  assert.equal((await ask('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=${'1,'.repeat(450)}`)).body.error, 'seqs is too long.')

  // Body validation, JSON parsing, and oversized uploads.
  assert.equal((await ask('POST', '/synapse/api/workspaces', { body: {} })).body.error, 'title must be a string.')
  assert.equal((await ask('POST', '/synapse/api/workspaces', { body: { title: '   ' } })).body.error, 'title must not be empty.')
  assert.equal((await ask('POST', '/synapse/api/workspaces', { body: { title: 'x'.repeat(121) } })).body.error, 'title exceeds the maximum length.')
  assert.equal((await ask('POST', `/synapse/api/threads/${f.thread.id}/messages`, { body: { text: '   ' } })).body.error, 'text must not be empty.')
  assert.equal((await ask('POST', '/synapse/api/threads/query', { body: { sessionIds: ['ok', ''] } })).body.error, 'sessionIds must be an array of non-empty strings.')
  assert.equal((await ask('POST', `/synapse/api/workspaces/${f.workspace.id}`, { body: { title: 'child', parentId: MISSING_ID } })).body.error, 'Branch source not found.')
  assert.equal((await ask('PATCH', `/synapse/api/threads/${f.thread.id}`, { body: { position: { x: 'bad', y: 1 } } })).body.error, 'position must contain valid coordinates.')
  assert.equal((await ask('POST', '/synapse/api/sessions/sync', { body: { sessions: {}, removedSessionIds: [] } })).body.error, 'sessions must be an array.')
  assert.equal((await ask('POST', '/synapse/api/sessions/sync', { body: { sessions: [], removedSessionIds: [1] } })).body.error, 'removedSessionIds must be an array of strings.')
  assert.equal((await ask('POST', '/synapse/api/workspaces', { body: '{broken' })).body.error, 'Request is not valid JSON.')
  assert.equal((await ask('POST', '/synapse/api/workspaces', { body: JSON.stringify({ title: '中'.repeat(40 * 1024) }) })).body.error, 'Request is too large.')

  // The closed-log notice is localized with its inner kind and outer template.
  await f.writeBomb()
  const englishLimit = await ask('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=1`)
  assert.equal(englishLimit.status, 200)
  assert.equal(englishLimit.body.warning, 'Session log exceeds the read limit (single-frame decompression); open the full content in DSH.')
  assert.equal(englishLimit.body.messages['1'].reason, 'limit')
  const chineseLimit = await f.request('GET', `/synapse/api/threads/${f.thread.id}/full?seqs=1`, { headers: zh })
  assert.equal(chineseLimit.body.warning, '会话日志超出读取上限（单帧解压），请在 DSH 中查看全文')

  // Each request negotiates independently; English never changes the process fallback.
  assert.equal((await f.request('GET', '/synapse/api/missing', { headers: zh })).body.error, '接口不存在')
  assert.equal((await ask('GET', '/synapse/api/missing')).body.error, 'Endpoint not found.')
  assert.equal(getLocale(), 'zh-CN')
  // Direct store callers keep the zh-CN source message even after English requests.
  await assert.rejects(f.store.create('   '), error => error.message === 'title 不能为空')
  assert.equal(f.errors.length, 0)
})

test('malformed quality values and wildcards are handled without throwing or leaking between requests', async t => {
  const f = await fixture(t, { english: true })
  const errorFor = async locale => {
    const response = await f.request('GET', '/synapse/api/missing', { locale })
    assert.equal(response.status, 404)
    return response.body.error
  }
  const english = 'Endpoint not found.'
  const chinese = '接口不存在'

  assert.equal(await errorFor('*'), chinese)
  assert.equal(await errorFor('en;q=0, zh-CN;q=0.5'), chinese)
  assert.equal(await errorFor('zh-CN;q=0.4, en;q=0.9'), english)
  assert.equal(await errorFor('fr-FR, en-GB;q=0.7'), english)
  // The shared negotiator's exact treatment of malformed q values is owned by
  // the runtime; the server must keep answering one of the two supported locales.
  for (const locale of ['en;q=abc, zh-CN;q=0.5', 'en;q=, zh-CN;q=0.5', '*;q=1, en;q=0.1', 'en;q=Infinity, zh-CN;q=0.5']) {
    assert.ok([english, chinese].includes(await errorFor(locale)), locale)
  }
  assert.equal(await errorFor('en-US'), english)
})

test('generic 500 is localized while unreadable-store diagnostics and internal errors are not translated', async t => {
  const healthy = await fixture(t, { english: true })
  // The API route constructs its own WorkspaceStore inside apply(), so the
  // failure injection patches the loaded class prototype for one request.
  const Store = healthy.modules.WorkspaceStore
  const originalList = Store.prototype.list
  Store.prototype.list = async () => { throw new Error('boom') }
  try {
    const unavailable = await healthy.request('GET', '/synapse/api/workspaces', { locale: 'en-US' })
    assert.equal(unavailable.status, 500)
    assert.equal(unavailable.body.error, 'Synapse data is temporarily unavailable.')
    assert.equal(healthy.errors.length, 1)
  } finally {
    Store.prototype.list = originalList
  }

  const broken = await fixture(t, { english: true, seed: false })
  const unreadable = await broken.request('GET', '/synapse/api/workspaces', { locale: 'en-US' })
  assert.equal(unreadable.status, 500)
  assert.match(unreadable.body.error, /^synapse: cannot read /)
  assert.ok(!FIXTURE_KEYS.has(unreadable.body.error))
  assert.equal(broken.errors.length, 1)

  // A plain internal error thrown outside the request-error classes stays a
  // log-only technical message rather than being run through the catalog.
  const internal = await fixture(t, { english: true })
  const InternalStore = internal.modules.WorkspaceStore
  const originalGet = InternalStore.prototype.get
  InternalStore.prototype.get = async () => { throw new Error('internal invariant broken') }
  try {
    const failed = await internal.request('GET', `/synapse/api/workspaces/${internal.workspace.id}`, { locale: 'en-US' })
    assert.equal(failed.status, 500)
    assert.equal(failed.body.error, 'Synapse data is temporarily unavailable.')
    assert.equal(internal.errors[0].message, 'internal invariant broken')
  } finally {
    InternalStore.prototype.get = originalGet
  }
})

test('explicit x-synapse-locale header selects the locale and overrides Accept-Language', async t => {
  const f = await fixture(t, { english: true })
  const ask = (path, headers) => f.request('GET', path, { headers })
  const missing = '/synapse/api/missing'

  // The Settings override travels as an explicit header; it beats the browser's
  // Accept-Language in both directions.
  assert.equal((await ask(missing, { 'x-synapse-locale': 'en-US', 'accept-language': 'zh-CN' })).body.error, 'Endpoint not found.')
  assert.equal((await ask(missing, { 'x-synapse-locale': 'en', 'accept-language': 'zh-CN, zh;q=0.9' })).body.error, 'Endpoint not found.')
  assert.equal((await ask(missing, { 'x-synapse-locale': 'zh-CN', 'accept-language': 'en-US,en;q=0.9' })).body.error, '接口不存在')
  assert.equal((await ask(missing, { 'x-synapse-locale': 'zh-TW', 'accept-language': 'en-US' })).body.error, '接口不存在')
  // A custom header also works when the browser sends nothing negotiable.
  assert.equal((await ask(missing, { 'x-synapse-locale': 'en-US' })).body.error, 'Endpoint not found.')
  // Invalid or unsupported override values are ignored: fall back to
  // Accept-Language, and then to zh-CN when that is absent or unsupported.
  assert.equal((await ask(missing, { 'x-synapse-locale': 'fr-FR', 'accept-language': 'en-US' })).body.error, 'Endpoint not found.')
  assert.equal((await ask(missing, { 'x-synapse-locale': 'auto', 'accept-language': 'en-US' })).body.error, 'Endpoint not found.')
  assert.equal((await ask(missing, { 'x-synapse-locale': 'fr-FR' })).body.error, '接口不存在')
  assert.equal((await ask(missing, {})).body.error, '接口不存在')

  // Error payloads with parameters use the same explicit selection, and direct
  // store callers still see the zh-CN source message.
  const invalidQuery = await ask(`/synapse/api/threads/${f.thread.id}/full?cursor=-1`, { 'x-synapse-locale': 'en', 'accept-language': 'zh-CN' })
  assert.equal(invalidQuery.status, 400)
  assert.equal(invalidQuery.body.error, 'cursor is out of range.')
  const validation = await ask('/synapse/api/workspaces', { 'x-synapse-locale': 'en', 'content-type': 'application/json' })
  assert.equal(validation.status, 200)
  await assert.rejects(f.store.create('   '), error => error.message === 'title 不能为空')
  assert.equal(getLocale(), 'zh-CN')
})

test('explicit locale responses match the shared runtime and untranslated keys fall back to their source', async t => {
  // Catalog-independent fallback proof: a key absent from every catalog resolves
  // to its source string, with interpolation still applied to params.
  const untranslated = 'Synapse untranslated fixture source'
  assert.equal(translate(untranslated, null, 'en'), untranslated)
  assert.equal(translate(untranslated, {}, 'zh-CN'), untranslated)
  assert.equal(translate('Synapse untranslated {value}', { value: 3 }, 'en'), 'Synapse untranslated 3')

  const f = await fixture(t)
  const response = await f.request('GET', '/synapse/api/missing', { locale: 'en-US' })
  assert.equal(response.body.error, translate('接口不存在', null, 'en'))
  const chinese = await f.request('GET', '/synapse/api/missing', { locale: 'zh-CN' })
  assert.equal(chinese.body.error, translate('接口不存在', null, 'zh-CN'))
  // The zh-CN response is always the source; the English one follows the
  // runtime whether the key is translated or still falls back to Chinese.
  assert.equal(chinese.body.error, '接口不存在')
  assert.ok(response.body.error === '接口不存在' || response.body.error === translate('接口不存在', null, 'en'))
})
