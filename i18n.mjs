// Node ESM facade for the classic-script runtime in i18n.js.
import './i18n.js'

const i18n = globalThis.SynapseI18n

export const {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  LOCALE_STORAGE_KEY,
  catalogs,
  normalizeLocale,
  resolveLocale,
  fromAcceptLanguage,
  getLocale,
  setLocale,
  getLocaleOverride,
  onLocaleChange,
  t,
  interpolate,
} = i18n
export default i18n
