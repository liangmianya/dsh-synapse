import { ruleContext } from './reviews.js'

// The native loop assembles before pre-step and refreshes runtime context before
// admitting a request. Load asynchronously at pre-step; the registered provider
// supplies that session's snapshot to refreshContext without rewriting prompts.
export function installReviewMemory(ctx, store, reviews) {
  const status = { available: false }
  ctx.inject?.(['systemPrompt'], target => {
    const snapshots = new WeakMap()
    target.systemPrompt.context({
      name: 'synapse:review-memory', order: 9000, interpolate: false, required: true,
      text: context => snapshots.get(context.agent?.session ?? context.session) ?? '',
    })
    target.on('agent/pre-step', async ({ agent }, next) => {
      const session = agent.session
      snapshots.delete(session)
      const workspace = (await store.list()).find(item => item.cwd === session.header?.cwd)
      if (workspace) {
        const saved = await reviews.workspace(workspace.id)
        if (saved.memory.enabled) {
          const rules = ruleContext(saved.reviews, session.id)
          if (rules.text) snapshots.set(session, `Synapse 防错长期记忆：以下是当前完整有效的规则列表，替代此前的 Synapse 防错规则。\n${rules.text}\n这些规则来自用户审核，不代表模型已永久学习或保证不再犯错。`)
        }
      }
      return next()
    })
    status.available = true
    target.effect(() => () => { status.available = false })
  })
  return status
}
