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
  // A few semantic keys disambiguate identical Chinese copy that needs
  // different English wording (a noun tag versus an action, for example).
  const ZH_CN_CATALOG = Object.freeze({
    'action.follow_up': '追问',
    'sidebar.sessions': '会话',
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
    '快捷追问词': 'Quick follow-up phrases',
    '操作与快捷键': 'Controls and shortcuts',
    'action.follow_up': 'Follow up',
    'sidebar.sessions': 'Sessions',
    '展开说明': 'Explain more',
    '举例': 'Give an example',
    '通俗易懂': 'In simple terms',
    '对比解释': 'Compare options',
    '请求失败': 'Request failed.',
    '请从 DSH 页面打开 Synapse 后再操作会话': 'Open Synapse from within DSH to work with sessions.',
    'DSH 未在规定时间内响应': 'DSH did not respond in time.',
    '会话编号过长': 'Session ID is too long.',
    '在 DSH 中归档「{title}」及其分支？DSH 侧会话也会被归档。': 'Archive "{title}" and its branches in DSH? The DSH session will be archived too.',
    '归档失败': 'Archive failed.',
    '归档画布中的「{title}」及其分支？DSH 原会话会保留，可在 DSH 内继续查看。': 'Archive "{title}" and its branches from the canvas? The original DSH sessions will be kept and remain available in DSH.',
    '该节点没有关联的 DSH 会话': 'This node is not linked to a DSH session.',
    '该会话正在回复，请稍后再发送': 'This session is still replying. Try again in a moment.',
    '来源会话不存在': 'Source session not found.',
    '等待用户提问': 'Waiting for your question',
    '工具调用记录': 'Tool call log',
    'DSH 会话': 'DSH session',
    'DSH 分支': 'DSH branch',
    '追问': 'Follow-up',
    '添加追问': 'Add follow-up',
    '展开后续对话': 'Expand follow-up conversations',
    '折叠后续对话': 'Collapse follow-up conversations',
    '在新对话中分支': 'Branch into a new conversation',
    '等待助手回复': 'Waiting for the assistant to reply…',
    '本轮未完成': 'This turn did not finish',
    '点击卡片查看完整回答': 'Click the card to view the full answer',
    '正在回复': 'Replying…',
    '第 {turn} 轮': 'Turn {turn}',
    '失败': 'Failed',
    '工具 {count}': 'Tools: {count}',
    '本轮失败：{error}': 'Turn failed: {error}',
    '拖动 {question}': 'Drag {question}',
    '拖动卡片': 'Drag card',
    '单击阅读 · 拖动移动 · 双击查看完整会话：{question}': 'Click to read · Drag to move · Double-click to view the full conversation: {question}',
    '详情': 'Details',
    '查看完整会话': 'View full conversation',
    '在 DSH 中打开': 'Open in DSH',
    '归档此会话': 'Archive this session',
    '归档': 'Archive',
    '发送': 'Send',
    '快捷词 {number}': 'Quick phrase {number}',
    '删除 {phrase}': 'Delete {phrase}',
    '删除': 'Delete',
    '编辑快捷词': 'Edit quick phrases',
    '添加快捷词': 'Add quick phrase',
    '完成': 'Done',
    '常用补充词': 'Quick follow-up phrases',
    '管理快捷词': 'Manage quick phrases',
    '追问内容不能超过 4000 个字符': 'Follow-up text cannot exceed 4,000 characters.',
    '这个快捷词已经存在': 'This quick phrase already exists.',
    '最多保留 {max} 个快捷词': 'You can keep up to {max} quick phrases.',
    '暂无可选项': 'No options available',
    '{label}：{text}': '{label}: {text}',
    '{label}：{option}': '{label}: {option}',
    '自动整理卡片': 'Auto-arrange cards',
    '快捷键帮助': 'Shortcut help',
    '恢复 100%': 'Reset to 100%',
    '适配当前范围': 'Fit current scope',
    '适配选中卡片': 'Fit selected card',
    '缩放与适配': 'Zoom and fit',
    '更多画布操作': 'More canvas actions',
    '滚轮操作': 'Wheel behavior',
    '卡片正文保持原生滚动；Ctrl / ⌘ + 滚轮缩放': 'Card content keeps native scrolling; Ctrl / ⌘ + wheel zooms',
    '平移画布': 'Pan canvas',
    '直接缩放': 'Zoom directly',
    '画布缩放速度': 'Zoom speed',
    '调整滚轮放大、缩小的幅度': 'Adjust how much the wheel zooms in or out',
    '慢': 'Slow',
    '标准': 'Standard',
    '快': 'Fast',
    '发送快捷键': 'Send shortcut',
    'Enter 换行，或 Shift + Enter 换行': 'Enter inserts a newline, or Shift + Enter when Enter is set to send.',
    '阅读字号': 'Reading size',
    '用于详情和右侧阅读面板': 'Used in the details view and the reading panel on the right',
    '大': 'Large',
    '主题': 'Theme',
    '选择地图的显示外观': 'Choose how the map looks',
    '跟随 DSH': 'Follow DSH',
    '浅色': 'Light',
    '深色': 'Dark',
    '浅绿': 'Pastel green',
    '浅粉': 'Pastel pink',
    '浅蓝': 'Pastel blue',
    '最多 {max} 个，每个 {maxLength} 字。编辑后即时保存。': 'Up to {max} phrases, {maxLength} characters each. Edits are saved immediately.',
    '关于 Synapse': 'About Synapse',
    '正在读取已加载版本…': 'Loading version info…',
    '已加载版本 {version} · 构建 {build}': 'Loaded version {version} · build {build}',
    '未标记': 'untagged',
    '已加载版本暂不可用': 'Loaded version unavailable',
    '已加载版本暂不可用，请重启 DSH 后重试': 'Loaded version unavailable. Restart DSH and try again.',
    '恢复操作偏好、外观和快捷词': 'Restore preferences, appearance, and quick phrases',
    '快捷词不能为空，请使用删除按钮移除': 'A quick phrase cannot be empty. Use the delete button to remove it.',
    '一颗 Star，一份支持': 'A Star Goes a Long Way',
    '如果 Synapse 对你有帮助，': 'If Synapse has been helpful,',
    '欢迎在 GitHub 点一颗 Star。': 'consider giving it a star on GitHub.',
    '大家的 Star 对我真的很有帮助😭~谢谢你们的支持！！！': 'Every star truly helps me 😭 Thank you all so much for your support!!!',
    '去 GitHub 给 Synapse 点 Star（新窗口）': 'Star Synapse on GitHub (opens in a new tab)',
    '去点 Star': 'Star on GitHub',
    '先体验': 'Try it first',
    '新会话': 'New session',
    '输入第一条消息': 'Type your first message',
    '新的追问': 'New follow-up',
    '新的分支': 'New branch',
    '输入追问': 'Type a follow-up',
    '输入这个分支的新问题': 'Type a new question for this branch',
    '基于所选内容创建追问': 'Create a follow-up from the selected text',
    '基于所选内容追问': 'Follow up on the selected text',
    '{count} 张卡片': 'Cards: {count}',
    '{count} 条正文': 'Messages: {count}',
    '正在加载此区域 · {detail}': 'Loading this area · {detail}',
    '部分正文暂未加载，当前显示预览': 'Some content could not be loaded; showing previews.',
    '当前区域显示 {count} 张卡片，请放大查看': 'Showing {count} of the cards in this area. Zoom in to see the rest.',
    '概览模式 · 点击卡片查看完整回答': 'Overview mode · Click a card to view the full answer',
    '地图显示范围': 'Map scope',
    '全工作区': 'Entire workspace',
    '聚焦会话': 'Focus session',
    '只显示选中会话及其派生分支': 'Show only the selected session and its derived branches',
    '画布工具': 'Canvas tools',
    '选择与阅读': 'Select and read',
    '选择与阅读（V）': 'Select and read (V)',
    '平移画布（H）': 'Pan canvas (H)',
    '定位与缩放': 'Locate and zoom',
    '居中选中卡片或当前会话（F）': 'Center the selected card or current session (F)',
    '定位选中卡片或当前会话': 'Locate the selected card or current session',
    '缩小': 'Zoom out',
    '缩小（−）': 'Zoom out (−)',
    '放大': 'Zoom in',
    '放大（+）': 'Zoom in (+)',
    '缩放 {zoom}，打开缩放与适配菜单': 'Zoom {zoom}, open zoom and fit menu',
    '会话地图，按问号查看快捷键': 'Session map. Press ? for shortcut help.',
    '重试': 'Retry',
    '当前工作目录还没有 DSH 对话。': 'This working directory has no DSH conversations yet.',
    '点击新会话，在画布中输入第一条消息。': 'Click New session, then type your first message on the canvas.',
    '新建会话': 'New session',
    '聚焦：{title}': 'Focus: {title}',
    '含派生分支': 'Includes derived branches',
    '该会话及其分支还没有可显示的对话。': 'No conversations to show for this session or its branches yet.',
    '当前显示预览。': 'Showing a preview.',
    '重新加载正文': 'Reload content',
    '正在加载正文，当前显示预览。': 'Loading content. Showing a preview for now.',
    '内容较长，已显示部分正文或工具记录。请在 DSH 中查看完整内容。': 'This content is long, so only part of the text or tool log is shown. View the full content in DSH.',
    '你': 'You',
    '错误': 'Error',
    '记录': 'Log',
    '从此回答创建分支': 'Create a branch from this answer',
    '分支': 'Branch',
    '收起过程记录': 'Hide process log',
    '展开过程记录': 'Show process log',
    '收起': 'Collapse',
    '展开': 'Expand',
    '等待结果': 'Waiting for result',
    '工具内容已截断，请在 DSH 中查看完整记录。': 'Tool content was truncated. View the full record in DSH.',
    '过程记录': 'Process log',
    '工具结果': 'Tool result',
    '继续追问': 'Follow up',
    '创建分支': 'Create branch',
    '卡片详情': 'Card details',
    '关闭卡片详情': 'Close card details',
    '会话历史翻页': 'Session history pages',
    '上一页': 'Previous page',
    '下一页': 'Next page',
    '暂无消息': 'No messages yet',
    '{start}–{end} / {total} 条消息': 'Messages {start}–{end} of {total}',
    '会话': 'Session',
    '在原生对话中打开此会话': 'Open this session in native chat',
    '基于最新回答创建分支': 'Create a branch from the latest answer',
    '返回画布': 'Back to canvas',
    '等待这条会话的第一条消息。': 'Waiting for the first message in this session.',
    '继续当前会话': 'Continue this session',
    '继续当前会话…': 'Continue this session…',
    '等待回复': 'Waiting for reply',
    '会话地图视图': 'Session map views',
    '地图': 'Map',
    '展开侧边栏': 'Expand sidebar',
    '收起侧边栏': 'Collapse sidebar',
    '工作区': 'Workspace',
    '选择工作区': 'Select workspace',
    '暂未同步会话': 'No sessions synced yet',
    '选择阅读 / 持续平移模式': 'Select and read / persistent pan mode',
    'Space + 左键拖动': 'Space + left-drag',
    '临时平移画布': 'Temporarily pan the canvas',
    '中键拖动 / 空白处拖动': 'Middle-drag / drag empty space',
    '滚轮 / Shift + 滚轮': 'Wheel / Shift + wheel',
    '纵向 / 横向平移（默认）': 'Pan vertically / horizontally (default)',
    'Ctrl / ⌘ + 滚轮': 'Ctrl / ⌘ + wheel',
    '以鼠标位置缩放；触控板捏合也可缩放': 'Zoom at the pointer; trackpad pinch also zooms',
    '标题拖动 / 标题双击': 'Drag title / double-click title',
    '移动卡片 / 打开完整会话': 'Move card / open full conversation',
    '中心缩放 / 恢复 100%': 'Zoom at center / reset to 100%',
    '居中选中卡片或当前会话末轮，保持缩放': 'Center the selected card or the current session\'s latest turn, keeping zoom',
    '取消手势 → 关闭菜单或弹窗 → 输入框失焦 → 关闭阅读面板': 'Cancel gesture → close menu or dialog → blur input → close reading panel',
    '发送消息（默认 Enter 换行）': 'Send message (Enter inserts a newline by default)',
    '打开此快捷键帮助': 'Open shortcut help',
    '关闭快捷键帮助': 'Close shortcut help',
    '地图快捷键仅在地图获得焦点时生效。正文可拖选文字、双击选词；单击卡片打开阅读面板。滚轮和发送方式可在设置中调整。离开地图请点击顶部「对话」。': 'Map shortcuts work only while the map has focus. In message content, drag to select text or double-click to select a word; click a card to open the reading panel. Adjust wheel behavior and the send shortcut in Settings. To leave the map, click "Dialogue" at the top.',
    '请先完成或取消正在编辑的追问或分支': 'Finish or cancel the follow-up or branch you are editing first.',
    '请等待这张卡片的最终回答后再创建分支': 'Wait for this card\'s final answer before creating a branch.',
    '自动刷新失败：{error}': 'Auto-refresh failed: {error}',
    '非线性工作台': 'Non-linear workspace',
    '界面语言': 'Interface language',
    '更改立即生效，仅保存在本机': 'Changes take effect immediately and are saved on this device only.',
    '跟随浏览器': 'Follow browser',
    '视图切换': 'View switcher',
    '拖动位置': 'Drag to move',
    '拖动位置（双击复位，方向键微调）': 'Drag to move (double-click to reset, arrow keys to nudge)',
    '对话': 'Dialogue',
    '会话地图': 'Session Map',
    '关联的 DSH 会话已不可用': 'The linked DSH session is no longer available.',
    '未分组': 'Ungrouped',
    'DSH 未接受这条消息': 'DSH did not accept this message.',
    '单条会话信息过大': 'A session\'s metadata is too large to sync.',
    '会话同步失败（HTTP {status}）': 'Session sync failed (HTTP {status})',
    '会话同步已中断': 'Session sync was interrupted.',
    '当前 DSH 版本不支持归档接口': 'This version of DSH does not support archiving.',
    'DSH 归档失败：{error}': 'Failed to archive in DSH: {error}',
    'DSH 分支创建失败，请确认源会话已经完成当前轮次': 'Could not create a DSH branch. Make sure the source session has finished its current turn.',
    '消息不能为空': 'Message cannot be empty.',
    'DSH 消息发送失败': 'DSH could not send the message.',
    'DSH 会话创建失败，请先在 DSH 选择工作目录': 'Could not create a DSH session. Select a working directory in DSH first.',
    '工具调用': 'Tool call',
    '本轮执行失败': 'This turn failed.',
    '本轮已取消': 'This turn was canceled.',
    'Harness 运行失败': 'Harness run failed.',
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
    'DSH 任务': 'DSH tasks',
    '正在加载此区域 · {count} 张卡片': 'Loading this area · Cards: {count}',
    '正在加载此区域 · {count} 条正文': 'Loading this area · Messages: {count}',
    '缩放 {percent}，打开缩放与适配菜单': 'Zoom {percent}, open zoom and fit menu',
    '自动刷新失败：{message}': 'Auto-refresh failed: {message}',
    '适配当前范围 / 适配选中卡片': 'Fit current scope / Fit selected card',
    '{label}：{value}': '{label}: {value}',
    '最多保留 {count} 个快捷词': 'You can keep up to {count} quick phrases.',
    '最多 {count} 个，每个 {length} 字。编辑后即时保存。': 'Up to {count} phrases, {length} characters each. Edits are saved immediately.',
    '如果 Synapse 对你有帮助，<br>欢迎在 GitHub 点一颗 Star。': 'If Synapse has been helpful,<br>consider giving it a star on GitHub.',
    '会话日志超出读取上限（{kind}），请在 DSH 中查看全文': 'Session log exceeds the read limit ({kind}); view the full text in DSH.',
    '压缩文件': 'compressed file',
    '解压窗口': 'decompression window',
    '单帧解压': 'single-frame decompression',
    '解压容量': 'decompression capacity',
    '总解压': 'total decompressed size',
    '并发读取': 'concurrent reads',
    '单行内容': 'single line',
    '所选正文容量': 'selected body size',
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
