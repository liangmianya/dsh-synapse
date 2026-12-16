// Shared bilingual runtime for Synapse. Loaded as a classic browser script and
// imported for side effects by the Node ESM facade in i18n.mjs.
globalThis.SynapseI18n = (() => {
  'use strict'

  const DEFAULT_LOCALE = 'zh-CN'
  const SUPPORTED_LOCALES = Object.freeze(['zh-CN', 'en'])
  const LOCALE_STORAGE_KEY = 'dsh-synapse:locale:v1'

  // Translation memory. Keys are the zh-CN source strings passed to t().
  // Add or refine English copy in EN_CATALOG; leave a value empty to fall back
  // to Chinese. Placeholder names in {braces} must match across languages.
  const ZH_CN_CATALOG = Object.freeze({
    // Source strings resolve to themselves. Map semantic keys here if needed.
  })
  const EN_CATALOG = Object.freeze({
    'Synapse for DSH': 'Synapse for DSH',
    '设置': 'Settings',
    '取消': 'Cancel',
    '关闭': 'Close',
    '关闭设置': 'Close settings',
    '关闭支持提示': 'Dismiss support prompt',
    '仅保存在本机': 'Saved on this device only',
    '恢复默认设置': 'Restore defaults',
    '快捷追问词': 'Quick follow-ups',
    '操作与快捷键': 'Controls and shortcuts',
    '最多 {count} 个快捷追问词': 'Up to {count} quick follow-ups',
  })
  const CATALOGS = Object.freeze({ 'zh-CN': ZH_CN_CATALOG, en: EN_CATALOG })

  let memoryOverride = null
  let fallbackActive = false
  let fallbackBaseline = null
  let lastResolvedLocale
  const localeListeners = new Set()
  let storageListenerAttached = false

  function normalizeLocale(value) {
    if (typeof value !== 'string') return null
    const tag = value.trim().toLowerCase().replace(/_/g, '-')
    if (/^en(?:-[a-z0-9]{1,8})*$/.test(tag)) return 'en'
    if (/^zh(?:-[a-z0-9]{1,8})*$/.test(tag)) return 'zh-CN'
    return null
  }

  function parseQuality(params) {
    let quality = 1
    let seen = false
    for (const param of params) {
      const trimmed = param.trim()
      if (trimmed === '') continue
      const match = /^q\s*=\s*(.*)$/i.exec(trimmed)
      if (match === null) {
        if (/^q\b/i.test(trimmed)) return null
        continue
      }
      if (seen) return null
      seen = true
      const raw = match[1].trim()
      if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw)) return null
      quality = Number(raw)
    }
    return quality
  }

  function parseAcceptLanguage(header) {
    // RFC Accept-Language entries carry only an optional q weight; quoted extension params are not part of the grammar.
    if (typeof header !== 'string' || header.trim() === '') return []
    const explicit = new Map()
    let wildcard = null
    const entries = header.split(',')
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index].trim()
      if (entry === '') continue
      const [rawTag, ...params] = entry.split(';')
      const tag = rawTag.trim()
      const quality = parseQuality(params)
      if (quality === null) continue
      if (tag === '*') {
        if (wildcard === null || quality > wildcard.quality) wildcard = { quality, index }
        continue
      }
      const locale = normalizeLocale(tag)
      if (locale === null) continue
      const previous = explicit.get(locale)
      if (previous === undefined || quality > previous.quality) explicit.set(locale, { quality, index })
    }
    const candidates = []
    for (const locale of SUPPORTED_LOCALES) {
      const match = explicit.get(locale)
      if (match !== undefined) {
        if (match.quality > 0) candidates.push({ locale, quality: match.quality, explicit: true, index: match.index })
      } else if (wildcard !== null && wildcard.quality > 0) {
        candidates.push({ locale, quality: wildcard.quality, explicit: false, index: wildcard.index })
      }
    }
    candidates.sort((a, b) => b.quality - a.quality
      || Number(b.explicit) - Number(a.explicit)
      || a.index - b.index
      || SUPPORTED_LOCALES.indexOf(a.locale) - SUPPORTED_LOCALES.indexOf(b.locale))
    return candidates.map(candidate => candidate.locale)
  }

  function resolveLocale(input) {
    if (Array.isArray(input)) {
      for (const tag of input) {
        const locale = normalizeLocale(tag)
        if (locale !== null) return locale
      }
      return DEFAULT_LOCALE
    }
    return parseAcceptLanguage(input)[0] ?? DEFAULT_LOCALE
  }

  function fromAcceptLanguage(header) {
    return resolveLocale(header)
  }

  function browserLanguages() {
    try {
      if (typeof window === 'undefined' || window === null) return []
      const navigator = window.navigator
      if (navigator === null || typeof navigator !== 'object') return []
      const languages = Array.isArray(navigator.languages)
        ? navigator.languages.filter(tag => typeof tag === 'string' && tag.trim() !== '')
        : []
      if (languages.length > 0) return languages
      return typeof navigator.language === 'string' && navigator.language.trim() !== '' ? [navigator.language] : []
    } catch {
      return []
    }
  }

  function storage() {
    try {
      if (typeof window === 'undefined' || window === null) return null
      return window.localStorage ?? null
    } catch {
      return null
    }
  }

  function readStoredOverride() {
    const store = storage()
    if (store === null || typeof store.getItem !== 'function') return { readable: false, raw: null, value: null }
    try {
      const raw = store.getItem(LOCALE_STORAGE_KEY)
      return { readable: true, raw: typeof raw === 'string' ? raw : null, value: normalizeLocale(raw) }
    } catch {
      return { readable: false, raw: null, value: null }
    }
  }

  function getLocaleOverride() {
    const reading = readStoredOverride()
    if (fallbackActive) {
      if (!reading.readable || reading.raw === fallbackBaseline) return memoryOverride
      fallbackActive = false
      fallbackBaseline = null
      memoryOverride = reading.value
      return memoryOverride
    }
    if (reading.readable) memoryOverride = reading.value
    return memoryOverride
  }

  function getLocale() {
    const explicit = getLocaleOverride()
    const active = explicit !== null ? explicit : resolveLocale(browserLanguages())
    lastResolvedLocale = active
    return active
  }

  function notifyLocaleChange(locale, previousLocale) {
    for (const listener of [...localeListeners]) {
      try {
        listener(locale, previousLocale)
      } catch {
        // A failing listener must not break locale switching.
      }
    }
  }

  function handleStorageEvent(event) {
    if (event === undefined || event === null) return
    if (event.key !== LOCALE_STORAGE_KEY && event.key !== null) return
    const previous = fallbackActive
      ? (memoryOverride ?? resolveLocale(browserLanguages()))
      : (event.key === null
        ? (lastResolvedLocale ?? resolveLocale(browserLanguages()))
        : (normalizeLocale(event.oldValue) ?? resolveLocale(browserLanguages())))
    fallbackActive = false
    fallbackBaseline = null
    const next = getLocale()
    if (next !== previous) notifyLocaleChange(next, previous)
  }

  function ensureStorageListener() {
    if (storageListenerAttached) return
    try {
      if (typeof window !== 'undefined' && window !== null && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', handleStorageEvent)
        storageListenerAttached = true
      }
    } catch {
      // Storage events are optional; reads still refresh on demand.
    }
  }

  function releaseStorageListener() {
    if (storageListenerAttached === false || localeListeners.size > 0) return
    try {
      if (typeof window !== 'undefined' && window !== null && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', handleStorageEvent)
      }
    } catch {}
    storageListenerAttached = false
  }

  function onLocaleChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('SynapseI18n.onLocaleChange expects a function')
    localeListeners.add(listener)
    ensureStorageListener()
    return () => {
      if (!localeListeners.delete(listener)) return
      releaseStorageListener()
    }
  }

  function applyLocale(next) {
    const before = readStoredOverride()
    const baseline = before.readable ? before.raw : (fallbackActive ? fallbackBaseline : null)
    let persisted = false
    const store = storage()
    if (store !== null) {
      try {
        if (next === null) {
          if (typeof store.removeItem === 'function') {
            store.removeItem(LOCALE_STORAGE_KEY)
            persisted = true
          }
        } else if (typeof store.setItem === 'function') {
          store.setItem(LOCALE_STORAGE_KEY, next)
          persisted = true
        }
      } catch {
        persisted = false
      }
    }
    if (persisted) {
      const after = readStoredOverride()
      const expected = next === null ? null : next
      if (after.readable && after.raw === expected) {
        fallbackActive = false
        fallbackBaseline = null
        memoryOverride = after.value
        return
      }
    }
    fallbackActive = true
    fallbackBaseline = baseline
    memoryOverride = next
  }

  function setLocale(locale) {
    const auto = locale === null || locale === undefined
      || (typeof locale === 'string' && (locale.trim() === '' || locale.trim().toLowerCase() === 'auto'))
    const next = auto ? null : normalizeLocale(locale)
    if (!auto && next === null) throw new RangeError(`Unsupported Synapse locale: ${String(locale)}`)
    const previous = getLocale()
    applyLocale(next)
    const active = getLocale()
    if (active !== previous) notifyLocaleChange(active, previous)
    return active
  }

  function interpolate(template, params) {
    if (typeof template !== 'string') return ''
    if (params === null || params === undefined || (typeof params !== 'object' && typeof params !== 'function')) return template
    return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, name) => {
      if (!Object.hasOwn(params, name)) return match
      const value = params[name]
      return value === undefined || value === null ? match : String(value)
    })
  }

  function catalogEntry(catalog, key) {
    if (!Object.hasOwn(catalog, key)) return null
    const value = catalog[key]
    return typeof value === 'string' && value !== '' ? value : null
  }

  function t(key, params, locale) {
    if (typeof key !== 'string') return ''
    const target = locale === undefined || locale === null ? getLocale() : resolveLocale(locale)
    const catalog = CATALOGS[target] ?? {}
    const source = CATALOGS[DEFAULT_LOCALE]
    const template = target === DEFAULT_LOCALE
      ? catalogEntry(catalog, key)
      : catalogEntry(catalog, key) ?? catalogEntry(source, key)
    return interpolate(template ?? key, params)
  }

  return Object.freeze({
    DEFAULT_LOCALE,
    SUPPORTED_LOCALES,
    LOCALE_STORAGE_KEY,
    catalogs: CATALOGS,
    normalizeLocale,
    resolveLocale,
    fromAcceptLanguage,
    getLocale,
    setLocale,
    getLocaleOverride,
    onLocaleChange,
    t,
    interpolate,
  })
})()
