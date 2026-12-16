// Test-only lexical scanner for JavaScript source. It extracts quoted string
// values and template-literal chunks while skipping comments and regex
// literals, so localization audits do not depend on an external parser.
export function extractStringTokens(source) {
  const tokens = []
  let i = 0
  let line = 1

  const keywordsBeforeRegex = new Set([
    'return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in',
    'of', 'new', 'yield', 'await', 'else', 'do',
  ])
  const regexPrefixChars = new Set('([{=,:;!?&|+-*%^~<>'.split(''))

  function regexAllowed(previous) {
    if (previous === null) return true
    if (previous.kind === 'word') return keywordsBeforeRegex.has(previous.value)
    if (previous.kind === 'punct') return regexPrefixChars.has(previous.value)
    return false
  }

  function decodeEscape() {
    // Called with i pointing at the backslash.
    i += 1
    const escaped = source[i]
    if (escaped === undefined) return ''
    i += 1
    if (escaped === 'n') return '\n'
    if (escaped === 'r') return '\r'
    if (escaped === 't') return '\t'
    if (escaped === 'b') return '\b'
    if (escaped === 'f') return '\f'
    if (escaped === 'v') return '\v'
    if (escaped === '0') return '\0'
    if (escaped === '\n') { line += 1; return '' }
    if (escaped === 'u') {
      if (source[i] === '{') {
        const end = source.indexOf('}', i + 1)
        if (end > i) {
          const code = Number.parseInt(source.slice(i + 1, end), 16)
          i = end + 1
          if (Number.isFinite(code)) return String.fromCodePoint(code)
        }
        return ''
      }
      const hex = source.slice(i, i + 4)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) { i += 4; return String.fromCharCode(Number.parseInt(hex, 16)) }
      return ''
    }
    if (escaped === 'x') {
      const hex = source.slice(i, i + 2)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { i += 2; return String.fromCharCode(Number.parseInt(hex, 16)) }
      return ''
    }
    return escaped
  }

  function readQuoted(quote) {
    const start = i
    const startLine = line
    i += 1
    let value = ''
    while (i < source.length) {
      const c = source[i]
      if (c === '\\') { value += decodeEscape(); continue }
      if (c === '\n') { line += 1; i += 1; continue }
      if (c === quote) { i += 1; break }
      value += c
      i += 1
    }
    return { kind: 'string', value, line: startLine, start, end: i }
  }

  function readRegex() {
    i += 1
    let inClass = false
    while (i < source.length) {
      const c = source[i]
      if (c === '\\') { i += 2; continue }
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) { i += 1; break }
      else if (c === '\n') { line += 1; if (!inClass) break }
      i += 1
    }
    while (i < source.length && /[a-z]/i.test(source[i])) i += 1
  }

  function parseCode(stopAtBrace) {
    let previous = null
    let depth = 0
    while (i < source.length) {
      const c = source[i]
      if (c === '\n') { line += 1; i += 1; continue }
      if (/\s/.test(c)) { i += 1; continue }
      if (c === '/' && source[i + 1] === '/') {
        i += 2
        while (i < source.length && source[i] !== '\n') i += 1
        continue
      }
      if (c === '/' && source[i + 1] === '*') {
        i += 2
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
          if (source[i] === '\n') line += 1
          i += 1
        }
        i += 2
        continue
      }
      if (c === "'" || c === '"') {
        const token = readQuoted(c)
        tokens.push(token)
        previous = { kind: 'value' }
        continue
      }
      if (c === '`') {
        readTemplate()
        previous = { kind: 'value' }
        continue
      }
      if (c === '/' && regexAllowed(previous)) {
        readRegex()
        previous = { kind: 'value' }
        continue
      }
      if (/[A-Za-z_$]/.test(c)) {
        const start = i
        i += 1
        while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i += 1
        previous = { kind: 'word', value: source.slice(start, i) }
        continue
      }
      if (/[0-9]/.test(c)) {
        i += 1
        while (i < source.length && /[0-9A-Za-z_.]/.test(source[i])) i += 1
        previous = { kind: 'value' }
        continue
      }
      if (c === '{') { depth += 1; previous = { kind: 'punct', value: c }; i += 1; continue }
      if (c === '}') {
        if (depth === 0 && stopAtBrace) { i += 1; return }
        depth -= 1
        previous = { kind: 'punct', value: c }
        i += 1
        continue
      }
      previous = { kind: 'punct', value: c }
      i += 1
    }
  }

  function readTemplate() {
    i += 1 // opening backtick
    let chunk = ''
    let chunkLine = line
    let chunkStart = i
    while (i < source.length) {
      const c = source[i]
      if (c === '\\') {
        const before = i
        const decoded = decodeEscape()
        if (source[before + 1] === '\n') chunkLine = line
        chunk += decoded
        continue
      }
      if (c === '`') {
        if (chunk !== '') tokens.push({ kind: 'template', value: chunk, line: chunkLine, start: chunkStart, end: i })
        i += 1
        return
      }
      if (c === '$' && source[i + 1] === '{') {
        if (chunk !== '') tokens.push({ kind: 'template', value: chunk, line: chunkLine, start: chunkStart, end: i })
        i += 2
        parseCode(true)
        chunk = ''
        chunkStart = i
        chunkLine = line
        continue
      }
      if (c === '\n') line += 1
      chunk += c
      i += 1
    }
    if (chunk !== '') tokens.push({ kind: 'template', value: chunk, line: chunkLine, start: chunkStart, end: i })
  }

  parseCode(false)
  return tokens
}
