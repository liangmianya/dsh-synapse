import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { catalogs } from '../i18n.mjs'
import { extractStringTokens } from './helpers/source-strings.js'

// Static localization audit. It fails when a Chinese UI literal is introduced
// without a reviewed English entry, when an English value is empty or still
// contains Chinese, when placeholder names drift, or when the host page's
// embedded catalog drifts from the shared catalog.

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const RUNTIME_FILES = ['app.js', 'client.js', 'index.js', 'session-bodies.js', 'browser-cache.js']
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const sources = Object.fromEntries(RUNTIME_FILES.map(name => [name, read(name)]))
const EN = catalogs.en
const ZH = catalogs['zh-CN']

const placeholders = value => [...String(value).matchAll(/\{([A-Za-z0-9_.-]+)\}/g)].map(match => match[1]).sort()

function directTranslationKeys(file) {
  const source = sources[file]
  return extractStringTokens(source)
    .filter(token => /(?:SynapseI18n\.t|\bt)\(\s*$/.test(source.slice(Math.max(0, token.start - 48), token.start)))
    .map(token => token.value)
}

function embeddedClientCatalog() {
  const match = /const EN_CATALOG = Object\.freeze\(\{([\s\S]*?)\n    \}\)/.exec(sources['client.js'])
  assert.ok(match, 'client.js must expose its self-contained EN_CATALOG table')
  return vm.runInNewContext('({' + match[1] + '})')
}

// Canonical persisted/generated strings and internal diagnostics are not UI
// copy. Anything user-facing must instead exist in the shared English catalog.
const STORED_AND_INTERNAL = new Set([
  '\n——…（详情查看全文）',
  ' 分支',
  '工具调用',
  '未命名工作空间',
  '历史记录',
  '本轮执行失败',
  '本轮已取消',
  'Harness 运行失败',
  '未指定工作目录',
  '请求已中断',
  '\n——…（内容过长，其余请在 DSH 中查看）',
  '正文分页游标无效',
])
const APP_DYNAMIC_KEYS = new Set(['展开说明', '举例', '通俗易懂', '对比解释'])
const APP_NON_TRANSLATION_LITERALS = new Set(['简体中文', 'DSH 任务'])

test('every direct app/server translation key has a reviewed English value and matching placeholders', () => {
  for (const file of ['app.js', 'index.js', 'session-bodies.js']) {
    const keys = directTranslationKeys(file)
    if (file !== 'session-bodies.js') assert.ok(keys.length > 0, file + ' should use the shared runtime')
    for (const key of new Set(keys)) {
      const value = EN[key]
      assert.equal(typeof value, 'string', file + ': missing EN_CATALOG entry for ' + JSON.stringify(key))
      assert.notEqual(value.trim(), '', file + ': empty EN_CATALOG entry for ' + JSON.stringify(key))
      assert.doesNotMatch(value, HAN, file + ': English value contains Chinese for ' + JSON.stringify(key))
      assert.deepEqual(placeholders(value), placeholders(key), file + ': placeholder mismatch for ' + JSON.stringify(key))
    }
  }
  // Every English catalog value is non-empty, translated, and preserves the
  // source key's placeholder names (including semantic keys).
  for (const [key, value] of Object.entries(EN)) {
    assert.equal(typeof value, 'string', 'EN_CATALOG value must be a string: ' + JSON.stringify(key))
    assert.notEqual(value.trim(), '', 'EN_CATALOG value must not be empty: ' + JSON.stringify(key))
    assert.doesNotMatch(value, HAN, 'EN_CATALOG value still contains Chinese: ' + JSON.stringify(key))
    assert.deepEqual(placeholders(value), placeholders(key), 'EN_CATALOG placeholder mismatch: ' + JSON.stringify(key))
  }
})

test('no app UI Chinese literal bypasses the shared catalog', () => {
  const source = sources['app.js']
  const problems = []
  for (const token of extractStringTokens(source).filter(item => HAN.test(item.value))) {
    if (Object.hasOwn(EN, token.value) || Object.hasOwn(ZH, token.value)) continue
    if (APP_DYNAMIC_KEYS.has(token.value) || APP_NON_TRANSLATION_LITERALS.has(token.value)) continue
    problems.push('app.js:' + token.line + ' ' + JSON.stringify(token.value))
  }
  assert.deepEqual(problems, [], 'Chinese literals without a catalog entry:\n' + problems.join('\n'))

  // Dynamic quick-phrase defaults and every other Chinese literal outside a t()
  // call must be one of the documented non-translation or dynamically looked-up
  // values. This catches a raw hard-coded Chinese label even if the same text
  // happens to exist in the catalog.
  const unwrapped = extractStringTokens(source)
    .filter(token => HAN.test(token.value))
    .filter(token => !/(?:SynapseI18n\.t|\bt)\(\s*$/.test(source.slice(Math.max(0, token.start - 48), token.start)))
  for (const token of unwrapped) {
    const allowed = APP_DYNAMIC_KEYS.has(token.value) || APP_NON_TRANSLATION_LITERALS.has(token.value)
    assert.ok(allowed, 'app.js:' + token.line + ' hard-coded Chinese UI literal: ' + JSON.stringify(token.value))
  }
  // The dynamic quick-phrase defaults must each have reviewed English copy.
  for (const phrase of APP_DYNAMIC_KEYS) {
    assert.equal(typeof EN[phrase], 'string', 'missing English quick-phrase default: ' + phrase)
    assert.ok(EN[phrase].trim() !== '' && !HAN.test(EN[phrase]), 'untranslated quick-phrase default: ' + phrase)
  }
})

test('host-page client catalog covers every client Chinese literal and matches the shared catalog', () => {
  const clientCatalog = embeddedClientCatalog()
  const keys = Object.keys(clientCatalog)
  assert.ok(keys.length > 0)
  for (const [key, value] of Object.entries(clientCatalog)) {
    assert.equal(typeof value, 'string', 'client EN_CATALOG value must be a string: ' + key)
    assert.notEqual(value.trim(), '', 'client EN_CATALOG value must not be empty: ' + key)
    assert.doesNotMatch(value, HAN, 'client EN_CATALOG value still contains Chinese: ' + key)
    assert.deepEqual(placeholders(value), placeholders(key), 'client placeholder mismatch: ' + key)
    if (Object.hasOwn(EN, key)) assert.equal(value, EN[key], 'client copy drifted from shared catalog for: ' + key)
    else assert.ok(Object.hasOwn(EN, key), 'client catalog key missing from shared EN_CATALOG: ' + key)
  }
  const literals = extractStringTokens(sources['client.js']).filter(token => HAN.test(token.value))
  for (const token of literals) {
    assert.ok(Object.hasOwn(clientCatalog, token.value), 'client.js:' + token.line + ' Chinese literal missing from embedded EN_CATALOG: ' + JSON.stringify(token.value))
  }
  assert.equal(directTranslationKeys('client.js').filter(key => HAN.test(key)).every(key => Object.hasOwn(clientCatalog, key)), true)
})

test('server Chinese literals are catalog keys or allowlisted canonical/internal values', () => {
  for (const file of ['index.js', 'session-bodies.js', 'browser-cache.js']) {
    const source = sources[file]
    const problems = []
    for (const token of extractStringTokens(source).filter(item => HAN.test(item.value))) {
      const value = token.value
      if (Object.hasOwn(EN, value) || Object.hasOwn(ZH, value)) continue
      if (STORED_AND_INTERNAL.has(value)) continue
      if (file === 'index.js' && value.startsWith('synapse: ')) continue
      problems.push(file + ':' + token.line + ' ' + JSON.stringify(value))
    }
    assert.deepEqual(problems, [], file + ' has non-catalog Chinese literals outside the canonical allowlist:\n' + problems.join('\n'))
  }
  // browser-cache.js stays locale-agnostic so its bare-vm tests and pure cache
  // semantics never depend on i18n state.
  assert.doesNotMatch(sources['browser-cache.js'], /SynapseI18n|fromAcceptLanguage/)
})

test('shipped stylesheet and logo contain no hard-coded Chinese UI copy', () => {
  for (const name of ['styles.css', 'deepseek-mark.svg']) {
    assert.doesNotMatch(read(name), HAN, name + ' must not hard-code untranslated Chinese copy')
  }
})
