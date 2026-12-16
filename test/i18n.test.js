import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import SynapseI18n, {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  catalogs,
  fromAcceptLanguage,
  getLocale,
  interpolate,
  normalizeLocale,
  onLocaleChange,
  resolveLocale,
  t,
} from '../i18n.mjs'

const source = await readFile(new URL('../i18n.js', import.meta.url), 'utf8')

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: key => { values.delete(key) },
  }
}

function browser({ languages, language, storage, localStorage } = {}) {
  const navigator = {}
  if (languages !== undefined) navigator.languages = languages
  if (language !== undefined) navigator.language = language
  const window = { navigator }
  if (storage !== undefined) window.localStorage = storage
  if (localStorage !== undefined) Object.defineProperty(window, 'localStorage', { get: localStorage })
  const context = vm.createContext({ window })
  vm.runInContext(source, context)
  return context.SynapseI18n
}

function browserPair(languages = ['en-US']) {
  const values = new Map()
  const members = []
  function create() {
    const listeners = new Set()
    const window = {
      navigator: { languages, language: languages[0] },
      addEventListener(type, listener) { if (type === 'storage') listeners.add(listener) },
      removeEventListener(type, listener) { if (type === 'storage') listeners.delete(listener) },
    }
    const emit = (origin, event) => {
      for (const member of members) {
        if (member.window === origin) continue
        for (const listener of [...member.listeners]) listener(event)
      }
    }
    window.localStorage = {
      getItem(key) { return values.has(key) ? values.get(key) : null },
      setItem(key, value) {
        const oldValue = values.has(key) ? values.get(key) : null
        const newValue = String(value)
        values.set(key, newValue)
        emit(window, { key, oldValue, newValue })
      },
      removeItem(key) {
        if (!values.has(key)) return
        const oldValue = values.get(key)
        values.delete(key)
        emit(window, { key, oldValue, newValue: null })
      },
    }
    const context = vm.createContext({ window })
    vm.runInContext(source, context)
    const member = { window, listeners, api: context.SynapseI18n }
    members.push(member)
    return member
  }
  return {
    create,
    values,
    clear() {
      if (values.size === 0) return
      values.clear()
      for (const member of members) {
        for (const listener of [...member.listeners]) listener({ key: null, oldValue: null, newValue: null })
      }
    },
  }
}

test('Node ESM facade defaults to zh-CN and shares the global runtime', () => {
  assert.equal(DEFAULT_LOCALE, 'zh-CN')
  assert.deepEqual(SUPPORTED_LOCALES, ['zh-CN', 'en'])
  assert.equal(SynapseI18n, globalThis.SynapseI18n)
  assert.equal(getLocale(), 'zh-CN')
  assert.equal(t('设置'), '设置')
  assert.equal(t('尚未收录的文案'), '尚未收录的文案')
  assert.equal(t('设置', null, 'en'), 'Settings')
  assert.equal(catalogs.en['设置'], 'Settings')
  assert.ok(Object.isFrozen(SynapseI18n))
  assert.ok(Object.isFrozen(catalogs.en))
})

test('classic iframe scripts can call SynapseI18n by global identifier', () => {
  const context = vm.createContext({ window: { navigator: { languages: ['en-US'], language: 'en-US' } } })
  vm.runInContext(source, context)
  assert.equal(vm.runInContext("SynapseI18n.t('设置')", context), 'Settings')
  assert.equal(vm.runInContext('SynapseI18n.getLocale()', context), 'en')
})

test('normalizes language tags and resolves supported locales with zh-CN fallback', () => {
  assert.equal(normalizeLocale('en'), 'en')
  assert.equal(normalizeLocale('EN-us'), 'en')
  assert.equal(normalizeLocale('en_GB'), 'en')
  assert.equal(normalizeLocale('zh'), 'zh-CN')
  assert.equal(normalizeLocale('zh-TW'), 'zh-CN')
  assert.equal(normalizeLocale('ZH-hant_HK'), 'zh-CN')
  assert.equal(normalizeLocale('fr-FR'), null)
  assert.equal(normalizeLocale('enochian'), null)
  assert.equal(normalizeLocale(null), null)
  assert.equal(resolveLocale(['fr-FR', 'en-GB', 'zh-CN']), 'en')
  assert.equal(resolveLocale(['fr-FR', 'zh-TW', 'en-GB']), 'zh-CN')
  assert.equal(resolveLocale(['fr-FR', 'de-DE']), 'zh-CN')
  assert.equal(resolveLocale([]), 'zh-CN')
  assert.equal(resolveLocale(undefined), 'zh-CN')
  assert.equal(resolveLocale('en-US'), 'en')
})

test('normalizeLocale rejects malformed tags but accepts valid script and extension subtags', () => {
  for (const valid of ['en-US', 'en_GB', 'en-Latn-US', 'en-US-u-ca-gregory', 'zh-Hans-CN', 'zh-Hant-TW', 'zh_CN']) {
    assert.notEqual(normalizeLocale(valid), null, valid)
  }
  for (const invalid of ['en-', 'en--US', 'en-💥', 'zh-', 'zh--CN', '-en', 'en US', 'en.US', 'en/US', 'en-abcdefghi', 'fr-FR', '', null, 42]) {
    assert.equal(normalizeLocale(invalid), null, String(invalid))
  }
})

test('package exports expose the ESM facade and classic runtime entry points', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./i18n'], './i18n.mjs')
  assert.equal(manifest.exports['./i18n.mjs'], './i18n.mjs')
  assert.equal(manifest.exports['./i18n.js'], './i18n.js')
  const facade = await import('dsh-synapse/i18n')
  const direct = await import('dsh-synapse/i18n.mjs')
  assert.equal(facade.default, SynapseI18n)
  assert.equal(facade.t, SynapseI18n.t)
  assert.equal(direct.default, SynapseI18n)
  assert.equal(facade.onLocaleChange, onLocaleChange)
  assert.equal(onLocaleChange, SynapseI18n.onLocaleChange)
})

test('every EN_CATALOG entry preserves the placeholder set of its source key', () => {
  const placeholders = text => [...new Set([...text.matchAll(/\{([A-Za-z0-9_.-]+)\}/g)].map(match => match[1]))].sort()
  for (const [key, value] of Object.entries(catalogs.en)) {
    assert.deepEqual(placeholders(value), placeholders(key), key)
  }
})

test('negotiates Accept-Language by quality, header order, and supported fallback', () => {
  assert.equal(fromAcceptLanguage('en-US,en;q=0.9,zh-CN;q=0.8'), 'en')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.8, fr-FR;q=0.9, en-GB;q=0.95'), 'en')
  assert.equal(fromAcceptLanguage('fr-FR;q=1, zh;q=0.6, en;q=0.7'), 'en')
  assert.equal(fromAcceptLanguage('zh-TW, en;q=0.9'), 'zh-CN')
  assert.equal(fromAcceptLanguage('fr-FR, de-DE;q=0.9'), 'zh-CN')
  assert.equal(fromAcceptLanguage('en;q=0, zh-CN;q=0.5'), 'zh-CN')
  assert.equal(fromAcceptLanguage('*;q=0.9'), 'zh-CN')
  assert.equal(fromAcceptLanguage('en;q=0.7, zh-CN;q=0.7'), 'en')
  assert.equal(fromAcceptLanguage(''), 'zh-CN')
  assert.equal(fromAcceptLanguage(undefined), 'zh-CN')
})

test('wildcard quality applies only to supported locales without explicit ranges', () => {
  assert.equal(fromAcceptLanguage('*;q=1, en;q=0.1'), 'zh-CN')
  assert.equal(fromAcceptLanguage('en;q=0.1, *;q=1'), 'zh-CN')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.5, *;q=0.8'), 'en')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.5, en;q=0.7, *;q=1'), 'en')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.4, *;q=0.8, en;q=0.6'), 'en')
  assert.equal(fromAcceptLanguage('en;q=0.8, *;q=0.8'), 'en')
  // Both supported locales are explicitly listed, so the wildcard applies to neither; en 0.7 beats zh-CN 0.6.
  assert.equal(fromAcceptLanguage('de;q=0.9, *;q=0.8, en;q=0.7, zh-CN;q=0.6'), 'en')
  assert.equal(fromAcceptLanguage('de;q=0.9, *;q=0.8, en;q=0.7'), 'zh-CN')
  assert.equal(fromAcceptLanguage('*;q=0.8, zh-CN;q=0.6'), 'en')
  assert.equal(fromAcceptLanguage('en;q=0, *;q=0.8'), 'zh-CN')
  assert.equal(fromAcceptLanguage('fr-FR;q=1, *;q=0.5'), 'zh-CN')
  assert.equal(fromAcceptLanguage('*;q=0.8'), 'zh-CN')
})

test('invalid q values drop their entries instead of becoming full quality', () => {
  for (const bad of ['abc', '', 'Infinity', 'NaN', '-1', '1.1', '2', '.8', '0.1234']) {
    assert.equal(fromAcceptLanguage('zh-CN;q=0.5, en;q=' + bad), 'zh-CN', 'en;q=' + bad)
  }
  assert.equal(fromAcceptLanguage('zh-CN;q=0.5, en;q'), 'zh-CN')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.5, en;q=0.8;q=0.2'), 'zh-CN')
  assert.equal(fromAcceptLanguage('en;q=0.1, zh-CN;q=abc'), 'en')
  assert.equal(fromAcceptLanguage('en;q=0.500'), 'en')
  assert.equal(fromAcceptLanguage('zh-CN;q=0.5, en;q=1.000'), 'en')
  assert.equal(fromAcceptLanguage('en;q=0.8, zh-CN;q=0.8'), 'en')
})

test('browser languages select English while unsupported or absent signals stay Chinese', () => {
  const english = browser({ languages: ['en-US', 'en'], language: 'en-US' })
  assert.equal(english.getLocale(), 'en')
  assert.equal(english.t('设置'), 'Settings')
  assert.equal(english.t('仅保存在本机'), 'Saved on this device only')

  const englishByLanguage = browser({ languages: [], language: 'en-GB' })
  assert.equal(englishByLanguage.getLocale(), 'en')

  const unsupported = browser({ languages: ['fr-FR', 'de-DE'], language: 'fr-FR' })
  assert.equal(unsupported.getLocale(), 'zh-CN')
  assert.equal(unsupported.t('设置'), '设置')

  assert.equal(browser({}).getLocale(), 'zh-CN')
  assert.equal(browser({ languages: ['zh-HK'], language: 'zh-HK' }).getLocale(), 'zh-CN')
})

test('explicit stored override wins over browser languages and persists setLocale', () => {
  const storage = fakeStorage({ [LOCALE_STORAGE_KEY]: 'zh-CN' })
  const api = browser({ languages: ['en-US'], language: 'en-US', storage })
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.getLocaleOverride(), 'zh-CN')
  assert.equal(api.t('设置'), '设置')

  assert.equal(api.setLocale('en-US'), 'en')
  assert.equal(storage.getItem(LOCALE_STORAGE_KEY), 'en')
  assert.equal(api.getLocaleOverride(), 'en')
  assert.equal(api.t('设置'), 'Settings')

  const reloaded = browser({ languages: ['zh-CN'], language: 'zh-CN', storage })
  assert.equal(reloaded.getLocale(), 'en')
  assert.equal(reloaded.t('设置'), 'Settings')

  const chineseStorage = fakeStorage()
  const chinese = browser({ languages: ['en-US'], language: 'en-US', storage: chineseStorage })
  assert.equal(chinese.setLocale('zh-CN'), 'zh-CN')
  assert.equal(chineseStorage.getItem(LOCALE_STORAGE_KEY), 'zh-CN')
  assert.equal(browser({ languages: ['en-US'], storage: chineseStorage }).t('设置'), '设置')
})

test('auto clears the persisted override and falls back to browser languages', () => {
  const storage = fakeStorage({ [LOCALE_STORAGE_KEY]: 'zh-CN' })
  const api = browser({ languages: ['en-US'], language: 'en-US', storage })
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.setLocale('auto'), 'en')
  assert.equal(api.getLocaleOverride(), null)
  assert.equal(storage.getItem(LOCALE_STORAGE_KEY), null)
  assert.equal(api.getLocale(), 'en')

  const chinese = browser({ languages: ['zh-CN'], storage: fakeStorage() })
  assert.equal(chinese.setLocale('en'), 'en')
  assert.equal(chinese.setLocale(null), 'zh-CN')
  assert.equal(chinese.setLocale('en'), 'en')
  assert.equal(chinese.setLocale(undefined), 'zh-CN')
  assert.equal(chinese.setLocale(''), 'zh-CN')
})

test('invalid locale selection throws without changing the current override', () => {
  const api = browser({ languages: ['en-US'], storage: fakeStorage() })
  assert.equal(api.setLocale('zh-CN'), 'zh-CN')
  assert.throws(() => api.setLocale('fr-FR'), error => error.name === 'RangeError' && /fr-FR/.test(error.message))
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.getLocaleOverride(), 'zh-CN')
})

test('storage read, write, and remove failures leave the selected locale usable', () => {
  const failures = {
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('quota') },
    removeItem: () => { throw new Error('blocked') },
  }
  const api = browser({ languages: ['en-US'], language: 'en-US', storage: failures })
  assert.equal(api.getLocale(), 'en')
  assert.equal(api.setLocale('zh-CN'), 'zh-CN')
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.t('设置'), '设置')
  assert.equal(api.setLocale('en'), 'en')
  assert.equal(api.getLocaleOverride(), 'en')
  assert.equal(api.setLocale('auto'), 'en')
  assert.equal(api.getLocaleOverride(), null)
})

test('external storage changes are observed without stale override caching', () => {
  const storage = fakeStorage()
  const api = browser({ languages: ['en-US'], language: 'en-US', storage })
  assert.equal(api.getLocale(), 'en')
  storage.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  assert.equal(api.getLocaleOverride(), 'zh-CN')
  assert.equal(api.getLocale(), 'zh-CN')
  storage.setItem(LOCALE_STORAGE_KEY, 'en')
  assert.equal(api.getLocaleOverride(), 'en')
  assert.equal(api.getLocale(), 'en')
  storage.removeItem(LOCALE_STORAGE_KEY)
  assert.equal(api.getLocaleOverride(), null)
  assert.equal(api.getLocale(), 'en')
  storage.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  assert.equal(api.getLocale(), 'zh-CN')
})

test('transient storage read failures recover instead of caching a null override', () => {
  const backing = fakeStorage({ [LOCALE_STORAGE_KEY]: 'zh-CN' })
  let failReads = true
  const storage = {
    getItem: key => { if (failReads) throw new Error('transient'); return backing.getItem(key) },
    setItem: (key, value) => backing.setItem(key, value),
    removeItem: key => backing.removeItem(key),
  }
  const api = browser({ languages: ['en-US'], language: 'en-US', storage })
  assert.equal(api.getLocaleOverride(), null)
  assert.equal(api.getLocale(), 'en')
  failReads = false
  assert.equal(api.getLocaleOverride(), 'zh-CN')
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.t('设置'), '设置')
})

test('failed writes keep an in-memory fallback until persistence succeeds or storage changes', () => {
  const backing = fakeStorage()
  let failWrites = true
  const storage = {
    getItem: key => backing.getItem(key),
    setItem: (key, value) => { if (failWrites) throw new Error('quota'); backing.setItem(key, value) },
    removeItem: key => backing.removeItem(key),
  }
  const api = browser({ languages: ['en-US'], language: 'en-US', storage })
  assert.equal(api.setLocale('zh-CN'), 'zh-CN')
  assert.equal(backing.getItem(LOCALE_STORAGE_KEY), null)
  assert.equal(api.getLocale(), 'zh-CN')
  assert.equal(api.getLocaleOverride(), 'zh-CN')
  failWrites = false
  assert.equal(api.setLocale('en'), 'en')
  assert.equal(backing.getItem(LOCALE_STORAGE_KEY), 'en')
  assert.equal(api.getLocale(), 'en')
  backing.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  assert.equal(api.getLocale(), 'zh-CN')

  const removalBacking = fakeStorage({ [LOCALE_STORAGE_KEY]: 'zh-CN' })
  const removalStorage = {
    getItem: key => removalBacking.getItem(key),
    setItem: (key, value) => removalBacking.setItem(key, value),
    removeItem: () => { throw new Error('blocked') },
  }
  const chinese = browser({ languages: ['en-US'], language: 'en-US', storage: removalStorage })
  assert.equal(chinese.getLocale(), 'zh-CN')
  assert.equal(chinese.setLocale('auto'), 'en')
  assert.equal(chinese.getLocaleOverride(), null)
  assert.equal(chinese.getLocale(), 'en')
  removalBacking.setItem(LOCALE_STORAGE_KEY, 'en')
  assert.equal(chinese.getLocaleOverride(), 'en')
  removalBacking.setItem(LOCALE_STORAGE_KEY, 'zh-CN')
  assert.equal(chinese.getLocale(), 'zh-CN')
})

test('two browser contexts observe each other through storage events and onLocaleChange', () => {
  const pair = browserPair(['en-US'])
  const host = pair.create()
  const frame = pair.create()
  const changes = []
  const unsubscribe = host.api.onLocaleChange((locale, previous) => changes.push([locale, previous]))
  assert.equal(host.api.getLocale(), 'en')
  assert.equal(frame.api.getLocale(), 'en')
  assert.equal(host.api.setLocale('en'), 'en')
  assert.deepEqual(changes, [])
  assert.equal(frame.api.setLocale('zh-CN'), 'zh-CN')
  assert.equal(host.api.getLocale(), 'zh-CN')
  assert.equal(host.api.getLocaleOverride(), 'zh-CN')
  assert.equal(host.api.t('设置'), '设置')
  assert.deepEqual(changes, [['zh-CN', 'en']])
  assert.equal(frame.api.setLocale('auto'), 'en')
  assert.equal(host.api.getLocale(), 'en')
  assert.deepEqual(changes, [['zh-CN', 'en'], ['en', 'zh-CN']])
  assert.equal(frame.api.setLocale('zh-CN'), 'zh-CN')
  assert.deepEqual(changes, [['zh-CN', 'en'], ['en', 'zh-CN'], ['zh-CN', 'en']])
  pair.clear()
  assert.equal(host.api.getLocale(), 'en')
  assert.deepEqual(changes.at(-1), ['en', 'zh-CN'])
  unsubscribe()
  const count = changes.length
  assert.equal(frame.api.setLocale('zh-CN'), 'zh-CN')
  assert.equal(host.api.getLocale(), 'zh-CN')
  assert.equal(changes.length, count)
})

test('inaccessible storage and invalid stored values fall back without throwing', () => {
  const inaccessible = browser({
    languages: ['zh-CN'],
    localStorage: () => { throw new Error('SecurityError') },
  })
  assert.equal(inaccessible.getLocale(), 'zh-CN')
  assert.equal(inaccessible.setLocale('en'), 'en')
  assert.equal(inaccessible.t('设置'), 'Settings')

  const invalid = browser({ languages: ['en-US'], storage: fakeStorage({ [LOCALE_STORAGE_KEY]: 'fr-FR' }) })
  assert.equal(invalid.getLocale(), 'en')
  assert.equal(invalid.getLocaleOverride(), null)

  const withWindowlessContext = vm.createContext({})
  vm.runInContext(source, withWindowlessContext)
  assert.equal(withWindowlessContext.SynapseI18n.getLocale(), 'zh-CN')
})

test('English and Chinese lookup falls back to source strings when untranslated', () => {
  assert.equal(t('设置', null, 'zh-CN'), '设置')
  assert.equal(t('设置', null, 'en'), 'Settings')
  assert.equal(t('尚未翻译的源文案', null, 'en'), '尚未翻译的源文案')
  assert.equal(t('尚未翻译的源文案', null, 'zh-CN'), '尚未翻译的源文案')
  assert.equal(t('设置', null, 'en-US'), 'Settings')
  assert.equal(t('设置', null, 'fr-FR'), '设置')
  assert.equal(t(undefined, null, 'en'), '')
})

test('interpolate substitutes multiple params and preserves missing placeholders', () => {
  assert.equal(interpolate('{name} 有 {count} 条新消息', { name: 'Ada', count: 3 }), 'Ada 有 3 条新消息')
  assert.equal(interpolate('{a}/{b}/{a}', { a: 1, b: 2 }), '1/2/1')
  assert.equal(interpolate('你好 {name}，{missing}', { name: 'Lin' }), '你好 Lin，{missing}')
  assert.equal(interpolate('{a} {b} {c} {d}', { a: 0, b: false, c: '', d: null }), '0 false  {d}')
  assert.equal(interpolate('{missing}', null), '{missing}')
  assert.equal(interpolate('no placeholders', { unused: 1 }), 'no placeholders')
  assert.equal(interpolate('{0} of {1}', [3, 5]), '3 of 5')
})

test('t interpolates translated templates after locale lookup', () => {
  const source = '最多保留 {count} 个快捷词'
  assert.equal(t(source, { count: 8 }, 'zh-CN'), '最多保留 8 个快捷词')
  assert.equal(t(source, { count: 8 }, 'en'), 'You can keep up to 8 quick phrases.')
  assert.equal(t(source, {}, 'en'), 'You can keep up to {count} quick phrases.')
})
