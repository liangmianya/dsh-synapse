// An opt-in panel outside #app: streaming canvas renders cannot reset its form.
;(() => {
  const labels = { requirement: '需求理解', fact: '事实或依据', tool: '工具调用', reasoning: '推理或决策', format: '输出格式', other: '其他' }
  const statuses = { draft: '待确认', confirmed: '已确认', dismissed: '已撤销' }
  const actions = { proposal: '请模型提出规则', correction: '告知模型并纠正', retest: '发起回归验证' }
  const internalTools = new Set(['ask_user_question', 'todo_write', 'present'])
  const webTools = new Set(['web_search', 'web_fetch'])
  const mcpTools = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
  const localTools = new Set(['bash', 'pwsh', 'read', 'read_image', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'str_replace_editor', 'run_code'])
  function toolKind(name) {
    if (typeof name !== 'string') return { group: 'unknown', label: '类型待识别' }
    if (/^mcp__.+__.+$/.test(name) || mcpTools.has(name)) return { group: 'external', label: 'MCP 连接' }
    if (webTools.has(name)) return { group: 'external', label: '联网工具' }
    if (internalTools.has(name)) return { group: 'internal', label: '内部交互与编排' }
    if (localTools.has(name)) return { group: 'local', label: '本地文件或代码执行' }
    return { group: 'unknown', label: '类型待识别' }
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
  let adapter, dialog, view, timer, busy = false
  const query = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== null && value !== undefined)).toString()
  const request = (path, method, data) => adapter.api(`/synapse/api/reviews${path}`, method ? { method, body: JSON.stringify(data) } : {})
  const button = (action, label, extra = '') => `<button type="button" data-review="${action}" ${extra}>${label}</button>`
  const field = (name, label, value, required = false, max = 4000) => `<label class="review-field">${label}<textarea name="${name}" maxlength="${max}" ${required ? 'required' : ''}>${escape(value)}</textarea></label>`
  const chineseViews = new Map()
  const chineseKey = (threadId, sourceSeq) => `${threadId}:${sourceSeq}`
  function trimChineseViews() {
    for (const [key, value] of chineseViews) {
      if (chineseViews.size <= 64) break
      if (!value.reading && !value.busy) chineseViews.delete(key)
    }
  }

  function reasoningView(threadId, message) {
    const original = `<pre>${escape(message.reasoning)}</pre>`
    if (!adapter || !Number.isSafeInteger(message.sourceSeq)) return { html: original, canReview: true }
    const key = chineseKey(threadId, message.sourceSeq)
    let saved = chineseViews.get(key)
    if (!saved) {
      saved = { reading: true, busy: false, available: true, mode: 'zh', expanded: false }
      chineseViews.set(key, saved)
      void request(`/reasoning-zh?${query({ threadId, sourceSeq: message.sourceSeq })}`).then(value => {
        Object.assign(saved, value)
      }).catch(() => { saved.error = '已保存的中文解读暂不可读，可点击重试。' }).finally(() => {
        saved.reading = false; trimChineseViews(); adapter.repaint?.()
      })
    }
    const attrs = `data-thread="${escape(threadId)}" data-seq="${message.sourceSeq}"`
    if (saved.result && saved.mode === 'zh') return { canReview: false, html: `<div class="reasoning-chinese"><strong>中文简要总结</strong><p class="reasoning-summary">${escape(saved.result.summary)}</p><button type="button" data-action="reasoning-translation" ${attrs}>${saved.expanded ? '收起' : '展开'}中文译文</button>${saved.expanded ? `<pre>${escape(saved.result.translation)}</pre>` : ''}<p class="trace-note">总结与译文由模型辅助生成，仅供理解；质检以原文为准。${saved.result.partial ? '来源记录可能不完整。' : ''}</p><button type="button" data-action="reasoning-original" ${attrs}>查看原文并标错</button></div>` }
    const controls = saved.result ? `<button type="button" data-action="reasoning-original" ${attrs}>查看中文总结与译文</button>`
      : `<button type="button" data-action="reasoning-zh" ${attrs} ${saved.reading || saved.busy || !saved.available ? 'disabled' : ''}>${saved.reading ? '正在读取中文解读' : saved.busy ? '正在生成中文总结与译文…' : '生成中文总结与译文'}</button><p class="trace-note">${saved.available ? '点击后使用原会话模型生成，会使用模型额度；已生成内容会复用。' : '中文解读接口尚未加载，请完全退出并重开 DSH。'}</p>`
    return { html: `${original}<div class="reasoning-language-actions">${controls}${saved.error ? `<p class="review-error" role="alert">${escape(saved.error)}</p>` : ''}</div>`, canReview: true }
  }

  async function translateReasoning(threadId, sourceSeq) {
    const saved = chineseViews.get(chineseKey(threadId, sourceSeq))
    if (!saved || saved.reading || saved.busy) return
    saved.busy = true; saved.error = ''; adapter.repaint?.()
    try {
      Object.assign(saved, await request('/reasoning-zh', 'POST', { threadId, sourceSeq }))
      saved.mode = 'zh'
    } catch (error) { saved.error = error.message }
    finally { saved.busy = false; trimChineseViews(); adapter.repaint?.() }
  }

  function toggleReasoningChinese(threadId, sourceSeq, translation) {
    const saved = chineseViews.get(chineseKey(threadId, sourceSeq))
    if (!saved?.result) return
    if (translation) saved.expanded = !saved.expanded
    else saved.mode = saved.mode === 'zh' ? 'original' : 'zh'
    adapter.repaint?.()
  }

  async function currentContext() {
    const context = adapter.context()
    if (!context.workspaceId && context.cwd) {
      const { workspaces } = await adapter.api('/synapse/api/workspaces')
      context.workspaceId = workspaces.find(item => item.cwd === context.cwd)?.id
    }
    return context
  }

  function shell() {
    if (dialog?.isConnected) return
    dialog = document.createElement('dialog')
    dialog.className = 'review-dialog'
    dialog.setAttribute('aria-labelledby', 'review-heading')
    dialog.addEventListener('keydown', event => event.stopPropagation())
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
    dialog.addEventListener('close', () => { clearTimeout(timer); dialog.remove(); view = null })
    dialog.addEventListener('input', event => {
      if (event.target.name && view?.form) view.form[event.target.name] = event.target.value
    })
    dialog.addEventListener('change', event => {
      if (event.target.name === 'applyRules') {
        const input = event.target
        if (busy) { input.checked = view.memory.enabled; return }
        const enabled = input.checked
        input.disabled = true
        void act(async () => {
          try {
            view.memory = (await request('/memory', 'PATCH', { workspaceId: view.context.workspaceId, enabled })).memory
            render()
          } catch (error) { input.checked = view.memory.enabled; input.disabled = false; throw error }
        })
      }
      if (event.target.name === 'target') void act(async () => {
        const target = event.target.value
        const source = (await request(`/source?${query({ threadId: view.source.threadId, sourceSeq: view.source.sourceSeq, callId: target.startsWith('tool:') ? target.slice(5) : null, sourcePart: target === 'reasoning' ? 'reasoning' : 'answer' })}`)).source
        view.source = source
        view.form.quote = source.text.slice(0, 8000)
        view.form.category = source.sourcePart === 'reasoning' ? 'reasoning' : source.callId ? toolKind(source.tools.find(tool => tool.callId === source.callId)?.name).group === 'internal' ? 'other' : 'tool' : 'requirement'
        render()
      })
    })
    dialog.addEventListener('click', event => {
      const target = event.target.closest('[data-review]')
      if (!target || busy) return
      void act(() => handle(target.dataset.review, target.dataset.id))
    })
    dialog.addEventListener('submit', event => {
      event.preventDefault()
      if (!busy) void act(save)
    })
    document.body.append(dialog)
    dialog.showModal()
  }

  async function act(work) {
    busy = true
    dialog?.setAttribute('aria-busy', 'true')
    try { await work() }
    catch (error) {
      if (dialog?.isConnected) {
        const node = dialog.querySelector('[data-review-error]')
        if (node) node.textContent = error.message
      }
    } finally { busy = false; dialog?.removeAttribute('aria-busy') }
  }

  function render() {
    clearTimeout(timer)
    const heading = view.mode === 'list' ? '错误集' : view.mode === 'run' ? '验证与改进记录' : view.item ? '审查错误记录' : '标记错误'
    let content = ''
    if (view.mode === 'list') {
      const counts = view.items.filter(item => item.status === 'confirmed').length
      const memory = view.memory ?? { enabled: false, available: false }
      content = `<p class="review-intro">${view.items.length} 条记录 · ${counts} 条已确认。错误集保留原文、原因和防错规则。</p>
        <label class="review-opt-in"><input type="checkbox" name="applyRules" ${memory.enabled ? 'checked' : ''} ${memory.available ? '' : 'disabled'}>长期记住本工作区的防错规则</label>
        <p class="review-muted">${memory.available ? '设置保存在本机，刷新或重启后仍生效。原生“对话”和“会话地图”均会自动带入已确认、已启用的适用规则。' : '长期记忆接口尚未加载，请完全退出并重新打开 DSH；原有错误记录仍保留。'}</p>
        <p class="review-muted">跨会话使用的规则请选择“当前工作区”；“仅来源会话”的规则仍限原会话。可随时停用，不代表模型已永久学会。</p>
        <div class="review-list">${view.items.length ? view.items.map(item => `<button type="button" class="review-row" data-review="edit" data-id="${item.id}"><div><span class="review-tag ${item.status}">${statuses[item.status]}</span><span class="review-muted">${labels[item.category]} · ${item.scope === 'workspace' ? '本工作区' : '来源会话'}${item.enabled ? ' · 规则已启用' : ''}</span></div><strong>${escape(item.issue)}</strong><p>${escape(item.quote.slice(0, 160))}</p></button>`).join('') : '<div class="review-empty">还没有质检记录。打开一张回答卡片，点击“标错”即可开始。</div>'}</div>
        <footer>${button('export', '导出错误集 JSON')}${button('close', '返回地图')}</footer>`
    } else if (view.mode === 'edit') {
      const item = view.item
      const source = view.source
      content = `<p class="review-intro">标注具体错误并写明依据。确认后的规则仍需主动启用。</p>
        ${source.partial ? '<p class="review-warning">当前原文或工具记录不完整，请先核对 DSH 中的完整内容，再决定是否确认。</p>' : ''}
        <details class="review-evidence"><summary>原始任务与记录${source.sourcePart === 'reasoning' ? ' · 模型返回的推理文本' : ''}</summary><strong>${escape(source.question)}</strong><pre>${escape(source.text)}</pre></details>
        <form data-review-form>
          ${!item && (source.tools?.length || source.hasReasoning) ? `<label class="review-field">标注对象<select name="target"><option value="">回答正文</option>${source.hasReasoning ? `<option value="reasoning" ${source.sourcePart === 'reasoning' ? 'selected' : ''}>推理过程（模型返回）</option>` : ''}${(source.tools ?? []).map(tool => `<option value="tool:${escape(tool.callId)}" ${tool.callId === source.callId ? 'selected' : ''}>${toolKind(tool.name).label}：${escape(tool.name)}</option>`).join('')}</select></label>` : ''}
          ${field('quote', '错误片段（保留原文字样）', view.form.quote, true, 8000)}
          <div class="review-columns"><label class="review-field">错误类型<select name="category">${Object.entries(labels).map(([key, label]) => `<option value="${key}" ${view.form.category === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="review-field">规则适用范围<select name="scope"><option value="session" ${view.form.scope === 'session' ? 'selected' : ''}>仅来源会话</option><option value="workspace" ${view.form.scope === 'workspace' ? 'selected' : ''}>当前工作区</option></select></label></div>
          ${field('issue', '哪里错了', view.form.issue, true, 1000)}
          ${field('reason', '原因与依据（推测请注明）', view.form.reason)}
          ${field('expected', '正确行为 / 验收标准', view.form.expected)}
          ${field('prevention', '以后如何避免（写明适用条件）', view.form.prevention)}
          <footer><button type="submit" class="review-primary">保存${item ? '修改' : '到错误集'}</button>${button('list', '返回错误集')}</footer>
        </form>
        ${item ? `<div class="review-stage"><span class="review-tag ${item.status}">${statuses[item.status]}</span><span>规则版本 ${item.revision}</span><span>${item.enabled ? '已启用' : '未启用'}</span></div>
          <div class="review-actions">${button('confirm', '确认错误', item.status === 'confirmed' ? 'disabled' : '')}${button('enable', item.enabled ? '停用规则' : '启用防错规则', item.status !== 'confirmed' ? 'disabled' : '')}${button('dismiss', '撤销判定')}${button('proposal', '请模型提出规则')}${button('correction', '告知模型并纠正', item.status !== 'confirmed' ? 'disabled' : '')}${button('retest', '发起回归验证', item.status !== 'confirmed' ? 'disabled' : '')}</div>
          <p class="review-muted">发送前会显示完整内容。纠正在新分支进行；规则建议和验证使用独立会话。修改记录后需重新确认。</p>
          ${(item.runs ?? []).length ? `<h3>运行记录</h3>${item.runs.map(run => `<p>${button('run', `${actions[run.action]} · v${run.revision} · ${run.status === 'accepted' ? 'DSH 已接受' : run.status === 'unknown' ? '发送状态待核对' : '已准备'}`, `data-id="${run.id}"`)}</p>`).join('')}` : ''}
          ${item.checks.length ? `<h3>人工验证</h3>${item.checks.map(check => `<div class="review-check"><strong>v${check.ruleRevision} · ${{ passed: '通过', failed: '未通过', uncertain: '待核实' }[check.verdict]}</strong><p>${escape(check.note)}</p><small>${escape(check.testQuestion)}</small></div>`).join('')}` : ''}` : ''}`
      if (item) view.form.quote = item.quote
    } else if (view.mode === 'preview') {
      content = `<p class="review-intro">${actions[view.action]} · 规则版本 ${view.item.revision}</p>
        ${view.action === 'retest' ? `<label class="review-field">验证问题（可替换为新案例）<textarea name="testQuestion" maxlength="16000">${escape(view.form.testQuestion)}</textarea></label>${button('refresh-preview', '更新发送预览')}<p class="review-muted">这是单轮验证，不会恢复原任务的文件、工具副作用或完整历史。开启长期记忆时，本工作区其他适用规则也会生效。</p>` : ''}
        <pre class="review-prompt">${escape(view.prompt)}</pre><footer>${button('send', '确认内容并发送', 'class="review-primary"')}${button('back', '返回修改')}</footer>`
    } else if (view.mode === 'run') {
      const output = view.output
      content = `<p class="review-intro">${actions[view.run.action]} · 规则版本 ${view.run.revision}</p>
        <p class="review-muted">${view.run.status === 'accepted' ? 'DSH 已接受请求。下方仅显示实际返回结果。' : '尚未确认发送成功，请在 DSH 核对会话；不会自动重复发送。'}</p>
        <div class="review-columns"><section><h3>原始问题 / 输出</h3><p>${escape(view.item.question)}</p><pre>${escape(view.item.original)}</pre></section><section><h3>${view.run.action === 'proposal' ? '模型建议（待审核）' : '新结果'}</h3><p>${escape(view.run.testQuestion)}</p><pre>${escape(output?.text ?? '等待返回；可以稍后从运行记录重新打开。')}</pre>${output?.partial ? '<p class="review-warning">结果已截断，请在 DSH 查看全文。</p>' : ''}</section></div>
        ${view.run.action === 'proposal' && output ? button('use-proposal', '将建议填入草稿（需重新确认）') : ''}
        ${view.run.action === 'retest' && output ? `<label class="review-field">人工验证结论<select name="verdict">${Object.entries({ uncertain: '待核实', passed: '通过', failed: '未通过' }).map(([key, label]) => `<option value="${key}" ${view.form.verdict === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${field('note', '验证依据', view.form.note, true)}${button('check', '保存验证结论', view.run.revision !== view.item.revision ? 'disabled title="规则已变化，请重新验证"' : '')}` : ''}
        <footer>${button('refresh-result', '刷新结果')}${button('open-session', '在 DSH 查看')}${button('back', '返回记录')}</footer>`
    }
    dialog.innerHTML = `<header class="review-header"><div><span class="review-kicker">SYNAPSE / HUMAN REVIEW</span><h2 id="review-heading">${heading}</h2></div>${button('close', '关闭', 'aria-label="关闭质检面板"')}</header><div class="review-content">${content}</div><p class="review-error" data-review-error role="alert"></p>`
    if (view.mode === 'edit' && view.item) dialog.querySelector('[name="quote"]').readOnly = true
  }

  async function list() {
    const context = view?.context ?? adapter.context()
    if (!context.workspaceId) throw new Error('请先打开一个有会话的工作区')
    const saved = await request(`?${query({ workspaceId: context.workspaceId })}`)
    view = { mode: 'list', context, items: saved.reviews, memory: saved.memory }
    render()
  }

  function edit(item) {
    view = { mode: 'edit', context: view.context, item,
      source: { text: item.original, question: item.question, partial: item.partial, sourcePart: item.sourcePart }, form: { ...item } }
    render()
  }

  async function save() {
    const form = dialog.querySelector('[data-review-form]')
    if (!form.reportValidity()) return
    const values = Object.fromEntries(new FormData(form))
    Object.assign(view.form, values)
    const item = view.item
    const input = item ? { ...values, revision: item.revision, status: 'draft', enabled: false }
      : { ...values, threadId: view.source.threadId, sourceSeq: view.source.sourceSeq, callId: view.source.callId, sourcePart: view.source.sourcePart }
    const saved = (await request(item ? `/${item.id}` : '', item ? 'PATCH' : 'POST', input)).review
    edit(saved)
  }

  async function fresh() {
    const items = (await request(`?${query({ workspaceId: view.context.workspaceId })}`)).reviews
    const item = items.find(item => item.id === view.item.id)
    if (!item) throw new Error('记录不存在')
    return item
  }

  async function preview(action) {
    const item = view.item
    if (view.mode === 'edit') {
      const current = Object.fromEntries(new FormData(dialog.querySelector('form')))
      if (['issue', 'reason', 'expected', 'prevention', 'scope', 'category'].some(key => current[key] !== item[key])) throw new Error('请先保存当前修改，再执行操作')
    }
    const testQuestion = view.mode === 'preview' ? view.form.testQuestion : item.question
    const { text } = await request(`/${item.id}/prompt`, 'POST', { revision: item.revision, action, testQuestion })
    view = { ...view, mode: 'preview', action, prompt: text, previewQuestion: testQuestion, form: { testQuestion } }
    render()
  }

  async function refreshResult() {
    const owner = view
    const output = await request(`/result?${query({ reviewId: view.item.id, runId: view.run.id })}`)
    if (view !== owner || !dialog?.isConnected) return
    if (!output.pending) { view.output = output; render() }
    else {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (view === owner && dialog?.isConnected) void refreshResult().catch(error => {
          const node = dialog?.querySelector('[data-review-error]')
          if (node) node.textContent = `${error.message}。可稍后刷新结果。`
        })
      }, 1800)
    }
  }

  async function handle(action, id) {
    if (action === 'close') { dialog.close(); return }
    if (action === 'list') return list()
    if (action === 'edit') return edit(view.items.find(item => item.id === id))
    if (action === 'back') return edit(await fresh())
    if (action === 'export') {
      const items = (await request(`?${query({ workspaceId: view.context.workspaceId })}`)).reviews
      const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), reviews: items }, null, 2)], { type: 'application/json' }))
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'synapse-errors.json'; anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      return
    }
    if (['confirm', 'enable', 'dismiss'].includes(action)) {
      const form = Object.fromEntries(new FormData(dialog.querySelector('form')))
      if (['issue', 'reason', 'expected', 'prevention', 'scope', 'category'].some(key => form[key] !== view.item[key])) throw new Error('请先保存修改')
      const patch = action === 'confirm' ? { status: 'confirmed' } : action === 'dismiss' ? { status: 'dismissed', enabled: false } : { enabled: !view.item.enabled }
      return edit((await request(`/${view.item.id}`, 'PATCH', { revision: view.item.revision, ...patch })).review)
    }
    if (actions[action]) return preview(action)
    if (action === 'refresh-preview') return preview(view.action)
    if (action === 'send') {
      if (view.form.testQuestion !== view.previewQuestion) throw new Error('验证问题已修改，请先更新发送预览')
      const checked = await request(`/${view.item.id}/prompt`, 'POST', { revision: view.item.revision, action: view.action, testQuestion: view.previewQuestion })
      if (checked.text !== view.prompt) throw new Error('发送内容已变化，请重新预览')
      const session = view.action === 'correction'
        ? await adapter.rpc('synapse:fork-session', { sessionId: view.item.sessionId, atSeq: view.item.sourceSeq })
        : await adapter.rpc('synapse:create-session', { workspaceId: view.context.dshWorkspaceId, cwd: view.context.cwd })
      const saved = await request(`/${view.item.id}/runs`, 'POST', { revision: view.item.revision, action: view.action, sessionId: session.id, testQuestion: view.previewQuestion })
      const prompt = view.prompt
      view = { mode: 'run', context: view.context, item: saved.review, run: saved.run, form: { note: '', verdict: 'uncertain' } }
      render()
      try {
        await adapter.rpc('synapse:send-message', { sessionId: session.id, text: prompt })
      } catch (error) {
        view.item = (await request(`/${view.item.id}/receipt`, 'POST', { runId: view.run.id, status: 'unknown' })).review
        view.run.status = 'unknown'; render()
        throw new Error(`发送状态待核对：${error.message}。请先在 DSH 查看该会话，避免重复提交。`)
      }
      view.run.status = 'accepted'
      render()
      try { view.item = (await request(`/${view.item.id}/receipt`, 'POST', { runId: view.run.id, status: 'accepted' })).review }
      catch { throw new Error('DSH 已接受请求，但运行状态保存失败；请在 DSH 核对，不要重复发送。') }
      adapter.refresh?.()
      return refreshResult()
    }
    if (action === 'run') {
      view = { mode: 'run', context: view.context, item: view.item, run: view.item.runs.find(run => run.id === id), form: { note: '', verdict: 'uncertain' } }
      render(); return refreshResult()
    }
    if (action === 'refresh-result') return refreshResult()
    if (action === 'open-session') return adapter.openSession(view.run.sessionId)
    if (action === 'use-proposal') {
      let proposal
      try { proposal = JSON.parse(view.output.text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')) } catch { throw new Error('模型没有返回可读取的 JSON，请在 DSH 核对后手动填写规则') }
      if (typeof proposal.reason !== 'string' || typeof proposal.prevention !== 'string') throw new Error('模型建议缺少原因或防错规则，请手动填写')
      const saved = (await request(`/${view.item.id}`, 'PATCH', { revision: view.item.revision, reason: proposal.reason, prevention: proposal.prevention, status: 'draft', enabled: false })).review
      return edit(saved)
    }
    if (action === 'check') {
      const saved = (await request(`/${view.item.id}/checks`, 'POST', { revision: view.item.revision, runId: view.run.id, sessionId: view.run.sessionId, verdict: dialog.querySelector('[name="verdict"]').value, note: view.form.note })).review
      return edit(saved)
    }
  }

  globalThis.SynapseReviews = {
    toolKind,
    reasoningView, translateReasoning, toggleReasoningChinese,
    mount(value) { adapter = value },
    button(thread, message) {
      return message && ['assistant', 'error'].includes(message.kind) && !message.pending && Number.isSafeInteger(message.sourceSeq)
        ? `<button type="button" data-action="review-message" data-thread="${escape(thread.id)}" data-seq="${message.sourceSeq}">标错</button>` : ''
    },
    toolButton(threadId, sourceSeq, callId, name) {
      return threadId && Number.isSafeInteger(sourceSeq) && callId
        ? `<button type="button" class="trace-review-tool" data-action="review-message" data-thread="${escape(threadId)}" data-seq="${sourceSeq}" data-call-id="${escape(callId)}">${toolKind(name).group === 'internal' ? '审查此步骤' : '审查此工具'}</button>` : ''
    },
    async open(threadId, sourceSeq, selected = '', callId, sourcePart = 'answer') {
      shell()
      view = { mode: 'list', context: adapter.context(), items: [] }
      render()
      await act(async () => {
        view.context = await currentContext()
        if (!threadId) return list()
        const source = (await request(`/source?${query({ threadId, sourceSeq, callId, sourcePart })}`)).source
        const internal = toolKind(source.tools?.find(tool => tool.callId === callId)?.name).group === 'internal'
        view = { mode: 'edit', context: view.context, source, item: null,
          form: { quote: selected && source.text.includes(selected) ? selected : source.text.slice(0, 8000), category: sourcePart === 'reasoning' ? 'reasoning' : callId ? internal ? 'other' : 'tool' : 'requirement', scope: 'session', issue: '', reason: '', expected: '', prevention: '' } }
        render()
      })
    },
  }
})()
