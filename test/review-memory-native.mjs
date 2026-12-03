// Optional compatibility check against the user's installed DSH prompt registry.
// No provider calls, credentials, profile changes, or user sessions are involved.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReviewStore } from '../reviews.js'
import { installReviewMemory } from '../review-memory.js'

const require = createRequire(process.env.DSH_SYSTEM_PROMPT_PACKAGE)
const { Context } = require('@deepseek-ai/cordis')
const { SystemPrompt } = require('@deepseek-ai/dsh-system-prompt')
const directory = await mkdtemp(join(tmpdir(), 'synapse-native-memory-'))
try {
  const file = join(directory, 'reviews.json')
  const reviews = new ReviewStore(file)
  const item = await reviews.create({ quote: '错误', category: 'requirement', scope: 'workspace', issue: '预算口径', reason: '用户限制总额', expected: '合计不超预算', prevention: '记住预算规则 {{literal}}，先确认总额和人数' },
    { workspaceId: 'w', threadId: 't', sessionId: 'source', sourceSeq: 1, text: '错误', question: '预算任务', partial: false })
  await reviews.update(item.id, { revision: 1, status: 'confirmed', enabled: true })
  await reviews.setMemory('w', true)
  // Recreate the store and registry to verify host restart and new conversation.
  const ctx = new Context()
  const prompt = new SystemPrompt(ctx, { includeRuntimeContext: false })
  const memory = installReviewMemory(ctx, { list: async () => [{ id: 'w', cwd: '/test' }] }, new ReviewStore(file))
  for (let i = 0; i < 100 && !memory.available; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(memory.available, true)
  const session = { id: 'new-native-session', header: { cwd: '/test' } }
  const context = { agent: { session } }
  const input = { kind: 'enter', messages: [{ text: '新的预算问题' }] }
  const assembly = await prompt.assemble(context)
  assert.equal(assembly.contexts.find(c => c.name === 'synapse:review-memory').text, '')
  assert.equal(await ctx.waterfall('agent/pre-step', context, async () => input), input)
  const admitted = prompt.refreshContext(assembly, context)
  assert.match(admitted.contexts.find(c => c.name === 'synapse:review-memory').text, /预算规则 \{\{literal\}\}/)
  assert.equal(admitted.contexts.find(c => c.name === 'synapse:review-memory').interpolate, false)
  const resumed = await prompt.assemble(context)
  assert.match(resumed.contexts.find(c => c.name === 'synapse:review-memory').text, /确认总额和人数/)
  await reviews.setMemory('w', false)
  await ctx.waterfall('agent/pre-step', context, async () => input)
  assert.equal(prompt.refreshContext(resumed, context).contexts.find(c => c.name === 'synapse:review-memory').text, '')
  console.log('PASS: installed DSH registry, persistent reload, native pre-step, request refresh, literal rules, and rule withdrawal; no model call.')
} finally { await rm(directory, { recursive: true, force: true }) }
