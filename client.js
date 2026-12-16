window.__ModuleLoader__.load({
  id: 'dsh-synapse',
  factory: () => {
    const module = { exports: {} }
    // Consumer identity for owned Session references. The Client records
    // positive reference counts per source; nothing else reads this string.
    const SESSION_SOURCE = 'synapse'
    // Shown when a Session is gone or no longer reachable from this browser.
    const NO_SESSION = '关联的 DSH 会话已不可用'

    // --- host-page locale --------------------------------------------------
    // The DSH host page does not load the map iframe's i18n.js runtime, so the
    // pill and bridge notifications carry a tiny self-contained copy of the same
    // precedence rules: explicit localStorage override > navigator languages >
    // zh-CN. Lookups stay synchronous and re-read storage on every call, so a
    // locale change inside the iframe reaches the host pill through a
    // same-origin `storage` event without reloading the host page. Nothing here
    // assumes navigator or localStorage exist: bare test contexts fall back to
    // zh-CN without throwing.
    const LOCALE_STORAGE_KEY = 'dsh-synapse:locale:v1'
    // Keep these values aligned with the shared catalog's translator memory for
    // the bridge keys (Dialogue, Session Map, View switcher, punctuation, and
    // the {error} placeholder of the archive failure message).
    const EN_CATALOG = Object.freeze({
      'DSH 分支': 'DSH branch',
      '新会话': 'New session',
      '视图切换': 'View switcher',
      '拖动位置': 'Drag to move',
      '拖动位置（双击复位，方向键微调）': 'Drag to move (double-click to reset, arrow keys to nudge)',
      '对话': 'Dialogue',
      '会话地图': 'Session Map',
      '关联的 DSH 会话已不可用': 'The linked DSH session is no longer available.',
      '未分组': 'Ungrouped',
      'DSH 未接受这条消息': 'DSH did not accept this message.',
      '单条会话信息过大': "A session's metadata is too large to sync.",
      '会话同步失败（HTTP {status}）': 'Session sync failed (HTTP {status})',
      '会话同步已中断': 'Session sync was interrupted.',
      '当前 DSH 版本不支持归档接口': 'This version of DSH does not support archiving.',
      'DSH 归档失败：{error}': 'Failed to archive in DSH: {error}',
      'DSH 分支创建失败，请确认源会话已经完成当前轮次': 'Could not create a DSH branch. Make sure the source session has finished its current turn.',
      '消息不能为空': 'Message cannot be empty.',
      'DSH 消息发送失败': 'DSH could not send the message.',
      'DSH 会话创建失败，请先在 DSH 选择工作目录': 'Could not create a DSH session. Select a working directory in DSH first.',
    })
    function normalizeLocale(value) {
      if (typeof value !== 'string') return null
      const tag = value.trim().toLowerCase().replace(/_/g, '-')
      if (tag === 'en' || tag.startsWith('en-')) return 'en'
      if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN'
      return null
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
    function storedLocaleOverride() {
      try {
        if (typeof window === 'undefined' || window === null) return null
        const store = window.localStorage
        if (store === null || store === undefined || typeof store.getItem !== 'function') return null
        return normalizeLocale(store.getItem(LOCALE_STORAGE_KEY))
      } catch {
        return null
      }
    }
    function currentLocale() {
      const explicit = storedLocaleOverride()
      if (explicit !== null) return explicit
      for (const tag of browserLanguages()) {
        const locale = normalizeLocale(tag)
        if (locale !== null) return locale
      }
      return 'zh-CN'
    }
    function interpolateLocale(template, params) {
      if (typeof template !== 'string') return ''
      if (params === null || params === undefined || typeof params !== 'object') return template
      return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, name) => {
        if (!Object.hasOwn(params, name)) return match
        const value = params[name]
        return value === undefined || value === null ? match : String(value)
      })
    }
    function t(source, params) {
      if (typeof source !== 'string') return ''
      const template = currentLocale() === 'en' && Object.hasOwn(EN_CATALOG, source) && EN_CATALOG[source] !== ''
        ? EN_CATALOG[source]
        : source
      return interpolateLocale(template, params)
    }
    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[character]))
    }
    const currentSession = ctx => {
      const snapshot = ctx.sessions.list.getSnapshot()
      // 0.1.7 removed `list.current`: the Main view's own reference count is the
      // Client's current-Session signal. `ui-workspace` derives the highlighted
      // Session row from the same fact, so both stay in step by construction.
      const session = Object.values(snapshot.byId).find(row => (row.retainedBy?.mainView ?? 0) > 0)
      return session === undefined ? null : { id: session.id, title: session.displayTitle, cwd: session.cwd ?? null }
    }
    const sessionSnapshot = ctx => {
      const snapshot = ctx.sessions.list.getSnapshot()
      return snapshot.ids.map(id => {
        const session = snapshot.byId[id]
        return session === undefined ? null : { id, title: session.displayTitle, cwd: session.cwd ?? null, parentId: session.parentId ?? null, blank: session.blank }
      }).filter(Boolean)
    }
    const workspaceSnapshot = ctx => {
      const sessions = ctx.sessions.list.getSnapshot()
      const snapshot = ctx.workspaces.list.getSnapshot()
      const accounted = new Set(snapshot.items.flatMap(workspace => workspace.sessionIds))
      return [
        ...snapshot.items.map(workspace => ({ id: workspace.workspaceId, title: workspace.title, path: workspace.path, sessionIds: workspace.sessionIds })),
        { id: 'dsh-ungrouped', title: t('未分组'), path: null, sessionIds: sessions.ids.filter(id => !accounted.has(id)) },
      ]
    }
    // DSH owns which Sessions are archived. The map mirrors that set so an
    // archived Session stops drawing cards, and archives through the same
    // Workspace action instead of keeping a second hidden list (#21 / #19).
    const archivedSessionIds = ctx => {
      const snapshot = ctx.workspaces.list.getSnapshot()
      return Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds.map(String) : []
    }

    // The pill can be dragged anywhere it stays reachable; the position survives
    // reloads. Kept next to the module so the drag arithmetic is testable without
    // a DOM (see test/switch-drag.test.js).
    const SWITCH_POSITION_KEY = 'dsh-synapse:switch-position:v1'
    const SWITCH_MARGIN = 8
    const SWITCH_STEP = 8

    /** Keep the pill fully inside the viewport, with a margin to grab it again. */
    function clampSwitchPosition(position, viewport, size) {
      const maxLeft = Math.max(SWITCH_MARGIN, viewport.width - size.width - SWITCH_MARGIN)
      const maxTop = Math.max(SWITCH_MARGIN, viewport.height - size.height - SWITCH_MARGIN)
      return {
        left: Math.min(Math.max(SWITCH_MARGIN, Math.round(position.left)), maxLeft),
        top: Math.min(Math.max(SWITCH_MARGIN, Math.round(position.top)), maxTop),
      }
    }

    function readSwitchPosition(storage) {
      try {
        const value = JSON.parse(storage.getItem(SWITCH_POSITION_KEY) ?? 'null')
        if (value === null || typeof value !== 'object') return null
        if (!Number.isFinite(value.left) || !Number.isFinite(value.top)) return null
        return { left: Math.round(value.left), top: Math.round(value.top) }
      } catch {
        return null
      }
    }

    function writeSwitchPosition(storage, position) {
      try { storage.setItem(SWITCH_POSITION_KEY, JSON.stringify(position)) } catch { /* private mode */ }
    }

    function clearSwitchPosition(storage) {
      try { storage.removeItem(SWITCH_POSITION_KEY) } catch { /* private mode */ }
    }

    /** localStorage access can throw SecurityError when storage is blocked. */
    function switchStorage() {
      try { return window.localStorage ?? null } catch { return null }
    }

    module.exports.inject = ['sessions', 'workspaces', 'uiWorkspace', 'uiConversation', 'layout']
    module.exports.apply = ctx => {
      const prompt = async (sessionId, text) => {
        // 0.1.7 owns Session lifetime explicitly: `scope()` only borrows an
        // already-retained generation, so sending needs a reference of our own.
        let reference
        try {
          reference = ctx.sessions.retain(sessionId, { source: SESSION_SOURCE })
          await reference.ready
        } catch {
          reference?.release()
          throw new Error(t(NO_SESSION))
        }
        try {
          const result = await reference.binding.session.prompt([{ type: 'text', text }], 'queue')
          if (!result.ok) throw new Error(result.error?.message ?? t('DSH 未接受这条消息'))
        } finally {
          reference.release()
        }
      }
      // Mounting is idempotent. A hot-reloaded or re-applied instance used to
      // leave the previous pill (and its overlay) on the page, which showed up
      // as two switches at different offsets. Drop whatever a previous instance
      // left behind, including a pill the reverted header-slot build moved into
      // the Conversation header.
      for (const stale of document.querySelectorAll('.dsh-synapse-host, .dsh-synapse-switch')) stale.remove()
      const style = document.createElement('style')
      // One coordinate, in both views. The switch is a page-level control, so it
      // never takes part in the Conversation header layout: seating it in a slot
      // made it jump between the header utilities and this position on every
      // view change. Three details keep the single seat usable:
      //   - `z-index` above the map overlay, so the map can always be left;
      //   - `-webkit-app-region: no-drag`, because the pill sits below the
      //     Windows title-bar drag band and would otherwise swallow no clicks;
      //   - the `left` offset clears the header's left-hand content, which grows
      //     rightward (title, lineage and agent-preset chips). Half the sidebar
      //     width puts the pill over the centre of the content area instead of
      //     the window; `min()` pulls it back in on narrow windows.
      style.textContent = '.dsh-synapse-switch{position:fixed;z-index:200;top:calc(var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) + 12px);left:min(calc(50% + 130px),calc(100% - 96px));display:flex;gap:2px;transform:translateX(-50%);border:1px solid #d1d5db;border-radius:999px;background:rgba(255,255,255,.96);padding:3px;backdrop-filter:blur(10px);-webkit-app-region:no-drag;box-shadow:0 2px 8px rgba(17,24,39,.1)}.dsh-synapse-switch button{height:28px;border:0;border-radius:999px;background:transparent;padding:0 11px;color:#6b7280;font:600 12px Inter,system-ui,sans-serif;cursor:pointer;white-space:nowrap;-webkit-app-region:no-drag}.dsh-synapse-switch button:hover{background:#f3f4f6;color:#111827}.dsh-synapse-switch button.active{background:#111827;color:#fff}.dsh-synapse-switch button:focus-visible{outline:2px solid #111827;outline-offset:2px}.dsh-synapse-overlay{position:fixed;z-index:100;inset:var(--dsh-frame-chrome-top,var(--dsh-frame-top-clearance,0px)) 0 0 0;background:#f5f7fa}.dsh-synapse-overlay.is-opening{visibility:hidden}.dsh-synapse-overlay[hidden]{display:none}.dsh-synapse-overlay iframe{display:block;width:100%;height:100%;border:0}html[data-fullscreen] .dsh-synapse-overlay{top:0}html[data-fullscreen] .dsh-synapse-switch{top:12px}.dsh-synapse-grip{display:grid;width:16px;height:28px;place-items:center;border-radius:999px;color:#9ca3af;background:transparent;cursor:grab;touch-action:none;-webkit-app-region:no-drag}.dsh-synapse-grip:hover{background:#f3f4f6;color:#4b5563}.dsh-synapse-grip:focus-visible{outline:2px solid #111827;outline-offset:2px}.dsh-synapse-grip svg{width:8px;height:14px;fill:currentColor}.dsh-synapse-switch.is-dragging .dsh-synapse-grip{cursor:grabbing}.dsh-synapse-drag-hole{position:fixed;left:0;right:0;z-index:0;pointer-events:none;-webkit-app-region:no-drag}'
      document.head.append(style)
      const host = document.createElement('div')
      host.className = 'dsh-synapse-host'
      const switchLabels = () => ({
        group: t('视图切换'),
        drag: t('拖动位置'),
        dragHint: t('拖动位置（双击复位，方向键微调）'),
        dialog: t('对话'),
        map: t('会话地图'),
      })
      const labels = switchLabels()
      host.innerHTML = `<div class="dsh-synapse-switch" role="group" aria-label="${escapeHtml(labels.group)}"><span class="dsh-synapse-grip" role="button" tabindex="0" aria-label="${escapeHtml(labels.drag)}" title="${escapeHtml(labels.dragHint)}"><svg aria-hidden="true" viewBox="0 0 8 14"><circle cx="2" cy="2" r="1.3"/><circle cx="6" cy="2" r="1.3"/><circle cx="2" cy="7" r="1.3"/><circle cx="6" cy="7" r="1.3"/><circle cx="2" cy="12" r="1.3"/><circle cx="6" cy="12" r="1.3"/></svg></span><button type="button" data-view="dialog" class="active" aria-pressed="true">${escapeHtml(labels.dialog)}</button><button type="button" data-view="map" aria-pressed="false">${escapeHtml(labels.map)}</button></div><section class="dsh-synapse-overlay" hidden><iframe title="${escapeHtml(labels.map)}" src="synapse/"></iframe></section>`
      document.body.append(host)
      const switchEl = host.querySelector('.dsh-synapse-switch')
      // Two live instances (a bundle loaded twice, or a sibling that outlived a
      // redeploy) each mount a pill; no instance can see the other's apply. Let
      // them converge instead of racing: every pill carries its mount stamp and
      // every instance keeps the newest one, breaking ties on document order, so
      // both sides agree on the same winner without a reload.
      switchEl.dataset.mountedAt = String(Date.now())
      const convergeSwitch = () => {
        const pills = [...document.querySelectorAll('.dsh-synapse-switch')]
        if (pills.length < 2) return
        let keep = pills[0]
        for (const pill of pills) {
          const stamp = Number(pill.dataset?.mountedAt ?? 0)
          const best = Number(keep.dataset?.mountedAt ?? 0)
          if (stamp > best || (stamp === best && pills.indexOf(pill) > pills.indexOf(keep))) keep = pill
        }
        for (const pill of pills) if (pill !== keep) pill.remove()
      }
      convergeSwitch()
      const convergeSwitchLater = window.setTimeout(convergeSwitch, 500)
      const dialogButton = host.querySelector('[data-view="dialog"]')
      const mapButton = host.querySelector('[data-view="map"]')
      const overlay = host.querySelector('.dsh-synapse-overlay')
      const frame = host.querySelector('iframe')
      const grip = host.querySelector('.dsh-synapse-grip')
      // Re-read the locale and refresh every localized host-page surface. Running
      // on mount keeps the markup above in one place; running again from the
      // storage listener lets an iframe override change the pill live.
      const updateLocaleLabels = () => {
        const next = switchLabels()
        switchEl.setAttribute('aria-label', next.group)
        grip.setAttribute('aria-label', next.drag)
        grip.setAttribute('title', next.dragHint)
        dialogButton.textContent = next.dialog
        mapButton.textContent = next.map
        frame.setAttribute('title', next.map)
      }
      updateLocaleLabels()
      const onLocaleStorage = event => {
        // `key === null` is localStorage.clear(); a missing key only appears in
        // hand-built events. Anything else is a different setting's write.
        if (event !== null && typeof event === 'object' && event.key !== null && event.key !== undefined && event.key !== LOCALE_STORAGE_KEY) return
        updateLocaleLabels()
        // The ungrouped section title travels inside the posted workspace
        // snapshot, so republish it while the map is open to follow the switch.
        if (!overlay.hidden) send('synapse:workspaces', { workspaces: workspaceSnapshot(ctx), archivedSessionIds: archivedSessionIds(ctx) })
      }

      // --- dragging the pill -------------------------------------------------
      // A stored position switches the pill from its CSS seat (centred, under the
      // window chrome) to explicit viewport coordinates; `transform` has to be
      // dropped with it or the pill would stay half a width to the left.
      const switchSize = () => ({ width: switchEl.offsetWidth, height: switchEl.offsetHeight })
      const viewportSize = () => ({ width: window.innerWidth, height: window.innerHeight })
      const applySwitchPosition = position => {
        if (position === null) {
          switchEl.style.removeProperty('left')
          switchEl.style.removeProperty('top')
          switchEl.style.removeProperty('transform')
          return
        }
        switchEl.style.left = `${position.left}px`
        switchEl.style.top = `${position.top}px`
        switchEl.style.transform = 'none'
      }
      const storedSwitchPosition = readSwitchPosition(switchStorage())
      if (storedSwitchPosition !== null) {
        applySwitchPosition(clampSwitchPosition(storedSwitchPosition, viewportSize(), switchSize()))
      }
      let switchDrag = null
      const finishSwitchDrag = event => {
        if (switchDrag === null) return
        const drag = switchDrag
        switchDrag = null
        switchEl.classList.remove('is-dragging')
        try { grip.releasePointerCapture(event.pointerId) } catch { /* already released */ }
        if (drag.moved && drag.position !== null) writeSwitchPosition(switchStorage(), drag.position)
      }
      grip.addEventListener('pointerdown', event => {
        if (event.button !== 0) return
        event.preventDefault()
        const rect = switchEl.getBoundingClientRect()
        switchDrag = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false, position: null }
        switchEl.classList.add('is-dragging')
        try { grip.setPointerCapture(event.pointerId) } catch { /* capture is best effort */ }
      })
      grip.addEventListener('pointermove', event => {
        if (switchDrag === null) return
        const dx = event.clientX - switchDrag.x
        const dy = event.clientY - switchDrag.y
        if (!switchDrag.moved && Math.hypot(dx, dy) < 3) return
        switchDrag.moved = true
        switchDrag.position = clampSwitchPosition({ left: switchDrag.left + dx, top: switchDrag.top + dy }, viewportSize(), switchSize())
        applySwitchPosition(switchDrag.position)
      })
      grip.addEventListener('pointerup', finishSwitchDrag)
      grip.addEventListener('pointercancel', finishSwitchDrag)
      // Double-click resets the pill to its shipped seat.
      grip.addEventListener('dblclick', () => {
        clearSwitchPosition(switchStorage())
        applySwitchPosition(null)
      })
      // Keyboard path: arrows nudge, so the control is usable without a pointer.
      grip.addEventListener('keydown', event => {
        const step = { ArrowLeft: [-SWITCH_STEP, 0], ArrowRight: [SWITCH_STEP, 0], ArrowUp: [0, -SWITCH_STEP], ArrowDown: [0, SWITCH_STEP] }[event.key]
        if (step === undefined) return
        event.preventDefault()
        const rect = switchEl.getBoundingClientRect()
        const position = clampSwitchPosition({ left: rect.left + step[0], top: rect.top + step[1] }, viewportSize(), switchSize())
        applySwitchPosition(position)
        writeSwitchPosition(switchStorage(), position)
      })
      const keepSwitchInView = () => {
        const stored = readSwitchPosition(switchStorage())
        if (stored !== null) applySwitchPosition(clampSwitchPosition(stored, viewportSize(), switchSize()))
      }
      window.addEventListener('resize', keepSwitchInView)

      const setView = view => {
        const showingMap = view === 'map'
        dialogButton.classList.toggle('active', !showingMap)
        dialogButton.setAttribute('aria-pressed', String(!showingMap))
        mapButton.classList.toggle('active', showingMap)
        mapButton.setAttribute('aria-pressed', String(showingMap))
        if (showingMap) ensureDragHole()
        else removeDragHole()
        window.requestAnimationFrame(() => { if (showingMap) syncHostSidebar(true) })
      }

      // --- host chrome contract --------------------------------------------
      // Keep the host's window-drag rectangles untouched. The host can both
      // drag and click its own header because its tabs are no-drag children of
      // the drag header. An iframe cannot punch that hole itself, so add one
      // transparent no-drag child to the host header covering exactly the
      // part of the header that the overlay covers. 0..48px of the header
      // remains draggable; only the overlay's own 48..76px band is cut out.
      let dragHole = null
      let dragHoleHeader = null
      let dragHoleObserver = null
      const mainHostHeader = () => {
        // There are several [data-window-drag] elements (conversation header,
        // sidebar logo row, right tab strip). The right tab strip can sit at
        // x=windowWidth with a wider right edge, so pick by width among the
        // ones whose left edge is inside the window. That is the conversation
        // header the overlay actually overlaps.
        const headers = [...document.querySelectorAll('[data-window-drag]')]
          .map(element => ({ element, rect: element.getBoundingClientRect() }))
          .filter(item => item.rect.width > 0 && item.rect.top <= 1
            && item.rect.left < window.innerWidth - 1
            && item.rect.width > window.innerWidth * .4)
          .sort((a, b) => b.rect.width - a.rect.width)
        return headers[0]?.element ?? null
      }
      const overlayTop = () => {
        if (document.documentElement.hasAttribute('data-fullscreen')) return 0
        const styles = getComputedStyle(document.documentElement)
        const chrome = Number.parseFloat(styles.getPropertyValue('--dsh-frame-chrome-top'))
        if (Number.isFinite(chrome)) return chrome
        const clearance = Number.parseFloat(styles.getPropertyValue('--dsh-frame-top-clearance'))
        return Number.isFinite(clearance) ? clearance : 0
      }
      const positionDragHole = () => {
        if (dragHole === null || dragHoleHeader === null) return
        if (!dragHoleHeader.isConnected) { ensureDragHole(); return }
        // Use the same top inset as the overlay instead of reading a hidden
        // overlay's zero rect while the map is opening.
        const top = overlayTop()
        const bottom = dragHoleHeader.getBoundingClientRect().bottom
        const height = Math.max(0, bottom - top)
        if (height === 0) { dragHole.style.display = 'none'; return }
        dragHole.style.display = 'block'
        dragHole.style.top = `${Math.ceil(top)}px`
        dragHole.style.height = `${Math.ceil(height)}px`
      }
      const removeDragHole = () => {
        dragHoleObserver?.disconnect()
        dragHoleObserver = null
        dragHole?.remove()
        dragHole = null
        dragHoleHeader = null
      }
      const ensureDragHole = () => {
        // Windowed: after moving the canvas toolbar below the host header there
        // are no plugin controls inside 48–76px, so leave the host's drag
        // rectangles completely alone. Fullscreen: the overlay covers the host
        // top strip and the tabs/sidebar proxy still need a click hole.
        if (document.documentElement.dataset.platform !== 'darwin'
          || !document.documentElement.hasAttribute('data-fullscreen')) { removeDragHole(); return }
        const header = mainHostHeader()
        if (header === null) { removeDragHole(); return }
        if (dragHole === null) {
          dragHole = document.createElement('div')
          dragHole.className = 'dsh-synapse-drag-hole'
          dragHole.setAttribute('aria-hidden', 'true')
        }
        if (dragHoleHeader !== header) {
          dragHole.remove()
          dragHoleHeader = header
          header.append(dragHole)
          dragHoleObserver?.disconnect()
          dragHoleObserver = new MutationObserver(() => {
            // React may reconcile the header; keep the hole present.
            if (dragHole !== null && !dragHole.isConnected && dragHoleHeader === header) {
              header.append(dragHole)
              positionDragHole()
            }
          })
          dragHoleObserver.observe(header, { childList: true })
        }
        positionDragHole()
      }

      // --- host sidebar state ---------------------------------------------
      // The host toggle is the only sidebar control; mirror its state into the
      // iframe so the plugin sidebar follows it.
      const findHostSidebarToggle = () => [...document.querySelectorAll('button[aria-label]')]
        .filter(button => {
          const label = button.getAttribute('aria-label') ?? ''
          return /侧边栏|sidebar/i.test(label) && !/右|right/i.test(label)
        })[0]
      const readHostSidebarCollapsed = () => {
        const toggle = findHostSidebarToggle()
        const label = toggle?.getAttribute('aria-label') ?? ''
        if (/展开|expand/i.test(label)) return true
        if (/收起|collapse/i.test(label)) return false
        return document.querySelector('[data-sidebar-collapsed]') !== null
      }
      let lastHostSidebarCollapsed = null
      const syncHostSidebar = (force = false) => {
        const collapsed = readHostSidebarCollapsed()
        if (!force && collapsed === lastHostSidebarCollapsed) return
        lastHostSidebarCollapsed = collapsed
        send('synapse:host-sidebar', { collapsed })
      }
      const hostSidebarObserver = new MutationObserver(() => {
        if (overlay.hidden) return
        syncHostSidebar()
        syncHostChrome()
        ensureDragHole()
      })
      hostSidebarObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['aria-label', 'data-sidebar-collapsed'],
        subtree: true,
      })
      const computeHostToggleVisible = () => {
        // Fullscreen hides/covers the host top strip; always offer the proxy.
        if (document.documentElement.hasAttribute('data-fullscreen')) return false
        if (overlay.hidden) return true
        const toggle = findHostSidebarToggle()
        if (toggle === undefined) return false
        const rect = toggle.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return false
        // Windowed: the host toggle sits above the overlay (bottom < overlay
        // top). Web: the overlay starts at 0 and covers it, so the plugin shows
        // its proxy button.
        return rect.bottom <= overlayTop() + 1
      }
      const syncHostChrome = () => {
        send('synapse:host-chrome', { hostToggleVisible: computeHostToggleVisible() })
      }
      const fullscreenObserver = new MutationObserver(() => {
        if (overlay.hidden) return
        syncHostChrome()
        ensureDragHole()
        positionDragHole()
      })
      fullscreenObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-fullscreen'],
      })
      const onWindowResize = () => {
        if (overlay.hidden) return
        ensureDragHole()
        positionDragHole()
        syncHostChrome()
      }
      window.addEventListener('resize', onWindowResize)
      const close = () => {
        window.clearTimeout(mapOpenFallback)
        mapOpening = false
        overlay.classList.remove('is-opening')
        overlay.hidden = true
        clearLiveSessions()
        setView('dialog')
        send('synapse:map-closed')
      }
      const send = (type, payload) => { frame.contentWindow?.postMessage({ source: 'dsh-synapse', type, ...payload }, location.origin) }
      const SYNC_BATCH_BYTES = 24 * 1024
      const SYNC_DELAY_MS = 300
      const SYNC_TIMEOUT_MS = 15_000
      const encoder = new TextEncoder()
      // Only acknowledged metadata counts as synced. A failed response may
      // still have committed on the server, so touched ids must be reconciled
      // even if their metadata reverted or they disappeared while in flight.
      const acknowledgedSessions = new Map()
      const uncertainSessions = new Set()
      let syncTimer = 0
      let syncController = null
      let syncInFlight = false
      let syncPending = false
      let syncRetryDelay = 1_000
      let blockedSnapshot = null
      let disposed = false
      // One live record per catalogued Session. The pre-0.1.7 Client minted a
      // Session scope on demand for any listed id, so live state was readable
      // for every card; 0.1.7 mints none, so a Chat view is readable only while
      // something holds a reference. A card whose Session is not observable
      // still reports its `running` flag from the list row, because only the
      // streaming text needs the view.
      const liveSessions = new Map()
      // References this plugin owns, so it can read a running Session's Chat
      // view without depending on another surface retaining it.
      const ownReferences = new Map()

      const publishLiveSession = id => {
        if (overlay.hidden) return
        const text = liveSessions.get(id)?.chat?.getSnapshot()?.legacy.partial?.blocks
          .filter(block => block.kind === 'text').map(block => block.text).join('\n') ?? ''
        const running = ctx.sessions.list.getSnapshot().byId[id]?.running === true
        send('synapse:live-reply', { sessionId: id, running, text })
      }

      const detachLiveSession = record => {
        for (const unsubscribe of record.unsubscribers) unsubscribe()
      }
      const clearLiveSessions = () => {
        for (const record of liveSessions.values()) detachLiveSession(record)
        liveSessions.clear()
        for (const reference of ownReferences.values()) reference.release()
        ownReferences.clear()
      }

      // A running Session is the only kind that produces live text, so it is the
      // only kind worth opening a reference — and its history read — for.
      const syncObservedSessions = () => {
        const rows = ctx.sessions.list.getSnapshot()
        const ids = new Set(rows.ids)
        for (const id of rows.ids) {
          const held = ownReferences.has(id)
          const wanted = !overlay.hidden && rows.byId[id]?.running === true && (held || ctx.sessions.binding(id) === undefined)
          if (wanted && !held) {
            try {
              const reference = ctx.sessions.retain(id, { source: SESSION_SOURCE })
              void reference.ready.catch(() => {})
              ownReferences.set(id, reference)
            } catch { /* the Session is not retainable right now */ }
          } else if (!wanted && held) {
            ownReferences.get(id).release()
            ownReferences.delete(id)
          }
        }
        for (const [id, reference] of ownReferences) {
          if (ids.has(id)) continue
          reference.release()
          ownReferences.delete(id)
        }
      }

      const syncLiveSessions = () => {
        if (overlay.hidden || disposed) return
        syncObservedSessions()
        const ids = ctx.sessions.list.getSnapshot().ids
        const present = new Set(ids)
        for (const id of ids) {
          const binding = ctx.sessions.binding(id)
          let record = liveSessions.get(id)
          // Rebuild when the observable source appears or disappears, and when a
          // same-id generation replaced the borrowed binding.
          if (record !== undefined && record.binding !== binding) {
            detachLiveSession(record)
            record = undefined
          }
          if (record === undefined) {
            let chat
            if (binding !== undefined) {
              try { chat = ctx.uiConversation.binding(id).target('chat') } catch { chat = undefined }
            }
            liveSessions.set(id, {
              binding,
              chat,
              // `target('chat')` is the only reader that activates the view
              // target: its snapshot stays undefined until something subscribes.
              unsubscribers: chat === undefined
                ? []
                : [chat.subscribe(() => publishLiveSession(id)), binding.session.subscribe(() => publishLiveSession(id))],
            })
          }
        }
        for (const [id, record] of liveSessions) {
          if (present.has(id)) continue
          detachLiveSession(record)
          liveSessions.delete(id)
        }
      }
      // Always runs after `syncLiveSessions`, so a newly attached Session gets
      // its first report here rather than publishing twice on the same sync.
      const publishLiveSessions = () => { for (const id of liveSessions.keys()) publishLiveSession(id) }
      const sameSnapshot = (a, b) => a !== null && a.size === b.size && [...b].every(([id, value]) => a.get(id) === value)
      const syncBatches = snapshot => {
        const batches = []
        let sessions = []
        let removedSessionIds = []
        const envelopeBytes = encoder.encode('{"sessions":[],"removedSessionIds":[]}').length
        let bytes = envelopeBytes
        const flush = () => {
          if (sessions.length + removedSessionIds.length === 0) return
          batches.push({ sessions, removedSessionIds, body: `{"sessions":[${sessions.map(entry => entry[1]).join(',')}],"removedSessionIds":[${removedSessionIds.map(id => JSON.stringify(id)).join(',')}]}` })
          sessions = []
          removedSessionIds = []
          bytes = envelopeBytes
        }
        const append = (value, removal) => {
          const encoded = removal ? JSON.stringify(value) : value[1]
          const size = encoder.encode(encoded).length
          if (envelopeBytes + size > SYNC_BATCH_BYTES) {
            // Stable machine marker: retry logic must never depend on the
            // displayed (and localized) message text.
            const error = new Error(t('单条会话信息过大'))
            error.code = 'SYNAPSE_ROW_TOO_LARGE'
            throw error
          }
          const list = removal ? removedSessionIds : sessions
          const comma = list.length === 0 ? 0 : 1
          if (bytes + comma + size > SYNC_BATCH_BYTES) flush()
          const target = removal ? removedSessionIds : sessions
          bytes += size + (target.length === 0 ? 0 : 1)
          target.push(value)
        }
        for (const [id, metadata] of snapshot) {
          if (acknowledgedSessions.get(id) !== metadata || uncertainSessions.has(id)) append([id, metadata], false)
        }
        for (const id of new Set([...acknowledgedSessions.keys(), ...uncertainSessions])) {
          if (!snapshot.has(id)) append(id, true)
        }
        flush()
        return batches
      }
      const scheduleSync = delay => {
        if (disposed || syncTimer || syncInFlight) return
        syncTimer = window.setTimeout(() => {
          syncTimer = 0
          void flushSessions()
        }, delay)
      }
      const flushSessions = async () => {
        if (disposed || syncInFlight) return
        syncPending = false
        const snapshot = new Map(sessionSnapshot(ctx).map(session => [session.id, JSON.stringify(session)]))
        if (sameSnapshot(blockedSnapshot, snapshot)) return
        blockedSnapshot = null
        syncInFlight = true
        let retry = false
        let failure = null
        try {
          for (const batch of syncBatches(snapshot)) {
            if (disposed) return
            for (const [id] of batch.sessions) uncertainSessions.add(id)
            for (const id of batch.removedSessionIds) uncertainSessions.add(id)
            const controller = new AbortController()
            syncController = controller
            const timeout = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS)
            try {
              const response = await fetch('synapse/api/sessions/sync', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: batch.body, signal: controller.signal,
              })
              // Consume success AND error bodies before reusing the connection.
              await response.text()
              if (!response.ok) {
                const error = new Error(t('会话同步失败（HTTP {status}）', { status: response.status }))
                error.retryable = response.status === 408 || response.status === 429 || response.status >= 500
                throw error
              }
              if (disposed || controller.signal.aborted) throw new Error(t('会话同步已中断'))
              for (const [id, metadata] of batch.sessions) {
                acknowledgedSessions.set(id, metadata)
                uncertainSessions.delete(id)
              }
              for (const id of batch.removedSessionIds) {
                acknowledgedSessions.delete(id)
                uncertainSessions.delete(id)
              }
            } finally {
              window.clearTimeout(timeout)
              controller.abort()
              syncController = null
            }
          }
          syncRetryDelay = 1_000
        } catch (error) {
          if (disposed) return
          failure = error
          // Oversized local metadata and stable 4xx failures need a changed
          // catalog or an explicit reopen, rather than an endless request loop.
          retry = error.retryable !== false && error.code !== 'SYNAPSE_ROW_TOO_LARGE'
          if (!retry) blockedSnapshot = snapshot
        } finally {
          syncInFlight = false
          if (!disposed) {
            if (failure !== null) {
              console.warn('Synapse:', failure.message)
              send('synapse:bridge-error', { message: failure.message })
            }
            if (retry) {
              scheduleSync(syncRetryDelay)
              syncRetryDelay = Math.min(syncRetryDelay * 2, 30_000)
            } else if (syncPending) scheduleSync(SYNC_DELAY_MS)
          }
        }
      }
      const syncSessions = () => {
        if (disposed) return
        syncPending = true
        scheduleSync(SYNC_DELAY_MS)
      }
      const resumeSync = () => {
        blockedSnapshot = null
        syncRetryDelay = 1_000
        window.clearTimeout(syncTimer)
        syncTimer = 0
        syncSessions()
      }
      const syncTheme = () => {
        const dark = document.body?.hasAttribute?.('data-ds-dark-theme') === true
        send('synapse:theme', { dark })
      }
      const syncCurrentSession = () => {
        syncSessions()
        syncLiveSessions()
        publishLiveSessions()
        if (!overlay.hidden) {
          syncTheme()
          send('synapse:workspaces', { workspaces: workspaceSnapshot(ctx), archivedSessionIds: archivedSessionIds(ctx) })
          send('synapse:current-session', { session: currentSession(ctx) })
        }
      }
      let mapOpenFallback = 0
      let mapOpening = false
      const showMapOverlay = () => {
        window.clearTimeout(mapOpenFallback)
        mapOpening = false
        overlay.hidden = false
        overlay.classList.remove('is-opening')
        resumeSync()
        syncCurrentSession()
        syncHostSidebar(true)
        syncHostChrome()
      }
      const open = () => {
        window.clearTimeout(mapOpenFallback)
        mapOpening = true
        setView('map')
        // Keep the iframe laid out while hidden so its canvas can receive a
        // real scroll offset. display:none would clamp scrollTop back to zero.
        overlay.hidden = false
        overlay.classList.add('is-opening')
        resumeSync()
        syncHostSidebar(true)
        syncHostChrome()
        window.requestAnimationFrame(() => {
          send('synapse:map-opened')
          syncCurrentSession()
        })
        mapOpenFallback = window.setTimeout(showMapOverlay, 300)
      }
      const onFrameLoad = () => {
        syncCurrentSession()
        syncHostSidebar(true)
        syncHostChrome()
        ensureDragHole()
        if (mapOpening) send('synapse:map-opened')
      }
      const onMessage = event => {
        if (event.origin !== location.origin || event.data?.source !== 'dsh-synapse') return
        if (event.data.type === 'synapse:close') return close()
        if (event.data.type === 'synapse:map-ready') {
          showMapOverlay()
          syncHostSidebar(true)
          syncHostChrome()
          ensureDragHole()
          return
        }
        if (event.data.type === 'synapse:toggle-host-sidebar') {
          try {
            if (typeof ctx.layout?.toggleSidebar === 'function') ctx.layout.toggleSidebar()
            else findHostSidebarToggle()?.click()
          } catch { /* host DOM/API fallback already attempted */ }
          return
        }
        if (event.data.type === 'synapse:request-current') {
          send(overlay.hidden ? 'synapse:map-closed' : 'synapse:map-visible')
          publishLiveSessions()
          send('synapse:workspaces', { workspaces: workspaceSnapshot(ctx), archivedSessionIds: archivedSessionIds(ctx) })
          return send('synapse:current-session', { session: currentSession(ctx) })
        }
        if (event.data.type === 'synapse:open-session') {
          // 0.1.7 moved navigation out of the Session Controller: selecting a
          // Session and showing its Conversation is one Workspace UI action.
          try { ctx.uiWorkspace.openSession(event.data.sessionId); close() } catch { send('synapse:bridge-error', { message: t(NO_SESSION) }) }
          // Best-effort anchor to the requested turn: chat nodes expose their
          // source event seq (anchorSeq) and render with data-chat-anchor-key,
          // so resolve seq -> node key -> scroll once the view materializes.
          const seq = event.data.seq
          if (Number.isInteger(seq)) {
            // Set once, on the first attempt where the chat target exists. A
            // 300 ms first attempt can run before the conversation view attaches.
            let loadRequested = false
            const tryScroll = attempt => {
              // The chat target appears only once the conversation view attaches.
              // A non-running Session can still have an empty record at this
              // point; refresh it instead of dereferencing record.chat blindly.
              if (disposed) return
              // The map is now closed: borrow the conversation's own binding
              // for this jump without reattaching background subscriptions.
              const binding = ctx.sessions.binding(event.data.sessionId)
              let chat
              if (binding !== undefined) {
                try { chat = ctx.uiConversation.binding(event.data.sessionId).target('chat') } catch { /* retry after the view attaches */ }
              }
              if (chat === undefined) {
                if (attempt < 5) window.setTimeout(() => tryScroll(attempt + 1), 500)
                return
              }
              let key = undefined
              for (const node of chat.getSnapshot()?.nodes.values() ?? []) {
                if (node.anchorSeq === seq) { key = node.key; break }
              }
              if (key !== undefined) {
                const row = document.querySelector(`[data-chat-anchor-key="${CSS.escape(key)}"]`)
                if (row instanceof HTMLElement) row.scrollIntoView({ block: 'start' })
                return
              }
              // The requested turn may sit outside the loaded window; the jump
              // loader lives on the Session binding, not on the live record.
              // paging history back through the seq, then the retry reads the
              // rebuilt node set.
              const loadThrough = binding?.session?.loadThrough
              if (!loadRequested && typeof loadThrough === 'function') {
                loadRequested = true
                try { void loadThrough.call(binding.session, seq).catch(() => {}) } catch { /* keep retrying the anchor */ }
              }
              if (attempt < 5) window.setTimeout(() => tryScroll(attempt + 1), 500)
            }
            window.setTimeout(() => tryScroll(0), 300)
          }
          return
        }
        if (event.data.type === 'synapse:activate-session') {
          // Bidirectional current-session sync: switch DSH's current session
          // without closing the map; the sessions-list subscription re-sends
          // synapse:current-session so the map follows the new highlight.
          try { ctx.uiWorkspace.openSession(event.data.sessionId) } catch { send('synapse:bridge-error', { message: t(NO_SESSION) }) }
          return
        }
        if (event.data.type === 'synapse:archive-session') {
          // One archive set only: archive through the Workspace action so DSH's
          // sidebar and this map agree, then acknowledge the request so the map
          // can hide the card instead of silently diverging (#21 / #19).
          const sessionId = event.data.sessionId
          const requestId = event.data.requestId
          if (typeof sessionId !== 'string' || sessionId === '') return
          if (typeof ctx.workspaces.archiveSession !== 'function') {
            return send('synapse:bridge-error', { requestId, message: t('当前 DSH 版本不支持归档接口') })
          }
          Promise.resolve()
            .then(() => ctx.workspaces.archiveSession(sessionId))
            .then(() => {
              send('synapse:archived-session', { requestId, sessionId })
              send('synapse:workspaces', { workspaces: workspaceSnapshot(ctx), archivedSessionIds: archivedSessionIds(ctx) })
            })
            .catch(error => {
              send('synapse:bridge-error', { requestId, message: t('DSH 归档失败：{error}', { error: error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error) }) })
            })
          return
        }
        if (event.data.type === 'synapse:fork-session') {
          const atSeq = Number.isInteger(event.data.atSeq) ? event.data.atSeq : undefined
          ctx.sessions.fork({ sessionId: event.data.sessionId, atSeq, increaseTitle: true }).then(id => {
            const snapshot = ctx.sessions.list.getSnapshot()
            send('synapse:forked-session', { requestId: event.data.requestId, session: { id, title: snapshot.byId[id]?.displayTitle ?? t('DSH 分支') } })
          }).catch(() => { send('synapse:bridge-error', { message: t('DSH 分支创建失败，请确认源会话已经完成当前轮次') }) })
          return
        }
        if (event.data.type === 'synapse:send-message') {
          const text = typeof event.data.text === 'string' ? event.data.text.trim() : ''
          if (text === '') return send('synapse:bridge-error', { requestId: event.data.requestId, message: t('消息不能为空') })
          prompt(event.data.sessionId, text).then(() => {
            send('synapse:message-sent', { requestId: event.data.requestId, sessionId: event.data.sessionId })
          }).catch(error => {
            send('synapse:bridge-error', { requestId: event.data.requestId, message: error instanceof Error ? error.message : t('DSH 消息发送失败') })
          })
          return
        }
        if (event.data.type === 'synapse:create-session') {
          const workspaceId = typeof event.data.workspaceId === 'string' && event.data.workspaceId !== '' && event.data.workspaceId !== 'dsh-ungrouped' ? event.data.workspaceId : undefined
          const cwd = typeof event.data.cwd === 'string' && event.data.cwd !== '' ? event.data.cwd : undefined
          const create = workspaceId === undefined ? ctx.sessions.create(cwd === undefined ? {} : { cwd }) : ctx.sessions.create({ workspaceId })
          create.then(id => {
            const snapshot = ctx.sessions.list.getSnapshot()
            send('synapse:created-session', { requestId: event.data.requestId, session: { id, title: snapshot.byId[id]?.displayTitle ?? t('新会话'), cwd: snapshot.byId[id]?.cwd ?? cwd ?? null } })
          }).catch(() => { send('synapse:bridge-error', { requestId: event.data.requestId, message: t('DSH 会话创建失败，请先在 DSH 选择工作目录') }) })
        }
      }
      const onKeyDown = event => {
        // Escape is owned by the map even while the host switch has focus.
        // Forward it to the iframe's ordered dismiss path; leave via the pill.
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !overlay.hidden) {
          event.preventDefault()
          send('synapse:escape')
        }
      }
      // Follow DSH's live theme switch: body[data-ds-dark-theme] is the web
      // client's dark-mode signal, mirrored into the map iframe via synapse:theme.
      const themeObserver = typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => syncTheme())
      if (themeObserver !== null && document.body) {
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
      }
      const unsubscribeSessions = ctx.sessions.list.subscribe(syncCurrentSession)
      const unsubscribeWorkspaces = ctx.workspaces.list.subscribe(syncCurrentSession)
      dialogButton.addEventListener('click', close)
      mapButton.addEventListener('click', open)
      frame.addEventListener('load', onFrameLoad)
      window.addEventListener('message', onMessage)
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('storage', onLocaleStorage)
      ctx.effect(() => () => {
        disposed = true
        window.clearTimeout(syncTimer)
        window.clearTimeout(mapOpenFallback)
        syncController?.abort()
        dialogButton.removeEventListener('click', close)
        mapButton.removeEventListener('click', open)
        frame.removeEventListener('load', onFrameLoad)
        window.removeEventListener('message', onMessage)
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('storage', onLocaleStorage)
        window.removeEventListener('resize', keepSwitchInView)
        themeObserver?.disconnect()
        unsubscribeSessions()
        unsubscribeWorkspaces()
        clearLiveSessions()
        acknowledgedSessions.clear()
        uncertainSessions.clear()
        window.clearTimeout(convergeSwitchLater)
        hostSidebarObserver.disconnect()
        fullscreenObserver.disconnect()
        removeDragHole()
        window.removeEventListener('resize', onWindowResize)
        host.remove()
        style.remove()
      }, 'synapse: web workspace switch')
    }
    return module.exports
  },
})
