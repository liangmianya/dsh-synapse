// Test-only helper: inject the real classic-script i18n runtime into a vm
// context so sliced app code executes exactly as it does in the browser page.
// The runtime itself is never mocked or reimplemented here.
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

export const RUNTIME_SOURCE = readFileSync(new URL('../../i18n.js', import.meta.url), 'utf8')
export const LOCALE_STORAGE_KEY = 'dsh-synapse:locale:v1'
const runtimeScript = new vm.Script(RUNTIME_SOURCE, { filename: 'i18n.js' })

/** Minimal same-origin storage double for locale overrides. */
export function createLocaleStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: key => { values.delete(key) },
  }
}

/**
 * Evaluate the real i18n.js runtime in an existing vm context.
 *
 * Defaults to a deterministic zh-CN browser signal so baseline tests keep
 * asserting the Chinese product copy regardless of the Node host locale.
 * Pass languages: ['en-US', 'en'] for browser English, or storedLocale: 'en'
 * for an explicit override (storage is then available at window.localStorage).
 * Pass storage to reuse a caller-owned same-origin storage double.
 */
export function installI18n(context, { languages = ['zh-CN'], storedLocale, storage } = {}) {
  if (context.window === null || typeof context.window !== 'object') context.window = {}
  const window = context.window
  if (languages !== null) window.navigator = { languages: [...languages], language: languages[0] ?? '' }
  if (storage !== undefined) window.localStorage = storage
  else if (storedLocale !== undefined) {
    window.localStorage = createLocaleStorage(storedLocale === null ? {} : { [LOCALE_STORAGE_KEY]: storedLocale })
  }
  runtimeScript.runInContext(context)
  // Some slicer harnesses define a sandbox property named globalThis as an
  // export bag. In that case the classic script attaches to that bag instead
  // of the vm global object; expose the same runtime as the bare global that
  // app code calls.
  const i18n = context.SynapseI18n ?? context.globalThis?.SynapseI18n
  if (context.SynapseI18n === undefined && i18n !== undefined) context.SynapseI18n = i18n
  return i18n
}
