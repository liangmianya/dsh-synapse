import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { dirname, join } from 'node:path'
import packageMetadata from './package.json' with { type: 'json' }
import { BODY_LIMITS, LogLimitError, SessionLogReader, bodiesFromEvents, bodyPage, bodySelection, previewBody } from './session-bodies.js'
export { SessionLogReader, bodiesFromEvents, decodeSessionLog } from './session-bodies.js'

export const name = 'synapse'
export const inject = ['webServer', 'sessions']

// Capture the identity when this backend is loaded. Reading package.json on
// each request would mislabel a running host after an on-disk plugin update.
const PLUGIN_INFO = Object.freeze({
  name: packageMetadata.name,
  version: packageMetadata.version,
  build: packageMetadata.synapseBuild ?? 'release',
})
const MAX_BODY_BYTES = 32 * 1024
const MAX_BULK_BODY_BYTES = 4 * 1024 * 1024
// Reject ordinary oversized bodies after draining them, so the connection can
// safely be reused. Unbounded or stalled uploads instead close the connection.
const MAX_DRAIN_BYTES = 16 * 1024 * 1024
const BODY_READ_TIMEOUT_MS = 15_000
const MAX_TITLE_LENGTH = 120
const MAX_NOTE_LENGTH = 4_000
// Projected message text cap: longer replies truncate with a marker pointing
// at the detail view instead of silently cutting mid-sentence.
// Projected messages keep only a short preview: the body already lives in the
// DSH session log, and a canvas full of copies is what made one workspace file
// grow to megabytes (issue #42). Bodies are streamed back on demand by
// `/synapse/api/threads/:id/full`.
const EXCERPT_CHARS = 280
const PROJECTION_TRUNCATED_SUFFIX = '\n——…（详情查看全文）'
const TOPIC_COLORS = ['#0f766e', '#2563eb', '#be123c', '#7c3aed', '#b45309']
// The harness writes `user/message` rows of its own (runtime snapshots, skill
// catalogues). A canvas card must stand for a turn a person actually typed, so
// an injected row is recognised by its structured `source.kind` instead of by
// guessing at the prose (issue #31 / #23).
const PROJECTION_VERSION = 2
const LOCK_STALE_MS = 60_000
// Deferred (event-projection) writes coalesce into one save per window, so a
// burst of session events costs a single full-state write instead of one per
// event (issue #13: per-event saves pinned the main thread at ~90% CPU).
const SAVE_DEBOUNCE_MS = 800
const SAVE_RETRY_MS = 2_000

/** JSON persistence for the Synapse workspace graph. */
export class WorkspaceStore {
  constructor(dataFile) {
    if (typeof dataFile !== 'string' || dataFile.length === 0) throw new Error('synapse: config.dataFile must be a non-empty path')
    this.dataFile = dataFile
    this.state = undefined
    this.serial = Promise.resolve()
    this.ready = this.load()
    this.lastKnownMtime = null
    this.externalModWarned = false
    this.lockWarned = false
    this.lockOwner = null
    this.dirty = false
    this.flushTimer = null
    this.retryTimer = null
  }

  async list() {
    await this.ready
    return this.state.workspaces.map(workspace => this.summary(workspace))
  }

  async get(workspaceId) {
    await this.ready
    const workspace = this.workspace(workspaceId)
    return { ...structuredClone(workspace), organization: await this.getOrganization(workspaceId) }
  }

  async getOrganization(workspaceId) {
    await this.ready
    organizationKey(workspaceId)
    return structuredClone(this.state.organizations?.[workspaceId] ?? { groups: [], cards: {}, sessions: {} })
  }

  async updateOrganization(workspaceId, input) {
    organizationKey(workspaceId)
    return this.mutate(() => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('整理信息必须是对象')
      // Validate a detached copy so a rejected batch cannot partly change the map.
      const next = structuredClone(this.state.organizations?.[workspaceId] ?? { groups: [], cards: {}, sessions: {} })
      if (input.group !== undefined) {
        const title = requiredText(input.group?.title, 80, '分区名称')
        const id = input.group.id ?? randomUUID()
        if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new InputError('分区编号无效')
        const group = next.groups.find(group => group.id === id)
        if (group) {
          group.title = title
          if (input.group.position !== undefined) group.position = canvasPosition(input.group.position)
        } else {
          if (input.group.id !== undefined && input.group.position === undefined) throw new InputError('分区不存在')
          if (next.groups.length >= 500) throw new InputError('最多创建 500 个分区')
          next.groups.push({ id, title, position: canvasPosition(input.group.position ?? { x: 86, y: 82 }) })
        }
      }
      if (input.resetPositions !== undefined) {
        if (input.resetPositions !== true) throw new InputError('resetPositions 必须为 true')
        for (const item of [...Object.values(next.cards), ...Object.values(next.sessions)]) delete item.position
      }
      if (input.removeGroup !== undefined) {
        if (!next.groups.some(group => group.id === input.removeGroup)) throw new InputError('分区不存在')
        next.groups = next.groups.filter(group => group.id !== input.removeGroup)
        for (const item of [...Object.values(next.cards), ...Object.values(next.sessions)]) {
          if (item.groupId === input.removeGroup) item.groupId = null
        }
      }
      const metadata = value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('卡片信息必须是对象')
        const result = {}
        if (Object.hasOwn(value, 'hidden')) {
          if (typeof value.hidden !== 'boolean') throw new InputError('hidden 必须为布尔值')
          result.hidden = value.hidden
        }
        if (Object.hasOwn(value, 'groupId')) {
          if (value.groupId !== null && !next.groups.some(group => group.id === value.groupId)) throw new InputError('分区不存在')
          result.groupId = value.groupId
        }
        if (Object.hasOwn(value, 'tags')) {
          if (!Array.isArray(value.tags) || value.tags.length > 12) throw new InputError('每张卡片最多 12 个标签')
          result.tags = [...new Set(value.tags.map(tag => requiredText(tag, 24, '标签')))]
        }
        if (Object.hasOwn(value, 'position')) result.position = canvasPosition(value.position)
        return result
      }
      if (input.cards !== undefined) {
        if (!Array.isArray(input.cards) || input.cards.length > 1000) throw new InputError('一次最多更新 1000 张卡片')
        for (const card of input.cards) {
          if (typeof card?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}:turn:(?:\d+|empty)$/.test(card.id)) throw new InputError('卡片编号无效')
          next.cards[card.id] = { ...next.cards[card.id], ...metadata(card) }
        }
      }
      if (input.session !== undefined) {
        const id = input.session?.id
        if (typeof id !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(id) || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new InputError('会话编号无效')
        next.sessions[id] = { ...next.sessions[id], ...metadata(input.session) }
      }
      this.state.organizations = { ...this.state.organizations, [workspaceId]: next }
      this.state.organizationRevision = (this.state.organizationRevision ?? 0) + 1
      return structuredClone(next)
    })
  }

  /** DSH groups by session membership, independently of Synapse's cwd groups. */
  async threadsForSessions(sessionIds) {
    if (!Array.isArray(sessionIds) || sessionIds.some(id => typeof id !== 'string' || id.trim() === '')) throw new InputError('sessionIds 必须是非空字符串数组')
    await this.ready
    const requested = new Set(sessionIds)
    const threads = []
    for (const workspace of this.state.workspaces) {
      for (const thread of workspace.threads) {
        if (requested.has(thread.dshSessionId)) threads.push(thread)
      }
    }
    // Sessions without a projection simply contribute no matches.
    // Clone only matches, so unrelated workspaces never enter the response.
    return structuredClone(threads)
  }

  /**
   * Read-only lookup used by on-demand body loading: returns the live thread
   * (no clone) together with its workspace, or null when the id is unknown.
   */
  async readThread(threadId) {
    await this.ready
    for (const workspace of this.state.workspaces) {
      for (const thread of workspace.threads ?? []) {
        if (thread.id === threadId) return { workspace, thread }
      }
    }
    return null
  }

  async create(title) {
    return this.mutate(() => {
      const now = new Date().toISOString()
      const workspace = { id: randomUUID(), title: requiredText(title, MAX_TITLE_LENGTH, 'title'), createdAt: now, updatedAt: now, threads: [] }
      this.state.workspaces.unshift(workspace)
      return this.summary(workspace)
    })
  }

  async createThread(workspaceId, input) {
    return this.mutate(() => {
      const workspace = this.workspace(workspaceId)
      const now = new Date().toISOString()
      const thread = this.thread({
        title: input?.title,
        parentId: input?.parentId,
        dshSessionId: input?.dshSessionId,
        dshSessionTitle: input?.dshSessionTitle,
        position: input?.position,
        color: input?.color,
        now,
        order: workspace.threads.length,
      })
      if (thread.parentId !== null && !workspace.threads.some(item => item.id === thread.parentId)) throw new InputError('分支来源不存在')
      workspace.threads.push(thread)
      workspace.updatedAt = now
      return structuredClone(thread)
    })
  }

  async branch(threadId, input) {
    return this.mutate(() => {
      const { workspace, thread: parent } = this.locateThread(threadId)
      const now = new Date().toISOString()
      const sessionId = typeof input?.dshSessionId === 'string' && input.dshSessionId.length > 0 ? input.dshSessionId : null
      // A DSH fork emits session/created while the browser receives its fork
      // response. Either path may win the race, but both must resolve to one node.
      if (sessionId !== null) {
        const existing = workspace.threads.find(item => item.dshSessionId === sessionId)
        if (existing !== undefined) {
          existing.parentId ??= parent.id
          if (typeof input?.title === 'string' && input.title.trim() !== '') existing.title = requiredText(input.title, MAX_TITLE_LENGTH, 'title')
          if (typeof input?.dshSessionTitle === 'string') existing.dshSessionTitle = input.dshSessionTitle.slice(0, MAX_TITLE_LENGTH)
          existing.updatedAt = now
          workspace.updatedAt = now
          return structuredClone(existing)
        }
      }
      const siblings = workspace.threads.filter(item => item.parentId === parent.id)
      const thread = this.thread({
        title: input?.title,
        parentId: parent.id,
        dshSessionId: input?.dshSessionId,
        dshSessionTitle: input?.dshSessionTitle,
        position: input?.position ?? { x: parent.position.x + 420, y: parent.position.y + siblings.length * 248 },
        color: input?.color ?? parent.color,
        now,
        order: workspace.threads.length,
      })
      workspace.threads.push(thread)
      workspace.updatedAt = now
      return structuredClone(thread)
    })
  }

  /** Keep only the canvas graph in Synapse; DSH remains the source of session truth. */
  async syncSessions(sessions, removedSessionIds = []) {
    return this.mutate(() => {
      if (!Array.isArray(sessions)) throw new InputError('sessions 必须是数组')
      if (!Array.isArray(removedSessionIds) || removedSessionIds.some(item => typeof item !== 'string')) throw new InputError('removedSessionIds 必须是字符串数组')
      const blankIds = new Set(sessions.filter(item => item?.blank === true && typeof item.id === 'string').map(item => item.id))
      const removedIds = new Set(removedSessionIds)
      let changed = false
      for (const workspace of this.state.workspaces) {
        if (workspace.kind !== 'dsh') continue
        if (blankIds.size === 0 && removedIds.size === 0) continue
        const threads = workspace.threads.filter(thread => !blankIds.has(thread.dshSessionId) && !removedIds.has(thread.dshSessionId))
        if (threads.length === workspace.threads.length) continue
        workspace.threads = threads
        workspace.updatedAt = new Date().toISOString()
        changed = true
      }
      const workspaces = this.state.workspaces.filter(workspace => workspace.kind !== 'dsh' || workspace.threads.length > 0)
      if (workspaces.length !== this.state.workspaces.length) {
        this.state.workspaces = workspaces
        changed = true
      }
      for (const item of sessions) {
        if (typeof item?.id !== 'string' || item.id === '' || typeof item.cwd !== 'string' || item.cwd === '') continue
        if (item.blank === true) continue
        // Canvas archiving is persistent UI state. A normal DSH list refresh
        // must not recreate a session that the user deliberately archived.
        if (this.state.hiddenSessionIds.includes(item.id)) continue
        const workspace = this.dshWorkspace(item.cwd, 'DSH 任务')
        const session = { id: item.id, header: { cwd: item.cwd, parentSession: typeof item.parentId === 'string' ? item.parentId : undefined }, title: typeof item.title === 'string' ? item.title : undefined }
        const result = this.dshThread(workspace, session)
        changed = result.changed || changed
      }
      return { changed, value: this.state.workspaces.map(workspace => this.summary(workspace)) }
    }, { deferred: true, trackChanges: true })
  }

  async addMessage(threadId, text) {
    return this.mutate(() => {
      const { workspace, thread } = this.locateThread(threadId)
      const at = new Date().toISOString()
      const message = { id: randomUUID(), text: requiredText(text, MAX_NOTE_LENGTH, 'text'), kind: 'user', at }
      thread.messages.push(message)
      thread.updatedAt = at
      workspace.updatedAt = at
      return structuredClone(thread)
    })
  }

  async updateThread(threadId, input) {
    return this.mutate(() => {
      const { workspace, thread } = this.locateThread(threadId)
      if (input?.title !== undefined) thread.title = requiredText(input.title, MAX_TITLE_LENGTH, 'title')
      if (input?.position !== undefined) thread.position = positionOf(input.position)
      thread.updatedAt = new Date().toISOString()
      workspace.updatedAt = thread.updatedAt
      return structuredClone(thread)
    })
  }

  async removeThread(threadId) {
    return this.mutate(() => {
      const { workspace, thread } = this.locateThread(threadId)
      const removal = new Set([thread.id])
      for (let changed = true; changed;) {
        changed = false
        for (const item of workspace.threads) {
          if (item.parentId !== null && removal.has(item.parentId) && !removal.has(item.id)) { removal.add(item.id); changed = true }
        }
      }
      for (const item of workspace.threads) {
        if (removal.has(item.id) && item.dshSessionId !== null && !this.state.hiddenSessionIds.includes(item.dshSessionId)) this.state.hiddenSessionIds.push(item.dshSessionId)
      }
      workspace.threads = workspace.threads.filter(item => !removal.has(item.id))
      workspace.updatedAt = new Date().toISOString()
      if (workspace.threads.length === 0) this.state.workspaces = this.state.workspaces.filter(item => item.id !== workspace.id)
      return { removed: removal.size }
    })
  }

  async clearLegacy(sessions) {
    return this.mutate(() => {
      const hidden = new Set(this.state.hiddenSessionIds)
      for (const workspace of this.state.workspaces) for (const thread of workspace.threads) if (thread.dshSessionId !== null) hidden.add(thread.dshSessionId)
      for (const session of sessions) hidden.add(session.id)
      this.state.hiddenSessionIds = [...hidden]
      this.state.workspaces = []
      return { cleared: true }
    })
  }

  /** Replay one live DSH session into the dedicated projection workspace. */
  async projectSession(session, replayFrom = 0, workspaceTitle = 'DSH 任务', { returnThread = true } = {}) {
    return this.mutate(async () => {
      if (this.state.hiddenSessionIds.includes(session.id)) return { changed: false, value: null }
      const workspace = this.dshWorkspace(sessionCwd(session), workspaceTitle)
      const result = this.dshThread(workspace, session)
      const { thread } = result
      let changed = result.changed
      // `snapshotEvents()` replaces the removed `session.events` getter. It is
      // marked deprecated because DSH is moving complete logs out of memory, but
      // rebuilding this canvas from history needs the full sequence and the
      // reader is the only complete-log access a plugin still has.
      const events = session.snapshotEvents()
      if (thread.projectionVersion !== PROJECTION_VERSION) {
        const repair = this.projectionRepair(workspace, thread, replayFrom)
        for (const event of events) repair.visit(event)
        changed = await repair.commit() || changed
      } else {
        const seqs = new Set(thread.messages.map(message => message.sourceSeq))
        for (const event of events) {
          if (event.seq >= replayFrom && isProjectionEvent(event)) changed = this.projectEventInto(workspace, thread, event, seqs) || changed
        }
      }
      return { changed, value: changed && returnThread ? structuredClone(thread) : null }
    }, { deferred: true, trackChanges: true })
  }

  /** Repair closed sessions one at a time, retaining previews rather than logs. */
  async repairStoredSessions(reader, onError = error => { throw error }) {
    await this.ready
    const ids = this.state.workspaces.flatMap(workspace => workspace.threads
      .filter(thread => typeof thread.dshSessionId === 'string' && thread.projectionVersion !== PROJECTION_VERSION)
      .map(thread => thread.id))
    for (const id of ids) {
      try { await this.mutate(async () => {
        const located = await this.readThread(id)
        if (located === null || located.thread.projectionVersion === PROJECTION_VERSION) return { changed: false, value: null }
        const { workspace, thread } = located
        // A legacy fork may not have saved its durable cut. Its earliest
        // indexed seq is a conservative boundary; do not add inherited turns.
        const legacyCut = thread.parentId || thread.sourceParentSessionId
          ? thread.messages.reduce((min, message) => Number.isSafeInteger(message.sourceSeq) ? Math.min(min, message.sourceSeq) : min, Infinity)
          : 0
        const repair = this.projectionRepair(workspace, thread, thread.sourceSeedLength ?? (Number.isFinite(legacyCut) ? legacyCut : 0))
        // No commit if the log is absent, corrupt, partial or beyond the limits.
        const complete = await reader.scan(thread.dshSessionId, repair.visit)
        const changed = complete === true && await repair.commit()
        return { changed, value: null }
      }, { deferred: true, trackChanges: true }) }
      catch (error) { onError(error) }
    }
  }

  /**
   * Stage a repair off-state. Only exact seq matches may replace/remove old
   * messages; local notes and rows absent from the available log survive.
   */
  projectionRepair(workspace, thread, replayFrom) {
    const oldBySeq = new Map(thread.messages.filter(message => Number.isSafeInteger(message.sourceSeq)).map(message => [message.sourceSeq, message]))
    const seen = new Set()
    const callIds = new Set()
    const seqs = new Set()
    const draft = { ...thread, messages: [], pendingProcess: [] }
    const draftWorkspace = { updatedAt: workspace.updatedAt }
    const visit = event => {
      if (!Number.isSafeInteger(event?.seq)) return
      seen.add(event.seq)
      if (event.seq < replayFrom || event.type === 'session/title') return
      if (event.type === 'tool/call' || event.type === 'tool/result') {
        const id = toolCallId(event)
        if (id !== '') callIds.add(id)
      }
      if (!isProjectionEvent(event)) return
      const previousLength = draft.messages.length
      this.projectEventInto(draftWorkspace, draft, event, seqs)
      if (draft.messages.length > previousLength) {
        const message = draft.messages.at(-1)
        const old = oldBySeq.get(message.sourceSeq)
        if (old) draft.messages[draft.messages.length - 1] = { ...old, ...message, id: old.id }
      }
    }
    const commit = async () => {
      const projected = new Map(draft.messages.map(message => [message.sourceSeq, message]))
      // Preserve tool entries whose original events are not in this snapshot.
      for (const old of thread.messages) {
        const target = projected.get(old.sourceSeq)
        if (target && Array.isArray(old.process)) {
          target.process ??= []
          target.process.push(...old.process.filter(entry => !callIds.has(String(entry.callId ?? ''))))
        }
      }
      const ordered = draft.messages.map(message => ({ message, order: message.sourceSeq, local: false }))
      let anchor = -1
      for (const message of thread.messages) {
        if (Number.isSafeInteger(message.sourceSeq)) {
          anchor = message.sourceSeq
          if (!seen.has(message.sourceSeq)) ordered.push({ message, order: anchor, local: false })
        } else ordered.push({ message, order: anchor, local: true })
      }
      ordered.sort((a, b) => a.order - b.order || Number(a.local) - Number(b.local))
      const messages = ordered.map(entry => entry.message)
      const pendingProcess = [...draft.pendingProcess, ...(thread.pendingProcess ?? []).filter(entry => !callIds.has(String(entry.callId ?? '')))]
      const complete = [...oldBySeq.keys()].every(seq => seen.has(seq))
      const changed = complete || messages.length !== thread.messages.length
        || messages.some((message, index) => !sameProjection(message, thread.messages[index]))
        || !sameProcess(pendingProcess, thread.pendingProcess ?? [])
      if (!changed) return false
      // Keep the original canvas, once, before the first provenance repair.
      try { await copyFile(this.dataFile, `${this.dataFile}.projection-v2-backup`, fsConstants.COPYFILE_EXCL) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      thread.messages = messages
      thread.pendingProcess = pendingProcess
      if (complete) thread.projectionVersion = PROJECTION_VERSION
      thread.updatedAt = new Date().toISOString()
      workspace.updatedAt = thread.updatedAt
      return true
    }
    return { visit, commit }
  }

  /** Project one committed DSH session event. Repeated sequence numbers are ignored. */
  async projectEvent(session, event, workspaceTitle = 'DSH 任务') {
    return this.projectEvents(session, [event], workspaceTitle)
  }

  /** No-op batches return null, without cloning the thread or scheduling a save. */
  async projectEvents(session, events, workspaceTitle = 'DSH 任务', { returnThread = true } = {}) {
    const relevant = events.filter(isProjectionEvent)
    if (relevant.length === 0) return null
    return this.mutate(() => {
      if (this.state.hiddenSessionIds.includes(session.id)) return { changed: false, value: null }
      let workspace = this.state.workspaces.find(item => item.kind === 'dsh' && item.cwd === sessionCwd(session))
      const existing = workspace?.threads.find(thread => thread.dshSessionId === session.id)
      // An empty/injected message must not manufacture a new canvas node.
      if (existing === undefined && !relevant.some(event => event.type === 'session/title' || event.type === 'tool/call' || event.type === 'tool/result' || projectableEvent(event) !== null)) return { changed: false, value: null }
      workspace ??= this.dshWorkspace(sessionCwd(session), workspaceTitle)
      const result = this.dshThread(workspace, session)
      const { thread } = result
      let changed = result.changed
      for (const event of relevant) changed = this.projectEventInto(workspace, thread, event) || changed
      return { changed, value: changed && returnThread ? structuredClone(thread) : null }
    }, { deferred: true, trackChanges: true })
  }

  async load() {
    await mkdir(dirname(this.dataFile), { recursive: true })
    try {
      const parsed = JSON.parse(await readFile(this.dataFile, 'utf8'))
      const { state, migrated } = normalizeState(parsed)
      this.state = state
      if (migrated) {
        // Dropping stored bodies is the one migration that cannot be undone by
        // re-projection alone, so keep the pre-v5 file next to the new one.
        if (Number(parsed?.version) < 5) await copyFile(this.dataFile, `${this.dataFile}.v4-backup`).catch(() => {})
        await this.save()
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // Never "repair" this file. An unreadable workspaces.json is the only
        // copy of the canvas; restoring a backup over it (which an earlier
        // revision did) both discarded whatever the file still held and silently
        // rolled the map back to a snapshot of unknown age. Fail instead: the
        // store stays unloaded, `ready` rejects, every mutation refuses to run,
        // and the HTTP layer reports this exact message so the user learns which
        // file to repair.
        throw new Error(`synapse: cannot read ${this.dataFile}: ${error.message}`)
      }
      this.state = { version: 5, hiddenSessionIds: [], workspaces: [] }
      await this.save()
    }
  }

  async mutate(action, { deferred = false, trackChanges = false } = {}) {
    await this.ready
    const task = this.serial.then(async () => {
      const result = await action()
      if (!trackChanges || result.changed) {
        if (deferred) this.markDirty()
        else await this.save()
      }
      return trackChanges ? result.value : result
    })
    this.serial = task.catch(() => undefined)
    return task
  }

  /** Mark the state dirty and schedule one trailing flush for the window. */
  markDirty() {
    this.dirty = true
    if (this.flushTimer !== null) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, SAVE_DEBOUNCE_MS)
  }

  /** Persist the current state when dirty, ordered after in-flight mutations. */
  flush() {
    if (!this.dirty) return Promise.resolve()
    this.dirty = false
    const task = this.serial.then(() => this.save())
    this.serial = task.catch(() => {
      this.dirty = true
      this.scheduleRetry()
    })
    return task
  }

  /** Retry a save that lost the cross-process lock, without keeping Node alive. */
  scheduleRetry() {
    if (this.retryTimer !== null) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.flush().catch(() => {})
    }, SAVE_RETRY_MS)
    this.retryTimer.unref?.()
  }

  async save() {
    // Two dsh web instances sharing one profile clobber each other's canvas
    // state. Warn loudly instead of silently losing work; a live lock held by
    // another process or a file mtime that moved since our last write both
    // indicate a second writer.
    const before = await this.fileMtime()
    if (this.lastKnownMtime !== null && before !== null && before !== this.lastKnownMtime) {
      this.lastKnownMtime = before
      if (!this.externalModWarned) {
        this.externalModWarned = true
        process.stderr.write('synapse: workspaces.json 已被另一个 dsh web 实例修改，本实例的写入可能覆盖其更改——请只运行一个实例\n')
      }
    }
    if (!(await this.acquireLock())) {
      this.dirty = true
      this.scheduleRetry()
      const error = new Error('synapse: 另一个 dsh web 实例正在写入 workspaces.json，本次修改暂未保存')
      error.code = 'SYNAPSE_STORE_LOCKED'
      throw error
    }
    try {
      const temporaryFile = `${this.dataFile}.${process.pid}.tmp`
      await writeFile(temporaryFile, `${JSON.stringify(this.state)}\n`, 'utf8')
      await rename(temporaryFile, this.dataFile)
      this.lastKnownMtime = (await stat(this.dataFile)).mtimeMs
    } finally {
      await this.releaseLock()
    }
  }

  async fileMtime() {
    try { return (await stat(this.dataFile)).mtimeMs } catch { return null }
  }

  /** Take an exclusive cross-process lock, breaking a stale one; warn when a live process holds it. */
  async acquireLock() {
    const lockFile = `${this.dataFile}.lock`
    const owner = `${process.pid}:${randomUUID()}`
    if (await this.tryAcquire(lockFile, owner)) {
      this.lockOwner = owner
      return true
    }
    if (await this.lockIsStale(lockFile)) {
      await unlink(lockFile).catch(() => {})
      if (await this.tryAcquire(lockFile, owner)) {
        this.lockOwner = owner
        return true
      }
    }
    if (!this.lockWarned) {
      this.lockWarned = true
      process.stderr.write('synapse: 另一个 dsh web 实例正在写入 workspaces.json——本次保存已推迟，请只运行一个实例\n')
    }
    return false
  }

  async tryAcquire(lockFile, owner) {
    try {
      await writeFile(lockFile, `${owner}\n`, { flag: 'wx' })
      return true
    } catch {
      return false
    }
  }

  /** A lock is stale when its owner PID is gone or the lock file is older than the stale window. */
  async lockIsStale(lockFile) {
    try {
      const [content, stats] = await Promise.all([readFile(lockFile, 'utf8'), stat(lockFile)])
      const tooOld = Date.now() - stats.mtimeMs > LOCK_STALE_MS
      const pid = Number.parseInt(content, 10)
      if (!Number.isInteger(pid)) return tooOld
      if (pid === process.pid) return false
      try {
        process.kill(pid, 0)
        return tooOld
      } catch {
        return true
      }
    } catch {
      return false
    }
  }

  async releaseLock() {
    const owner = this.lockOwner
    this.lockOwner = null
    if (owner === null) return
    const lockFile = `${this.dataFile}.lock`
    try {
      const content = await readFile(lockFile, 'utf8')
      if (content.trim() !== owner) return
      await unlink(lockFile)
    } catch {
      // Lock already gone or replaced; never delete another writer's lock.
    }
  }

  workspace(workspaceId) {
    const workspace = this.state.workspaces.find(item => item.id === workspaceId)
    if (workspace === undefined) throw new NotFoundError('工作空间不存在')
    return workspace
  }

  locateThread(threadId) {
    for (const workspace of this.state.workspaces) {
      const thread = workspace.threads.find(item => item.id === threadId)
      if (thread !== undefined) return { workspace, thread }
    }
    throw new NotFoundError('节点不存在')
  }

  dshWorkspace(cwd, fallbackTitle) {
    let workspace = this.state.workspaces.find(item => item.kind === 'dsh' && item.cwd === cwd)
    if (workspace !== undefined) return workspace
    const now = new Date().toISOString()
    workspace = { id: randomUUID(), kind: 'dsh', cwd, title: workspaceTitle(cwd, fallbackTitle), createdAt: now, updatedAt: now, threads: [] }
    this.state.workspaces.unshift(workspace)
    return workspace
  }

  dshThread(workspace, session) {
    let thread = workspace.threads.find(item => item.dshSessionId === session.id)
    if (thread !== undefined) {
      let changed = false
      if (typeof session.title === 'string' && session.title.trim() !== '') {
        const title = session.title.slice(0, MAX_TITLE_LENGTH)
        if (thread.title !== title || thread.dshSessionTitle !== title) {
          thread.title = title
          thread.dshSessionTitle = title
          changed = true
        }
      }
      // `inheritedEventCount` is DSH's durable fork cut, the successor of the
      // removed `header.seedLength`. It survives restore, unlike `firstLiveSeq`.
      const seedLength = session.inheritedEventCount
      if (Number.isSafeInteger(seedLength) && seedLength >= 0 && thread.sourceSeedLength !== seedLength) {
        thread.sourceSeedLength = seedLength
        changed = true
      }
      if (this.inheritOrganization(thread, workspace.threads.find(item => item.id === thread.parentId))) changed = true
      if (changed) {
        thread.updatedAt = new Date().toISOString()
        workspace.updatedAt = thread.updatedAt
      }
      return { thread, changed }
    }
    const parentSessionId = typeof session.header?.parentSession === 'string' ? session.header.parentSession : null
    const parent = parentSessionId === null ? undefined : workspace.threads.find(item => item.dshSessionId === parentSessionId)
    const siblings = workspace.threads.filter(item => item.sourceParentSessionId === parentSessionId)
    const now = new Date().toISOString()
    thread = {
      id: randomUUID(),
      title: typeof session.title === 'string' && session.title.trim() !== '' ? session.title.slice(0, MAX_TITLE_LENGTH) : (parent === undefined ? 'DSH 会话' : `${parent.title} 分支`),
      parentId: parent?.id ?? null,
      sourceParentSessionId: parentSessionId,
      sourceSeedLength: Number.isSafeInteger(session.inheritedEventCount) && session.inheritedEventCount >= 0 ? session.inheritedEventCount : null,
      dshSessionId: session.id,
      dshSessionTitle: typeof session.title === 'string' ? session.title.slice(0, MAX_TITLE_LENGTH) : null,
      color: TOPIC_COLORS[workspace.threads.length % TOPIC_COLORS.length],
      // DSH projection stores only a neutral semantic anchor. The visual map
      // lays out visible cards from the current conversation graph each render,
      // so old/archived session counts must never leak into future coordinates.
      position: parent === undefined ? { x: 86, y: 82 } : { x: parent.position.x + 400, y: parent.position.y },
      createdAt: now,
      updatedAt: now,
      messages: [],
      pendingProcess: [],
      projectionVersion: PROJECTION_VERSION,
    }
    workspace.threads.push(thread)
    this.inheritOrganization(thread, parent)
    // A child may arrive before its parent during startup replay. Repair that
    // relation when the missing parent later reaches the projection.
    for (const child of workspace.threads) {
      if (child.sourceParentSessionId === session.id && child.parentId === null) { child.parentId = thread.id; this.inheritOrganization(child, thread) }
    }
    workspace.updatedAt = now
    return { thread, changed: true }
  }

  inheritOrganization(thread, parent) {
    if (!parent || !thread.dshSessionId || !Number.isSafeInteger(thread.sourceSeedLength)) return false
    let changed = false
    const questions = (parent.messages ?? []).filter(message => message.kind === 'user' && Number.isSafeInteger(message.sourceSeq) && message.sourceSeq < thread.sourceSeedLength)
    for (const organization of Object.values(this.state.organizations ?? {})) {
      if (Object.hasOwn(organization.sessions, thread.dshSessionId)) continue
      let groupId = organization.sessions[parent.dshSessionId]?.groupId
      for (const question of questions) {
        const card = organization.cards[`${parent.id}:turn:${question.sourceSeq}`]
        if (card && Object.hasOwn(card, 'groupId')) groupId = card.groupId
      }
      if (groupId === undefined) continue
      organization.sessions[thread.dshSessionId] = { groupId, tags: [] }
      changed = true
    }
    return changed
  }

  projectEventInto(workspace, thread, event, seqs = null) {
    if (event.type === 'session/title' && typeof event.data?.title === 'string') {
      const title = event.data.title.slice(0, MAX_TITLE_LENGTH)
      if (thread.title === title && thread.dshSessionTitle === title) return false
      thread.title = title
      thread.dshSessionTitle = title
      thread.updatedAt = new Date(event.time).toISOString()
      workspace.updatedAt = thread.updatedAt
      return true
    }
    if (event.type === 'tool/call' || event.type === 'tool/result') {
      if (!this.foldToolProcess(thread, event)) return false
      workspace.updatedAt = thread.updatedAt
      return true
    }
    // Check identity before reading a possibly enormous repeated message body.
    if (seqs ? seqs.has(event.seq) : thread.messages.some(message => message.sourceSeq === event.seq)) return false
    const projection = projectableEvent(event)
    if (projection === null) return false
    const at = new Date(event.time).toISOString()
    const message = {
      id: randomUUID(),
      text: projection.text,
      length: projection.length,
      truncated: projection.truncated,
      kind: projection.kind,
      sourceSeq: event.seq,
      at,
      ...(projection.kind === 'user' ? userSourceMetadata(event.data?.source) : {}),
      ...(projection.kind === 'assistant' || projection.kind === 'error'
        ? { turn: event.data?.turn, step: event.data?.step, process: [] }
        : {}),
    }
    this.attachPendingProcess(thread, message)
    thread.messages.push(message)
    seqs?.add(event.seq)
    thread.updatedAt = at
    workspace.updatedAt = at
    if (thread.dshSessionTitle === null && projection.kind === 'user') {
      thread.title = titleFromText(projection.text)
      thread.dshSessionTitle = thread.title
    }
    return true
  }

  /**
   * Fold one tool call or result into the assistant message of its own
   * turn/step, keyed by `callId`, so a tool invocation never becomes a
   * separate canvas card. If a tool result arrives before its associated
   * assistant/error message, retain it on the thread until that turn appears.
   */
  foldToolProcess(thread, event) {
    const data = event.data ?? {}
    const callId = toolCallId(event)
    if (callId === '') return false
    let target
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index]
      if ((message.kind === 'assistant' || message.kind === 'error')
          && (message.turn === data.turn && message.step === data.step || message.turn === undefined && message.step === undefined)) {
        target = message
        break
      }
    }
    const process = target === undefined ? (thread.pendingProcess ??= []) : (target.process ??= [])
    const entry = process.find(item => item.callId === callId)
    // Process records keep only identity and status: tool arguments and results
    // are the bulk of the old file (issue #42) and are reloaded on demand.
    if (event.type === 'tool/call') {
      if (entry === undefined) {
        process.push({ callId, turn: data.turn, step: data.step, name: data.name, status: 'pending' })
      } else {
        if (entry.name === data.name) return false
        entry.name = data.name
      }
    } else {
      const failed = errorText(data.error) !== null
      if (entry === undefined) {
        process.push({ callId, turn: data.turn, step: data.step, name: '工具调用', status: failed ? 'failed' : 'done' })
      } else {
        const status = failed ? 'failed' : 'done'
        const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : '工具调用'
        if (entry.status === status && entry.name === name) return false
        entry.status = status
        entry.name = name
      }
    }
    thread.updatedAt = new Date(event.time).toISOString()
    return true
  }

  attachPendingProcess(thread, message) {
    if (!Array.isArray(thread.pendingProcess) || thread.pendingProcess.length === 0 || !Array.isArray(message.process)) return
    const matching = thread.pendingProcess.filter(entry => entry.turn === message.turn && entry.step === message.step)
    if (matching.length === 0) return
    message.process.push(...matching.map(({ turn, step, ...entry }) => entry))
    thread.pendingProcess = thread.pendingProcess.filter(entry => entry.turn !== message.turn || entry.step !== message.step)
  }

  thread({ title, parentId, dshSessionId, dshSessionTitle, position, color, now, order }) {
    return {
      id: randomUUID(),
      title: requiredText(title, MAX_TITLE_LENGTH, 'title'),
      parentId: typeof parentId === 'string' && parentId.length > 0 ? parentId : null,
      dshSessionId: typeof dshSessionId === 'string' && dshSessionId.length > 0 ? dshSessionId : null,
      dshSessionTitle: typeof dshSessionTitle === 'string' ? dshSessionTitle.slice(0, MAX_TITLE_LENGTH) : null,
      color: TOPIC_COLORS.includes(color) ? color : TOPIC_COLORS[order % TOPIC_COLORS.length],
      position: positionOf(position ?? { x: 86 + (order % 3) * 410, y: 82 + Math.floor(order / 3) * 260 }),
      createdAt: now,
      updatedAt: now,
      messages: [],
      pendingProcess: [],
    }
  }

  summary(workspace) {
    return { ...(this.state.organizationRevision === undefined ? {} : { organizationRevision: this.state.organizationRevision }), id: workspace.id, kind: workspace.kind ?? 'manual', cwd: workspace.cwd ?? null, title: workspace.title, createdAt: workspace.createdAt, updatedAt: workspace.updatedAt, threadCount: workspace.threads.length }
  }
}

class InputError extends Error {}
class NotFoundError extends Error {}

function normalizeState(value) {
  let migrated = false
  let state
  if ((value?.version === 2 || value?.version === 3 || value?.version === 4 || value?.version === 5) && Array.isArray(value.workspaces)) {
    const hiddenSessionIds = Array.isArray(value.hiddenSessionIds) ? value.hiddenSessionIds.filter(item => typeof item === 'string') : []
    migrated = value.version < 3 || !Array.isArray(value.hiddenSessionIds)
    const workspaces = value.workspaces.map(workspace => ({
      ...workspace,
      threads: Array.isArray(workspace.threads) ? workspace.threads.map(thread => {
        if (Array.isArray(thread.messages)) {
          const messages = thread.messages.filter(message => !(message.kind === 'user' && isInjectedUserSource(message.source ?? { kind: message.sourceKind })))
          if (messages.length !== thread.messages.length) migrated = true
          // An older plugin can append unverified rows after a successful v2
          // repair, while leaving its completion marker intact. Invalidate
          // that marker once at load, not on the live event projection path.
          // Local notes have no source seq; verified source-less imports are
          // also retained without triggering another full-log scan.
          if (typeof thread.dshSessionId === 'string' && thread.projectionVersion === PROJECTION_VERSION
            && messages.some(isUnverifiedUserMessage)) {
            migrated = true
            return { ...thread, messages, projectionVersion: null }
          }
          return { ...thread, messages }
        }
        migrated = true
        const notes = Array.isArray(thread.notes) ? thread.notes : []
        const { notes: _notes, ...rest } = thread
        return { ...rest, messages: notes, pendingProcess: [] }
      }) : [],
    }))
    state = { ...value, version: value.version, hiddenSessionIds, workspaces }
  } else if (value?.version === 1 && Array.isArray(value.workspaces)) {
    const now = typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString()
    state = {
      version: 3,
      hiddenSessionIds: [],
      workspaces: value.workspaces.map((workspace, index) => {
        const events = Array.isArray(workspace.events) ? workspace.events : []
        const workspaceNow = typeof workspace.updatedAt === 'string' ? workspace.updatedAt : now
        return {
          id: typeof workspace.id === 'string' ? workspace.id : randomUUID(),
          title: typeof workspace.title === 'string' && workspace.title.trim() ? workspace.title : '未命名工作空间',
          createdAt: typeof workspace.createdAt === 'string' ? workspace.createdAt : workspaceNow,
          updatedAt: workspaceNow,
          threads: events.length === 0 ? [] : [{
            id: randomUUID(), title: workspace.title || '历史记录', parentId: null, dshSessionId: null, dshSessionTitle: null,
            color: TOPIC_COLORS[index % TOPIC_COLORS.length], position: { x: 86, y: 82 }, createdAt: workspaceNow, updatedAt: workspaceNow,
            messages: events.map(event => ({ id: typeof event.id === 'string' ? event.id : randomUUID(), text: String(event.text ?? ''), at: typeof event.at === 'string' ? event.at : workspaceNow })),
          }],
        }
      }),
    }
    migrated = true
  } else {
    throw new Error('expected Synapse data version 1, 2, 3, 4, or 5')
  }
  if (state.version < 4) {
    if (foldLegacyToolCards(state.workspaces)) migrated = true
    state.version = 4
    migrated = true
  }
  // v5 drops message bodies and tool payloads from the workspace file: they are
  // re-read from the DSH session log on demand. Existing bodies become previews.
  if (state.version < 5) {
    for (const workspace of state.workspaces) {
      for (const thread of workspace.threads ?? []) {
        if (Array.isArray(thread.messages)) thread.messages = thread.messages.map(toStoredMessage)
        if (Array.isArray(thread.pendingProcess)) thread.pendingProcess = thread.pendingProcess.map(toStoredProcess)
      }
    }
    state.version = 5
    migrated = true
  }
  return { state, migrated }
}

/** v4 message → v5 message: keep identity and a preview, drop the body. */
function toStoredMessage(message) {
  const normalized = typeof message?.text === 'string' ? message.text.trim() : ''
  const text = normalized === '' ? '' : excerptOf(normalized)
  const process = Array.isArray(message?.process) ? message.process.map(toStoredProcess) : message?.process
  return {
    ...message,
    text,
    length: normalized.length,
    truncated: text.length < normalized.length,
    ...(process === undefined ? {} : { process }),
  }
}

/** v4 process record → v5 record: keep identity and status, drop the payload. */
function toStoredProcess(entry) {
  if (entry === null || typeof entry !== 'object') return entry
  const { arguments: _arguments, result, error, ...rest } = entry
  const status = error !== null && error !== undefined && error !== ''
    ? 'failed'
    : result === null || result === undefined
      ? 'pending'
      : 'done'
  return { ...rest, status: typeof entry.status === 'string' ? entry.status : status }
}

/**
 * Fold v3-era standalone tool cards (kinds `tool` / `tool-result`) into the
 * preceding assistant message's `process` list, pairing each call with the
 * result that follows it in order, so every tool invocation lives in one
 * home: the assistant turn card.
 */
function foldLegacyToolCards(workspaces) {
  let changed = false
  for (const workspace of workspaces) {
    for (const thread of workspace.threads ?? []) {
      if (!Array.isArray(thread.messages)) continue
      const folded = []
      let assistant = null
      let pending = []
      for (const message of thread.messages) {
        if (message.kind === 'assistant') {
          assistant = message
          assistant.process ??= []
          pending = []
          folded.push(message)
          continue
        }
        if (message.kind !== 'tool' && message.kind !== 'tool-result') {
          folded.push(message)
          continue
        }
        if (assistant === null) {
          folded.push(message)
          continue
        }
        changed = true
        if (message.kind === 'tool') {
          const [name = '工具调用', ...argumentLines] = message.text.split('\n')
          const entry = { callId: `legacy-${assistant.process.length}`, name, arguments: argumentLines.join('\n'), result: null, error: null }
          pending.push(entry)
          assistant.process.push(entry)
        } else {
          const entry = pending.shift() ?? (() => {
            const orphan = { callId: `legacy-orphan-${assistant.process.length}`, name: '工具调用', arguments: null, result: null, error: null }
            assistant.process.push(orphan)
            return orphan
          })()
          entry.result = message.text
        }
      }
      thread.messages = folded
    }
  }
  return changed
}

function organizationKey(value) {
  if (typeof value !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(value) || !/^(?:dsh:)?[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new InputError('工作区编号无效')
}

function canvasPosition(value) {
  if (typeof value?.x !== 'number' || typeof value?.y !== 'number' || !Number.isFinite(value.x) || !Number.isFinite(value.y)
    || Math.abs(value.x) > 10000000 || Math.abs(value.y) > 10000000) throw new InputError('画布坐标无效')
  return { x: Math.round(value.x), y: Math.round(value.y) }
}

function positionOf(value) {
  const x = Number(value?.x)
  const y = Number(value?.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new InputError('position 必须包含有效坐标')
  return { x: Math.round(Math.max(-2000, Math.min(5000, x))), y: Math.round(Math.max(-2000, Math.min(5000, y))) }
}

function requiredText(value, maxLength, field) {
  if (typeof value !== 'string') throw new InputError(`${field} 必须是文本`)
  const text = value.trim()
  if (text.length === 0) throw new InputError(`${field} 不能为空`)
  if (text.length > maxLength) throw new InputError(`${field} 超过长度限制`)
  return text
}

function toolCallId(event) {
  const id = event.type === 'tool/call' ? event.data?.callId : event.data?.message?.source?.callId
  return id === null || id === undefined ? '' : String(id)
}

/** Cheap intake filter; error kinds stay aligned with the body projection. */
function isProjectionEvent(event) {
  if (event?.type === 'session/title') return typeof event.data?.title === 'string'
  if (event?.type === 'tool/call' || event?.type === 'tool/result') return toolCallId(event) !== ''
  if (event?.type === 'user/message' && isInjectedUserSource(event.data?.source)) return false
  return eventKind(event) !== null
}

/** Event → canvas message kind, or null when the event is not a message. */
function eventKind(event) {
  switch (event?.type) {
    case 'user/message': return 'user'
    case 'assistant/message': return 'assistant'
    case 'todo/write': return 'todo'
    case 'turn/end': {
      const reason = event.data?.reason
      if (reason?.kind === 'error') return 'error'
      if (reason?.kind === 'cancelled' || reason?.kind === 'canceled' || reason?.kind === 'aborted') return 'error'
      return null
    }
    default:
      return /(?:error|failed|failure|cancel(?:led)?|abort)/i.test(event?.type ?? '') ? 'error' : null
  }
}

/**
 * Full body of one event. Shared by the projection (which stores a preview) and
 * the on-demand loader (which returns the whole text), so both read the same
 * fields instead of keeping two parsers in step.
 */
function eventBody(event) {
  switch (event?.type) {
    case 'user/message': return contentText(event.data?.content)
    case 'assistant/message': return contentText(event.data?.message?.content)
    case 'todo/write': return Array.isArray(event.data?.todos) ? event.data.todos.map(todo => `[${todo.status}] ${todo.content}`).join('\n') : ''
    case 'turn/end': {
      const reason = event.data?.reason
      if (reason?.kind === 'error') return errorText(reason.error) ?? '本轮执行失败'
      return '本轮已取消'
    }
    default:
      return eventKind(event) === 'error' ? errorText(event.data?.error ?? event.data?.reason ?? event.data) ?? 'Harness 运行失败' : ''
  }
}

function projectableEvent(event) {
  const kind = eventKind(event)
  if (kind === null) return null
  const text = eventBody(event)
  if (kind === 'user' && (isInjectedUserSource(event.data?.source)
    || typeof event.data?.source?.kind !== 'string' && isRuntimeContextText(text))) return null
  return noteProjection(kind, text)
}

function errorText(value) {
  if (typeof value === 'string') return value.trim() || null
  if (value === null || value === undefined || typeof value !== 'object') return null
  const name = typeof value.name === 'string' && value.name.trim() !== '' ? value.name.trim() : ''
  const code = typeof value.code === 'string' && value.code.trim() !== '' ? value.code.trim() : ''
  const message = typeof value.message === 'string' && value.message.trim() !== '' ? value.message.trim() : ''
  if (message !== '') return [name, code].filter(Boolean).concat(message).join(': ')
  return [name, code].filter(Boolean).join(': ') || null
}

function noteProjection(kind, text) {
  const normalized = text.trim()
  // Empty assistant steps still own tools; they never create a user turn.
  if (normalized === '' && kind !== 'assistant') return null
  const excerpt = excerptOf(normalized)
  return { kind, text: excerpt, length: normalized.length, truncated: excerpt.length < normalized.length }
}

/** Short preview kept in the workspace file, with an ellipsis when cut. */
function excerptOf(text) {
  const excerpt = text.length <= EXCERPT_CHARS ? text : `${text.slice(0, EXCERPT_CHARS).trimEnd()}…`
  return Buffer.from(excerpt, 'utf8').toString('utf8')
}

function isRuntimeContextText(text) {
  return typeof text === 'string' && text.trimStart().startsWith('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.')
}

/** A harness-authored turn, identified by its structured provenance. */
function isInjectedUserSource(source) {
  return typeof source?.kind === 'string' && source.kind !== 'user'
}

/** Missing provenance is valid in old imports once matched to a committed event. */
function userSourceMetadata(source) {
  return typeof source?.kind === 'string' ? { sourceKind: source.kind } : { sourceVerified: true }
}

/** An indexed user row whose provenance has not been checked against its event. */
function isUnverifiedUserMessage(message) {
  return message?.kind === 'user' && Number.isSafeInteger(message.sourceSeq)
    && typeof message.sourceKind !== 'string' && message.sourceVerified !== true
}

function contentText(content) {
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text').map(block => block.text)
    .filter(value => typeof value === 'string' && value.trim() !== '').join('\n')
}

function sameProcess(a, b) {
  return a.length === b.length && a.every((entry, index) => {
    const other = b[index]
    return other && ['callId', 'name', 'status', 'turn', 'step'].every(key => entry[key] === other[key])
  })
}

function sameProjection(a, b) {
  return b && ['id', 'text', 'length', 'truncated', 'kind', 'sourceSeq', 'sourceKind', 'sourceVerified', 'at', 'turn', 'step'].every(key => a[key] === b[key])
    && sameProcess(a.process ?? [], b.process ?? [])
}

function titleFromText(text) {
  const line = text.replaceAll(/\s+/g, ' ').trim()
  return (line.length > 42 ? `${line.slice(0, 42)}...` : line) || 'DSH 会话'
}

function sessionCwd(session) {
  // The Session header defines `cwd` as its only working-directory carrier; the
  // old `header.meta.cwd` fallback never matched a real header field.
  const cwd = session.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : '未指定工作目录'
}

function workspaceTitle(cwd, fallbackTitle) {
  if (cwd === '未指定工作目录') return fallbackTitle
  const segment = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)
  return segment && segment.trim() !== '' ? segment : fallbackTitle
}

async function readJson(req, maximum = MAX_BODY_BYTES) {
  const body = await new Promise((resolve, reject) => {
    let chunks = []
    let length = 0
    let oversized = false
    let timer
    const cleanup = () => {
      clearTimeout(timer)
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('error', onError)
      req.removeListener('aborted', onAborted)
    }
    const onError = error => { cleanup(); reject(error) }
    const closeUpload = message => {
      req.pause()
      const error = new InputError(message)
      error.closeConnection = true
      onError(error)
    }
    const onData = chunk => {
      length += chunk.length
      if (!oversized && length > maximum) {
        oversized = true
        chunks = []
      }
      if (length > MAX_DRAIN_BYTES) return closeUpload('请求内容过大')
      if (!oversized) chunks.push(chunk)
    }
    const onEnd = () => {
      cleanup()
      if (oversized) return reject(new InputError('请求内容过大'))
      resolve(Buffer.concat(chunks, length))
    }
    const onAborted = () => onError(new Error('请求已中断'))
    if (Number(req.headers['content-length']) > MAX_DRAIN_BYTES) return closeUpload('请求内容过大')
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    timer = setTimeout(() => closeUpload('请求读取超时'), BODY_READ_TIMEOUT_MS)
    timer.unref?.()
  })
  try { return JSON.parse(body.toString('utf8')) } catch { throw new InputError('请求不是有效 JSON') }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function sendFile(res, contentType, body) {
  res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' })
  res.end(body)
}

function page() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base href="./"><title>Synapse for DSH</title><link rel="stylesheet" href="styles.css"></head><body><div id="app"></div><script src="browser-cache.js"></script><script src="app.js"></script></body></html>`
}

/** Mount Synapse routes on the existing DSH Web Server. */
export function apply(ctx, config) {
  const store = new WorkspaceStore(config?.dataFile)
  // A profile can point the plugin at a different home; by default the session
  // logs sit beside the workspace file ($DSH_HOME/sessions).
  const sessionsDirectory = typeof config?.sessionsDir === 'string' && config.sessionsDir !== ''
    ? config.sessionsDir
    : join(dirname(dirname(config?.dataFile ?? '')), 'sessions')
  const sessionLog = new SessionLogReader(sessionsDirectory)
  const autoProjection = config?.autoProjection !== false
  const projectionWorkspaceTitle = typeof config?.projectionWorkspaceTitle === 'string' && config.projectionWorkspaceTitle.trim() !== ''
    ? config.projectionWorkspaceTitle.trim().slice(0, MAX_TITLE_LENGTH)
    : 'DSH 任务'
  const reportProjectionFailure = error => {
    ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
  }
  const replaySession = session => {
    // Forks inherit their parent's log. The canvas already represents that
    // history through the parent node, so only project the child's live tail:
    // `inheritedEventCount` is 0 without a fork and the durable cut with one.
    const replayFrom = session.inheritedEventCount ?? 0
    void store.projectSession(session, replayFrom, projectionWorkspaceTitle, { returnThread: false }).catch(reportProjectionFailure)
  }
  // Buffer live events per session and flush them in one write per microtask,
  // so a burst of turn events coalesces into a single save instead of N.
  const projectionQueue = []
  let projectionScheduled = false
  const enqueueProjection = (session, event) => {
    if (!isProjectionEvent(event)) return
    projectionQueue.push({ session, event })
    if (projectionScheduled) return
    projectionScheduled = true
    queueMicrotask(() => {
      projectionScheduled = false
      const batch = projectionQueue.splice(0)
      const bySession = new Map()
      for (const item of batch) {
        const entry = bySession.get(item.session.id)
        if (entry === undefined) bySession.set(item.session.id, [item.session, [item.event]])
        else entry[1].push(item.event)
      }
      for (const [session, events] of bySession.values()) {
        void store.projectEvents(session, events, projectionWorkspaceTitle, { returnThread: false }).catch(reportProjectionFailure)
      }
    })
  }
  if (autoProjection) {
    ctx.on('session/created', replaySession)
    ctx.on('session/event', enqueueProjection)
    for (const session of ctx.sessions.list()) replaySession(session)
    void store.repairStoredSessions(sessionLog, reportProjectionFailure).catch(reportProjectionFailure)
  }
  // Both the canvas and detail view select a bounded page. Closed sessions
  // retain only that page's messages and tools, never the whole decoded log.
  const threadBodies = async (threadId, { seqs, cursor, limit }) => {
    const located = await store.readThread(threadId)
    if (located === null) throw new NotFoundError('会话不存在')
    const { thread } = located
    const wanted = seqs === null ? null : new Set(seqs)
    const candidates = (thread.messages ?? []).filter(message => Number.isSafeInteger(message.sourceSeq) && (wanted === null || wanted.has(message.sourceSeq)))
    const selected = candidates.slice(cursor, cursor + limit)
    let payloads = {}
    let unavailable = false
    let warning
    if (thread.dshSessionId === null) {
      for (const message of selected) payloads[String(message.sourceSeq)] = { ...previewBody(message, 'local'), previewOnly: false, local: true }
    } else if (selected.length > 0) {
      const session = ctx.sessions.list().find(candidate => candidate.id === thread.dshSessionId)
      let events
      try {
        events = session !== undefined ? session.snapshotEvents() : await sessionLog.events(thread.dshSessionId, bodySelection(selected))
      } catch (error) {
        if (!(error instanceof LogLimitError)) throw error
        warning = error.message
        for (const message of selected) payloads[String(message.sourceSeq)] = previewBody(message, 'limit')
      }
      if (events) payloads = bodiesFromEvents({ messages: selected }, events, null)
      else if (!warning) {
        unavailable = true
        for (const message of selected) payloads[String(message.sourceSeq)] = previewBody(message, 'unavailable')
      }
    }
    return { ...bodyPage(selected, payloads, cursor, candidates.length), ...(unavailable ? { unavailable: true } : {}), ...(warning ? { warning } : {}) }
  }
  // The DSH /api browser-trust fence does not cover /synapse routes, so this
  // handler checks the Host header itself: localhost is allowed by default and
  // additional authorities opt in through config.trustedHosts (mirrors the
  // fence's DNS-rebinding defense).
  const trustedHosts = new Set(['localhost', '127.0.0.1', ...[...(config?.trustedHosts ?? [])].map(host => String(host).trim().toLowerCase()).filter(Boolean)])
  const api = async (req, res) => {
    try {
      const hostname = (typeof req.headers.host === 'string' ? req.headers.host : '').replace(/:\d+$/, '').toLowerCase()
      if (!trustedHosts.has(hostname)) return sendJson(res, 403, { error: '不被信任的 Host' })
      const path = new URL(req.url ?? '/', 'http://dsh.local').pathname
      const organization = /^\/synapse\/api\/organization\/([^/]+)$/.exec(path)
      if (organization) {
        const id = decodeURIComponent(organization[1])
        if (req.method === 'GET') return sendJson(res, 200, { organization: await store.getOrganization(id) })
        if (req.method === 'PATCH') return sendJson(res, 200, { organization: await store.updateOrganization(id, await readJson(req, MAX_BULK_BODY_BYTES)) })
      }
      if (path === '/synapse/api/info' && req.method === 'GET') return sendJson(res, 200, PLUGIN_INFO)
      if (path === '/synapse/api/reset' && req.method === 'POST') return sendJson(res, 200, await store.clearLegacy(ctx.sessions.list()))
      if (path === '/synapse/api/workspaces') {
        if (req.method === 'GET') return sendJson(res, 200, { workspaces: await store.list() })
        if (req.method === 'POST') return sendJson(res, 201, { workspace: await store.create((await readJson(req)).title) })
      }
      if (path === '/synapse/api/threads/query' && req.method === 'POST') return sendJson(res, 200, { threads: await store.threadsForSessions((await readJson(req, MAX_BULK_BODY_BYTES))?.sessionIds) })
      const workspace = /^\/synapse\/api\/workspaces\/([0-9a-f-]+)$/i.exec(path)
      if (workspace !== null) {
        if (req.method === 'GET') return sendJson(res, 200, { workspace: await store.get(workspace[1]) })
        if (req.method === 'POST') return sendJson(res, 201, { thread: await store.createThread(workspace[1], await readJson(req)) })
      }
      const branch = /^\/synapse\/api\/threads\/([0-9a-f-]+)\/branch$/i.exec(path)
      if (branch !== null && req.method === 'POST') return sendJson(res, 201, { thread: await store.branch(branch[1], await readJson(req)) })
      if (path === '/synapse/api/sessions/sync' && req.method === 'POST') { const body = await readJson(req, MAX_BULK_BODY_BYTES); return sendJson(res, 200, { workspaces: await store.syncSessions(body?.sessions, body?.removedSessionIds) }) }
      const messages = /^\/synapse\/api\/threads\/([0-9a-f-]+)\/messages$/i.exec(path)
      if (messages !== null && req.method === 'POST') return sendJson(res, 201, { thread: await store.addMessage(messages[1], (await readJson(req)).text) })
      const full = /^\/synapse\/api\/threads\/([0-9a-f-]+)\/full$/i.exec(path)
      if (full !== null && req.method === 'GET') {
        const params = new URL(req.url ?? '/', 'http://dsh.local').searchParams
        const integer = (name, fallback, maximum) => {
          const raw = params.get(name)
          if (raw === null) return fallback
          if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > maximum) throw new InputError(`${name} 超出范围`)
          return Number(raw)
        }
        const raw = params.get('seqs')
        let seqs = null
        if (raw !== null) {
          if (raw.length > 800) throw new InputError('seqs 过长')
          const values = raw.split(',')
          if (values.length > BODY_LIMITS.selectors || values.some(value => !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) throw new InputError('seqs 必须是至多 40 个非负整数')
          seqs = [...new Set(values.map(Number))]
        }
        const cursor = integer('cursor', 0, Number.MAX_SAFE_INTEGER)
        const limit = integer('limit', BODY_LIMITS.pageMessages, BODY_LIMITS.pageMessages)
        if (limit === 0) throw new InputError('limit 必须大于 0')
        return sendJson(res, 200, await threadBodies(full[1], { seqs, cursor, limit }))
      }
      const thread = /^\/synapse\/api\/threads\/([0-9a-f-]+)$/i.exec(path)
      if (thread !== null && req.method === 'PATCH') return sendJson(res, 200, { thread: await store.updateThread(thread[1], await readJson(req)) })
      if (thread !== null && req.method === 'DELETE') return sendJson(res, 200, await store.removeThread(thread[1]))
      return sendJson(res, 404, { error: '接口不存在' })
    } catch (error) {
      if (req.aborted || res.destroyed) return
      if (error.closeConnection) {
        res.shouldKeepAlive = false
        res.setHeader('connection', 'close')
        res.once('finish', () => req.destroy())
      }
      if (error instanceof InputError) return sendJson(res, 400, { error: error.message })
      if (error instanceof NotFoundError) return sendJson(res, 404, { error: error.message })
      ctx.logger.error(error instanceof Error ? error : new Error(String(error)))
      // A store that cannot read its file carries the only actionable detail —
      // the path. Passing it through beats a generic banner the user cannot act
      // on, and it is the one failure the canvas must never paper over.
      const unreadable = error instanceof Error && error.message.startsWith('synapse: cannot read')
      return sendJson(res, 500, { error: unreadable ? error.message : 'Synapse 数据暂时不可用' })
    }
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse', handler: (_req, res) => { res.writeHead(302, { location: './synapse/' }); res.end() } }), 'synapse: redirect')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse/', handler: (_req, res) => { sendFile(res, 'text/html; charset=utf-8', page()) } }), 'synapse: page')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse/app.js', handler: async (_req, res) => { sendFile(res, 'text/javascript; charset=utf-8', await readFile(new URL('./app.js', import.meta.url), 'utf8')) } }), 'synapse: app')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse/browser-cache.js', handler: async (_req, res) => { sendFile(res, 'text/javascript; charset=utf-8', await readFile(new URL('./browser-cache.js', import.meta.url), 'utf8')) } }), 'synapse: browser cache')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse/styles.css', handler: async (_req, res) => { sendFile(res, 'text/css; charset=utf-8', await readFile(new URL('./styles.css', import.meta.url), 'utf8')) } }), 'synapse: styles')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/synapse/deepseek-mark.svg', handler: async (_req, res) => { sendFile(res, 'image/svg+xml', await readFile(new URL('./deepseek-mark.svg', import.meta.url), 'utf8')) } }), 'synapse: DeepSeek mark')
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/synapse/api', handler: api }), 'synapse: api')
}
