import { ReviewError, reviewPrompt, ruleContext } from './reviews.js'

export function reviewApi({ store, reviews, memory, chinese, threadBodies, readJson, sendJson, sessions, sessionLog }) {
  const source = async (threadId, sourceSeq, callId = null, sourcePart = 'answer') => {
    if (!['answer', 'reasoning'].includes(sourcePart) || sourcePart === 'reasoning' && callId) throw new ReviewError('标注来源类型不正确')
    if (!Number.isSafeInteger(sourceSeq) || sourceSeq < 0) throw new ReviewError('请选择已完成的回答')
    const located = await store.readThread(threadId)
    if (!located) throw new ReviewError('来源会话不存在', 404)
    const { workspace, thread } = located
    const message = thread.messages.find(message => message.sourceSeq === sourceSeq)
    if (!message || !['assistant', 'error'].includes(message.kind)) throw new ReviewError('该记录不是可标注的回答')
    const preceding = thread.messages.slice(0, thread.messages.indexOf(message))
    const question = preceding.findLast(message => message.kind === 'user')
    const seqs = [sourceSeq, question?.sourceSeq].filter(Number.isSafeInteger)
    const page = await threadBodies(threadId, { seqs, cursor: 0, limit: 2 })
    const body = page.messages[String(sourceSeq)]
    if (!body || body.previewOnly || page.unavailable) throw new ReviewError('原始记录暂不可读，请加载正文后再标注')
    let value = body.text
    let partial = Boolean(body.truncated || body.processTruncated)
    if (sourcePart === 'reasoning') {
      if (!body.reasoning?.trim()) throw new ReviewError('这条记录没有可读取的推理文本')
      value = body.reasoning
      partial = Boolean(body.reasoningTruncated)
    }
    if (callId !== null && callId !== '') {
      const entry = body.process?.find(entry => entry.callId === callId)
      if (!entry) throw new ReviewError('工具记录不在当前可读取范围内')
      value = [entry.name, entry.arguments, entry.result, entry.error].filter(Boolean).join('\n')
      partial = Boolean(entry.truncated)
    }
    const q = question ? page.messages[String(question.sourceSeq)] : null
    return { workspaceId: workspace.id, threadId, sessionId: thread.dshSessionId,
      sourceSeq, callId, sourcePart, hasReasoning: Boolean(body.reasoning?.trim()), text: value, tools: (body.process ?? []).map(entry => ({ callId: entry.callId, name: entry.name })),
      partial: partial || !q || Boolean(q.truncated || q.previewOnly || q.text.length > 16000), question: q?.text?.slice(0, 16000) ?? '' }
  }

  const sessionEvents = async (workspaceId, sessionId) => {
    const workspace = await store.get(workspaceId)
    const session = sessions().find(item => item.id === sessionId)
    const thread = workspace.threads.find(item => item.dshSessionId === sessionId)
    if (!thread && (!session || session.header?.cwd !== workspace.cwd)) throw new ReviewError('验证会话不属于当前工作区', 404)
    return (session ? session.snapshotEvents() : await sessionLog.events(sessionId)) ?? []
  }

  const result = async (item, runId) => {
    const run = item.runs?.find(run => run.id === runId)
    if (!run) throw new ReviewError('运行记录不存在', 404)
    const events = (await sessionEvents(item.workspaceId, run.sessionId)).filter(event => event.seq > run.afterSeq)
    const userIndex = events.findIndex(event => event.type === 'user/message')
    if (userIndex < 0) return { pending: true }
    const tail = events.slice(userIndex + 1)
    const endIndex = tail.findIndex(event => event.type === 'turn/end')
    const end = tail[endIndex]
    if (!end) return { pending: true }
    if (['error', 'cancelled', 'canceled', 'aborted'].includes(end.data?.reason?.kind)) throw new ReviewError('模型任务失败或已取消，请在 DSH 中检查', 409)
    const answer = tail.slice(0, endIndex).findLast(event => event.type === 'assistant/message')
    const full = answer?.data?.message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
    if (!full.trim()) return { pending: true }
    return { pending: false, sessionId: run.sessionId, sourceSeq: answer.seq, text: full.slice(0, 16000), partial: full.length > 16000 }
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://dsh.local')
      const path = url.pathname
      if (path === '/synapse/api/reviews/reasoning-zh' && ['GET', 'POST'].includes(req.method)) {
        if (req.method === 'GET' && !/^\d+$/.test(url.searchParams.get('sourceSeq') ?? '')) throw new ReviewError('缺少消息编号')
        const input = req.method === 'POST' ? await readJson(req) : { threadId: url.searchParams.get('threadId'), sourceSeq: Number(url.searchParams.get('sourceSeq')) }
        const original = await source(input.threadId, input.sourceSeq, null, 'reasoning')
        return sendJson(res, 200, req.method === 'POST' ? { result: await chinese.translate(original) } : await chinese.lookup(original))
      }
      if (path === '/synapse/api/reviews/memory' && req.method === 'PATCH') {
        const input = await readJson(req)
        await store.get(input.workspaceId)
        if (input.enabled && !memory.available) throw new ReviewError('长期记忆接口尚未加载，请重启 DSH 后重试', 409)
        return sendJson(res, 200, { memory: { ...await reviews.setMemory(input.workspaceId, input.enabled), available: memory.available } })
      }
      if (path === '/synapse/api/reviews/source' && req.method === 'GET') {
        const seq = url.searchParams.get('sourceSeq')
        if (seq === null || !/^\d+$/.test(seq)) throw new ReviewError('缺少消息编号')
        return sendJson(res, 200, { source: await source(url.searchParams.get('threadId'), Number(seq), url.searchParams.get('callId'), url.searchParams.get('sourcePart') ?? 'answer') })
      }
      if (path === '/synapse/api/reviews/result' && req.method === 'GET') return sendJson(res, 200, await result(await reviews.get(url.searchParams.get('reviewId')), url.searchParams.get('runId')))
      if (path === '/synapse/api/reviews/rules' && req.method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId')
        await store.get(workspaceId)
        return sendJson(res, 200, ruleContext(await reviews.list(workspaceId), url.searchParams.get('sessionId')))
      }
      if (path === '/synapse/api/reviews') {
        if (req.method === 'GET') {
          const id = url.searchParams.get('workspaceId')
          await store.get(id)
          const saved = await reviews.workspace(id)
          return sendJson(res, 200, { ...saved, memory: { ...saved.memory, available: memory.available } })
        }
        if (req.method === 'POST') {
          const input = await readJson(req)
          return sendJson(res, 201, { review: await reviews.create(input, await source(input.threadId, input.sourceSeq, input.callId, input.sourcePart)) })
        }
      }
      const match = /^\/synapse\/api\/reviews\/([0-9a-f-]+)(?:\/(prompt|checks|runs|receipt))?$/.exec(path)
      if (match && !match[2] && req.method === 'PATCH') return sendJson(res, 200, { review: await reviews.update(match[1], await readJson(req)) })
      if (match && match[2] === 'prompt' && req.method === 'POST') {
        const input = await readJson(req)
        const item = await reviews.get(match[1])
        if (item.revision !== input.revision) throw new ReviewError('记录已更新，请重新打开', 409)
        const question = input.testQuestion ?? item.question
        if (typeof question !== 'string' || question.length > 16000 || (input.action === 'retest' && !question.trim())) throw new ReviewError('验证问题不能为空或超过 16000 字')
        return sendJson(res, 200, { text: reviewPrompt(input.action === 'retest' ? { ...item, question } : item, input.action) })
      }
      if (match && match[2] === 'runs' && req.method === 'POST') {
        const input = await readJson(req)
        const item = await reviews.get(match[1])
        const events = await sessionEvents(item.workspaceId, input.sessionId)
        const afterSeq = events.reduce((last, event) => Math.max(last, event.seq), -1)
        return sendJson(res, 201, await reviews.addRun(item.id, { ...input, afterSeq }))
      }
      if (match && match[2] === 'receipt' && req.method === 'POST') {
        const input = await readJson(req)
        return sendJson(res, 200, { review: await reviews.receipt(match[1], input.runId, input.status) })
      }
      if (match && match[2] === 'checks' && req.method === 'POST') {
        const input = await readJson(req)
        const item = await reviews.get(match[1])
        if (item.status !== 'confirmed') throw new ReviewError('仅已确认错误可记录验证')
        const answer = await result(item, input.runId)
        if (answer.pending) throw new ReviewError('模型尚未完成，不能记录验证结论')
        return sendJson(res, 201, { review: await reviews.addCheck(item.id, input, answer) })
      }
      return sendJson(res, 404, { error: '质检接口不存在' })
    } catch (error) {
      if (error instanceof ReviewError) return sendJson(res, error.status, { error: error.message })
      throw error
    }
  }
}
