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

  let override

  function normalizeLocale(value) {
    if (typeof value !== 'string') return null
    const tag = value.trim().toLowerCase().replace(/_/g, '-')
    if (tag === 'en' || tag.startsWith('en-')) return 'en'
    if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN'
    return null
  }

  function parseAcceptLanguage(header) {
    if (typeof header !== 'string' || header.trim() === '') return []
    return header.split(',').map((entry, index) => {
      const [tag, ...params] = entry.split(';')
      let quality = 1
      for (const param of params) {
        const match = /^\s*q\s*=\s*([^\s;]+)\s*$/i.exec(param)
        if (match === null) continue
        const value = Number(match[1])
        if (Number.isFinite(value)) quality = value <= 0 ? 0 : Math.min(1, value)
      }
      return { locale: normalizeLocale(tag), quality, index }
    }).filter(entry => entry.locale !== null && entry.quality > 0)
      .sort((a, b) => b.quality - a.quality || a.index - b.index)
      .map(entry => entry.locale)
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

  function storedOverride() {
    if (override !== undefined) return override
    override = null
    try {
      const store = storage()
      if (store !== null && typeof store.getItem === 'function') override = normalizeLocale(store.getItem(LOCALE_STORAGE_KEY))
    } catch {
      override = null
    }
    return override
  }

  function getLocaleOverride() {
    return storedOverride()
  }

  function getLocale() {
    const explicit = storedOverride()
    if (explicit !== null) return explicit
    return resolveLocale(browserLanguages())
  }

  function setLocale(locale) {
    const auto = locale === null || locale === undefined
      || (typeof locale === 'string' && (locale.trim() === '' || locale.trim().toLowerCase() === 'auto'))
    const next = auto ? null : normalizeLocale(locale)
    if (!auto && next === null) throw new RangeError(`Unsupported Synapse locale: ${String(locale)}`)
    override = next
    try {
      const store = storage()
      if (store !== null) {
        if (next === null) {
          if (typeof store.removeItem === 'function') store.removeItem(LOCALE_STORAGE_KEY)
        } else if (typeof store.setItem === 'function') {
          store.setItem(LOCALE_STORAGE_KEY, next)
        }
      }
    } catch {
      // Storage can be disabled or full; the in-memory override still applies.
    }
    return getLocale()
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
    t,
    interpolate,
  })
})()
