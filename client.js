/**
 * Client half of the T3 model picker.
 *
 * A port of the model selector from T3 Code
 * (https://github.com/pingdotgg/t3code), by the T3 Code authors under MIT.
 * The shape, the search ranking, the favorites model, and the jump chords are
 * theirs; only the data underneath is DeepSeek Harness's.
 *
 * Registers a second occupant of the composer's `conversation.input.model`
 * seat at priority -1, so it shadows the shipped ModelSelect (same cell,
 * different priority = shadowing). Local Sessions use the native directory
 * with Zen's virtual groups removed. Remote Sessions read and write through
 * the Zen route for their own Session, using that Host's original model IDs.
 *
 * The compact picker shares one ranked list between search, navigation and
  * jump shortcuts. The composer shows the model ID and effort inline, with
  * speed and context window controls in the composer dock. All controls still
  * use one session-bound draft, permissions and submission guard.
 */

window.__ModuleLoader__.load({
  id: 'dsh-t3-model-picker',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { Button, IconWarningOutlineRegular, Modal, Toast } = require('@deepseek-ai/dsh-client-ui-primitives/client')

    const h = React.createElement
    const {
      useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React

    /** Dictionary namespace owned by this plugin. */
    const NS = 't3ModelPicker'

    const FAVORITES_NAMESPACE = 't3-model-picker'
    const LEGACY_FAVORITES_KEY = 'dsh.t3-model-picker.favorites.v1'
    const REMOTE_PROVIDER = /^zr~([0-9a-f]{8})~/u
    const SESSION_HOST_ROUTE = '/_dsh/zen-remote/client/session-host'
    const EMPTY_LIST = []
    const EMPTY_PENDING = new Set()
    const TRIGGER_PRESENTATION_CACHE = new Map()

    function originalProvider(provider) {
      return typeof provider === 'string' && provider.length > 0 && !provider.startsWith('zr~')
    }

    /** Number of models reachable through the jump chord (Cmd/Ctrl+1..9). */
    const JUMP_COUNT = 9

    /** Score subtracted from a favorite so favorites win near-ties (T3's boost). */
    const FAVORITE_SCORE_BOOST = 24

    const EN = {
      'trigger.fallback': 'Select model',
      'trigger.loading': 'Loading models…',
      'trigger.aria': 'Select model, current {model}',
      'trigger.ariaEffort': 'Select model, current {model}, reasoning effort {effort}',
      'badge.unavailable': 'Unavailable',
      'search.placeholder': 'Search all sources',
      'search.clear': 'Clear search',
      'model.copy': 'Copy model ID: {id}',
      'model.copied': 'Model ID copied',
      'model.copyFailed': 'Could not copy the model ID',
      'model.touchCopy': 'Hold to copy ID',
      'model.recent': 'Recently used',
      'panel.aria': 'Model picker',
      'rail.aria': 'Providers',
      'rail.all': 'All providers',
      'favorite.add': 'Add to favorites',
      'favorite.remove': 'Remove from favorites',
      'error.favoritesLoad': 'Could not load or import model favorites: {message}',
      'error.favoritesSave': 'Could not save model favorites: {message}',
      'error.favoritesUnavailable': 'Model favorites are unavailable in this profile.',
      'favorite.saving': 'Saving favorite…',
      'favorite.readOnly': 'Favorites are read-only.',
      'error.favoritesInterrupted': 'The connection changed while saving favorites. Check the saved list and try again.',
      'empty.models': 'No models found',
      'status.loading': 'Loading models…',
      'error.load': 'Catalog failed to load: {message}',
      'error.action': 'Model selection failed: {message}',
      'error.sessionInUse': 'This session is already in use, possibly by another running DSH instance (such as dsh web or the desktop app). Quit other running DSH instances and try again.',
      'action.retry': 'Retry',
      'action.dismiss': 'Dismiss',
      'effort.row': 'Reasoning effort',
      'effort.providerDefault': 'Default',
      'speed.row': 'Speed',
      'speed.standard': 'Standard',
      'speed.fast': 'Fast',
      'speed.ultrafast': 'Ultrafast',
      'contextWindow.row': 'Context window',
      'contextWindow.short': '{count}K',
      'contextWindow.tokens': '{count} tokens',
      'warning.windowRejected': 'Could not reduce the context window to {target} tokens. Kept {retained} tokens. {reason}',
      'warning.windowUnavailable': 'This host cannot check the smaller window while the session is running.',
      'warning.windowMeasurementFailed': 'The host could not measure the model request.',
      'warning.windowOverBudget': 'The model request does not fit in the smaller window.',
      'warning.windowUnknown': 'The host could not use the smaller window.',
      'status.switchingModel': 'Switching model…',
      'status.controlsLoading': 'Loading session controls…',
      'status.controlsIdleOnly': 'These settings are unavailable during this run. Reopen the picker to retry or wait until the session is idle.',
      'status.draftControls': 'Close to save changes. Press Esc to discard.',
      'error.controlsChanged': 'The model or its available settings changed. Reopen the picker to review your changes.',
      'status.controlsUnavailable': 'Session controls are unavailable. Check the connection and session permissions.',
      'status.modelUnavailable': 'This model is unavailable. Refresh the catalog or select another model.',
      'status.singleEffort': 'Only one reasoning level is available.',
      'status.teamSaving': 'Saving teamwork settings…',
      'trigger.controlsError': 'Session controls unavailable. Open the model picker to retry.',
      'trigger.controlsStale': 'Showing the last confirmed session controls. Open the model picker to retry.',
      'error.sessionInactive': 'The session is not active yet.',
      'error.controlsLoad': 'Could not load session controls: {message}',
      'error.controlsSave': 'Could not save session controls: {message}',
      'error.controlsSendBlocked': 'Open the model picker to restore or discard unsaved settings before sending. {message}',
      'action.restoreControls': 'Restore unsaved changes',
      'action.discardControls': 'Discard unsaved changes',
      'trigger.control': '{label} {value}',
      'error.controlsInvalid': 'Invalid session controls response',
      'error.controlsTimeout': 'Request timed out',
      'team.label': 'Agent Teams',
      'team.settings': 'Team settings',
      'team.description': 'Agents can coordinate work with a shared task board in this session. This can increase token usage.',
      'team.disableTitle': 'Disable agent teamwork?',
      'team.disableDescription': 'Disabling agent teamwork during a conversation stops the use of shared task tools and team coordination instructions.',
      'team.disableWarning': 'Disabling it may affect cache reuse, increase subsequent token usage and costs, and affect collaboration on the current task.',
      'team.disableConfirm': 'Disable',
      'team.disableCancel': 'Cancel',
      'team.disableClose': 'Close',
      'team.failed': 'Could not save agent teamwork: {message}',
      'warning.groupLoad': '{name} failed to load: {message}',
      'shortcut.aria': 'Shortcut {label}',
    }

    const ZH = {
      'trigger.fallback': '选择模型',
      'trigger.loading': '正在加载模型…',
      'trigger.aria': '选择模型，当前 {model}',
      'trigger.ariaEffort': '选择模型，当前 {model}，思考强度 {effort}',
      'badge.unavailable': '不可用',
      'search.placeholder': '搜索全部来源',
      'search.clear': '清空搜索',
      'model.copy': '复制模型 ID · {id}',
      'model.copied': '已复制模型 ID',
      'model.copyFailed': '未能复制模型 ID',
      'model.touchCopy': '长按复制 ID',
      'model.recent': '最近使用',
      'panel.aria': '模型选择器',
      'rail.aria': '提供方',
      'rail.all': '所有提供商',
      'favorite.add': '添加收藏',
      'favorite.remove': '取消收藏',
      'error.favoritesLoad': '无法加载或导入模型收藏：{message}',
      'error.favoritesSave': '无法保存模型收藏：{message}',
      'error.favoritesUnavailable': '当前 profile 无法使用模型收藏。',
      'favorite.saving': '正在保存收藏…',
      'favorite.readOnly': '收藏当前为只读。',
      'error.favoritesInterrupted': '保存收藏时连接已变更，请检查收藏列表后重试。',
      'empty.models': '没有匹配的模型',
      'status.loading': '正在加载模型…',
      'error.load': '模型目录加载失败：{message}',
      'error.action': '模型切换失败：{message}',
      'error.sessionInUse': '当前会话已被占用，可能是其他正在运行的 DSH 导致的（如其他 dsh web、桌面端），请退出其他正在运行的 DSH 后重试。',
      'action.retry': '重试',
      'action.dismiss': '关闭提示',
      'effort.row': '思考强度',
      'effort.providerDefault': '默认',
      'speed.row': '速度',
      'speed.standard': '标准',
      'speed.fast': '快速',
      'speed.ultrafast': '极速',
      'contextWindow.row': '上下文窗口',
      'contextWindow.short': '{count}K',
      'contextWindow.tokens': '{count} tokens',
      'warning.windowRejected': '无法将上下文窗口缩小到 {target} tokens，仍使用 {retained} tokens。{reason}',
      'warning.windowUnavailable': '当前 Host 无法在会话运行时检查缩小后的窗口。',
      'warning.windowMeasurementFailed': 'Host 无法估算本次模型请求的用量。',
      'warning.windowOverBudget': '本次模型请求超出了缩小后的窗口。',
      'warning.windowUnknown': 'Host 无法使用缩小后的窗口。',
      'status.switchingModel': '正在切换模型…',
      'status.controlsLoading': '正在加载会话控件…',
      'status.controlsIdleOnly': '运行中暂时无法调整这些设置。请重新打开菜单重试，或等会话空闲后再试。',
      'status.draftControls': '关闭菜单保存更改，按 Esc 放弃。',
      'error.controlsChanged': '模型或可用设置已变化，请重新打开菜单检查未保存的更改。',
      'status.controlsUnavailable': '会话设置暂不可用，请检查连接和会话权限。',
      'status.modelUnavailable': '当前模型不可用，请刷新模型目录或选择其他模型。',
      'status.singleEffort': '当前模型只提供一个推理档位。',
      'status.teamSaving': '正在保存团队协作设置…',
      'trigger.controlsError': '会话设置未加载，请打开模型菜单重试。',
      'trigger.controlsStale': '刷新失败，当前显示上次确认的会话设置。请打开模型菜单重试。',
      'error.sessionInactive': '会话尚未激活。',
      'error.controlsLoad': '会话控件加载失败：{message}',
      'error.controlsSave': '会话设置保存失败：{message}',
      'error.controlsSendBlocked': '请打开模型菜单，恢复或放弃未保存的设置后再发送。{message}',
      'action.restoreControls': '恢复未保存的更改',
      'action.discardControls': '放弃未保存的更改',
      'trigger.control': '{label} {value}',
      'error.controlsInvalid': '会话控件返回的数据无效',
      'error.controlsTimeout': '请求超时',
      'team.label': 'Agent Teams',
      'team.settings': '团队设置',
      'team.description': '智能体可以在当前会话中通过共享任务板协调分工和进度，这可能会增加 token 用量。',
      'team.disableTitle': '确认停用智能体团队协作？',
      'team.disableDescription': '对话过程中停用智能体团队协作，将停止共享任务工具和团队协调指令。',
      'team.disableWarning': '停用后可能影响缓存复用、增加后续 token 用量与开销，并影响当前任务的协作效果。',
      'team.disableConfirm': '确认停用',
      'team.disableCancel': '取消',
      'team.disableClose': '关闭',
      'team.failed': '无法保存智能体团队协作设置：{message}',
      'warning.groupLoad': '{name} 加载失败：{message}',
      'shortcut.aria': '快捷键 {label}',
    }

    // ---------------------------------------------------------------- search

    /** Lowercase and trim; the scoring tiers expect pre-normalized inputs. */
    function normalize(value) {
      return typeof value === 'string' ? value.trim().toLowerCase() : ''
    }

    /** Subsequence score with first-index, gap, span, and length penalties. */
    function scoreSubsequence(value, query) {
      if (query === '') return 0
      let queryIndex = 0
      let firstMatchIndex = -1
      let previousMatchIndex = -1
      let gapPenalty = 0
      for (let valueIndex = 0; valueIndex < value.length; valueIndex += 1) {
        if (value[valueIndex] !== query[queryIndex]) continue
        if (firstMatchIndex === -1) firstMatchIndex = valueIndex
        if (previousMatchIndex !== -1) gapPenalty += valueIndex - previousMatchIndex - 1
        previousMatchIndex = valueIndex
        queryIndex += 1
        if (queryIndex === query.length) {
          const spanPenalty = valueIndex - firstMatchIndex + 1 - query.length
          return firstMatchIndex * 2 + gapPenalty * 3 + spanPenalty + lengthPenalty(value, query)
        }
      }
      return null
    }

    function lengthPenalty(value, query) {
      return Math.min(64, Math.max(0, value.length - query.length))
    }

    function boundaryIndex(value, query, markers) {
      let best = null
      for (const marker of markers) {
        const at = value.indexOf(marker + query)
        if (at === -1) continue
        const index = at + marker.length
        if (best === null || index < best) best = index
      }
      return best
    }

    function scoreQueryMatch(input) {
      const { value, query } = input
      if (value === '' || query === '') return null
      if (value === query) return input.exactBase
      if (value.startsWith(query)) return input.prefixBase + lengthPenalty(value, query)
      const boundary = boundaryIndex(value, query, [' ', '-', '_', '/'])
      if (boundary !== null) return input.boundaryBase + boundary * 2 + lengthPenalty(value, query)
      const includes = value.indexOf(query)
      if (includes !== -1) return input.includesBase + includes * 2 + lengthPenalty(value, query)
      if (input.fuzzyBase !== undefined && query.length >= 3) {
        const fuzzy = scoreSubsequence(value, query)
        if (fuzzy !== null) return input.fuzzyBase + fuzzy
      }
      return null
    }

    /** Concatenated searchable text; also the deterministic tie-breaker. */
    function searchText(row) {
      return normalize([
        row.model.name, row.model.id, row.model.description, row.provider, row.providerName,
      ].filter(value => typeof value === 'string' && value.length > 0).join(' '))
    }

    /** Tiered tokenized score over the row's searchable fields; null means no match. */
    function scoreRow(row, query) {
      const tokens = normalize(query).split(/\s+/).filter(token => token.length > 0)
      if (tokens.length === 0) return 0
      const name = normalize(row.model.name)
      const description = normalize(row.model.description)
      const provider = normalize(row.provider)
      const providerName = normalize(row.providerName)
      const combined = searchText(row)
      const fields = description === ''
        ? [name, normalize(row.model.id), provider, providerName, combined]
        : [name, normalize(row.model.id), description, provider, providerName, combined]
      let score = 0
      for (const token of tokens) {
        let best = null
        for (let index = 0; index < fields.length; index += 1) {
          const value = fields[index]
          if (value === '') continue
          const fieldScore = scoreQueryMatch({
            value,
            query: token,
            exactBase: index * 10,
            prefixBase: index * 10 + 2,
            boundaryBase: index * 10 + 4,
            includesBase: index * 10 + 6,
            ...(token.length >= 3 ? { fuzzyBase: index * 10 + 100 } : {}),
          })
          if (fieldScore !== null && (best === null || fieldScore < best)) best = fieldScore
        }
        if (best === null) return null
        score += best
      }
      return row.favorite ? score - FAVORITE_SCORE_BOOST : score
    }

    // ------------------------------------------------------------- shortcuts

    /** Whether this platform renders the Command glyph. */
    function isCommandPlatform() {
      const platform = typeof navigator === 'undefined' ? '' : String(navigator.platform ?? '')
      return /mac|iphone|ipad|ipod/i.test(platform)
    }

    /** The Cmd/Ctrl+N label for the Nth (0-based) jump slot. */
    function jumpLabel(index) {
      return `${isCommandPlatform() ? '⌘' : 'Ctrl+'}${index + 1}`
    }

    /** The jump index for a keydown event, or null. */
    function jumpIndexFromEvent(event) {
      const primary = isCommandPlatform() ? event.metaKey : event.ctrlKey
      if (!primary || event.shiftKey || event.altKey) return null
      if (!/^[1-9]$/u.test(event.key)) return null
      return Number(event.key) - 1
    }

    /** The Cmd/Ctrl+Shift+M label for the open/close chord. */
    function toggleLabel() {
      return isCommandPlatform() ? '⌘⇧M' : 'Ctrl+Shift+M'
    }

    /**
     * Whether a keydown is the open/close chord: Cmd/Ctrl+Shift+M, with no Alt
     * beside it and no auto-repeat, so holding the chord does not flicker the
     * card. Shift is part of the chord, which keeps the bare Cmd/Ctrl+M text
     * binding in the composer working.
     */
    function isToggleChord(event) {
      const primary = isCommandPlatform() ? event.metaKey : event.ctrlKey
      if (!primary || !event.shiftKey || event.altKey || event.repeat) return false
      return event.code === 'KeyM' || String(event.key).toLowerCase() === 'm'
    }

    // ----------------------------------------------------------- toggle chord

    /** Whether a node is in the document and actually laid out. */
    function isRendered(node) {
      return node?.isConnected === true && node.getClientRects().length > 0
    }

    /**
     * The mounted pickers, in mount order. The chord is document-wide and the
     * card has to answer it while closed, so one listener in `apply` serves
     * every seat. Prefer the visible seat in the focused composer or draft,
     * and use mount order when focus is outside those surfaces.
     */
    const mountedPickers = new Set()

    /** The picker the toggle chord drives, or null when none can take it. */
    function toggleTarget() {
      let target = null
      for (const picker of mountedPickers) {
        if (!picker.enabled()) continue
        if (picker.hasFocus()) return picker
        target = picker
      }
      return target
    }

    // ------------------------------------------------------------- favorites

    function favoriteAddress(provider, model) {
      const remote = REMOTE_PROVIDER.exec(provider)
      return { serverId: remote?.[1] ?? null, provider: remote ? provider.slice(remote[0].length) : provider, model }
    }

    function favoriteKey({ serverId, provider, model }) {
      return JSON.stringify([serverId ?? null, provider, model])
    }

    function readLegacyFavorites() {
      try {
        const raw = window.localStorage.getItem(LEGACY_FAVORITES_KEY)
        const entries = raw === null ? [] : JSON.parse(raw)
        return {
          raw,
          entries: Array.isArray(entries) ? entries
            .filter(entry => typeof entry?.provider === 'string' && entry.provider.length > 0
              && typeof entry.model === 'string' && entry.model.length > 0)
            .map(({ provider, model }) => favoriteAddress(provider, model)) : [],
        }
      } catch (error) {
        console.warn('[t3-model-picker] legacy favorites could not be read:', error)
        return { raw: null, entries: [] }
      }
    }

    function legacyImportReceipt(entries) {
      return JSON.stringify([...new Set(entries.map(favoriteKey))].sort())
    }

    function createFavoritesStore(report) {
      let connection
      let value = { entries: readLegacyFavorites().entries, writable: false, pending: new Set(), error: 'unavailable' }
      const listeners = new Set()
      const publish = (next) => {
        value = { ...next, pending: new Set(connection?.pending) }
        for (const listener of listeners) listener()
      }
      const requireOk = (result) => {
        if (result.ok) return result.value
        throw Object.assign(new Error(result.error.message), { code: result.error.code })
      }
      const enqueue = (target, operation) => {
        const run = target.queue.then(() => connection === target && operation())
        target.queue = run.catch(() => {})
        return run
      }
      const sync = async (target, change) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const document = requireOk(await target.settings.describe())
          if (connection !== target) return
          const section = document.namespaces.find(entry => entry.ns === FAVORITES_NAMESPACE)
          if (!Array.isArray(section?.value?.favorites) || !Number.isSafeInteger(section.revision)) {
            publish({ entries: readLegacyFavorites().entries, writable: false, error: 'unavailable' })
            return
          }
          const writable = document.writable === true && section.applies === 'live'
          const stored = section.value.favorites
          const legacy = readLegacyFavorites()
          if (!writable || (legacy.entries.length === 0 && change === undefined)) {
            publish({ entries: stored, writable, error: null })
            return
          }
          const imports = section.value.legacyFavoriteImports ?? []
          const receipt = legacy.entries.length === 0 ? undefined : legacyImportReceipt(legacy.entries)
          if (connection !== target) return
          const importing = receipt !== undefined && !imports.includes(receipt)
          const merged = new Map(stored.map(entry => [favoriteKey(entry), entry]))
          if (importing) {
            for (const entry of legacy.entries) merged.set(favoriteKey(entry), entry)
          }
          if (change !== undefined) {
            const { entry, selected } = change
            if (selected) merged.set(favoriteKey(entry), entry)
            else merged.delete(favoriteKey(entry))
          }
          const favorites = [...merged.values()]
          try {
            const confirmed = !importing && JSON.stringify(favorites) === JSON.stringify(stored) ? section
              : requireOk(await target.settings.update(FAVORITES_NAMESPACE, {
                favorites,
                ...(importing && { legacyFavoriteImports: [...imports, receipt] }),
              }, section.revision))
            if (connection !== target) return
            publish({ entries: confirmed.value.favorites, writable, error: null })
            if (legacy.entries.length > 0) {
              try {
                if (window.localStorage.getItem(LEGACY_FAVORITES_KEY) === legacy.raw) {
                  window.localStorage.removeItem(LEGACY_FAVORITES_KEY)
                }
              } catch (error) {
                console.warn('[t3-model-picker] legacy favorites could not be cleared:', error)
              }
            }
            return
          } catch (error) {
            if (connection !== target) return
            if (error.code === 'settings/conflict' && attempt < 2) continue
            publish({ entries: stored, writable, error: null })
            throw error
          }
        }
      }
      const refresh = () => {
        const target = connection
        if (target === undefined || target.refreshPending) return
        target.refreshPending = true
        void enqueue(target, async () => {
          target.refreshPending = false
          try {
            await sync(target)
          } catch (error) {
            if (connection === target) publish({ ...value, error })
          }
        })
      }
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        connect(settings) {
          const interrupted = connection?.pending.size > 0
          connection = settings === undefined ? undefined
            : { settings, queue: Promise.resolve(), refreshPending: false, pending: new Set() }
          publish({ ...value, writable: false, error: settings === undefined ? 'unavailable' : null })
          refresh()
          if (interrupted && settings !== undefined) report('error.favoritesInterrupted')
        },
        refresh,
        toggle(provider, model, selected) {
          const target = connection
          const entry = favoriteAddress(provider, model)
          const key = favoriteKey(entry)
          if (target === undefined || !value.writable || target.pending.has(key)) return
          target.pending.add(key)
          publish(value)
          void enqueue(target, () => sync(target, { entry, selected })).catch((error) => {
            if (connection === target) report('error.favoritesSave', error)
          }).finally(() => {
            target.pending.delete(key)
            if (connection === target) publish(value)
          })
        },
      }
    }

    // ----------------------------------------------------------- Session Host

    function localDirectoryState(state) {
      return {
        ...state,
        groups: state.groups.filter(group => originalProvider(group.id)),
        failures: state.failures.filter(failure => originalProvider(failure.id)),
        current: originalProvider(state.current?.provider) ? state.current : null,
      }
    }

    function originalSelection(selection) {
      if (!originalProvider(selection?.provider) || typeof selection.model !== 'string' || selection.model.length === 0) return null
      return {
        provider: selection.provider,
        model: selection.model,
        ...(validEffort(selection.reasoningEffort) && { reasoningEffort: selection.reasoningEffort }),
      }
    }

    function projectedSelection(projection, hostId, fallback) {
      const selection = projection?.next ?? projection?.lastUsed
      if (selection == null) return projection === undefined ? null : originalSelection(fallback)
      const parts = typeof selection.provider === 'string' && REMOTE_PROVIDER.exec(selection.provider)
      return parts?.[1] === hostId
        ? originalSelection({ ...selection, provider: selection.provider.slice(parts[0].length) })
        : null
    }

    async function requestSessionHost(sessionId, operation, signal, input) {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      const response = await fetch(SESSION_HOST_ROUTE, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ operation, sessionId, ...input }),
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: requestSignal,
      })
      const payload = await response.json().catch(() => undefined)
      requestSignal.throwIfAborted()
      if (response.ok && payload?.ok === true) return payload.value
      const { code, message } = payload?.error ?? {}
      throw Object.assign(new Error(message ?? code ?? `HTTP ${response.status}`), { code })
    }

    function createPickerStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        publish(next) {
          value = next
          for (const listener of listeners) listener()
        },
      }
    }

    const EMPTY_CATALOG = { value: null, error: null }
    const EMPTY_FAVORITES = { entries: EMPTY_LIST, pending: EMPTY_PENDING, writable: false, error: null }

    function createSessionHost(sessionId, report, selectChild) {
      const catalog = createPickerStore(EMPTY_CATALOG)
      const favoriteStore = createPickerStore(EMPTY_FAVORITES)
      let connection

      const load = () => {
        const target = connection
        if (target === undefined || target.loading) return
        target.loading = requestSessionHost(sessionId, 'modelCatalog', target.signal).then(value => {
          if (!Array.isArray(value?.groups) || !value.groups.every(group =>
            typeof group?.id === 'string' && Array.isArray(group.models)) || !Array.isArray(value.routableProviders)) {
            throw new Error('Invalid model catalog response')
          }
          if (!target.signal.aborted) catalog.publish({ value, error: null })
        }).catch(error => {
          if (!target.signal.aborted) catalog.publish({ value: null, error: error.message })
        }).finally(() => { target.loading = undefined })
      }

      const publishFavorites = (target, next) => {
        if (!target.signal.aborted) favoriteStore.publish({ ...next, pending: new Set(target.pending) })
      }
      const enqueueFavorites = (target, operation, input, onError) => {
        target.favoritesQueue = target.favoritesQueue.then(async () => {
          if (target.signal.aborted) return
          try {
            const value = await requestSessionHost(sessionId, operation, target.signal, input)
            if (!Array.isArray(value?.favorites)) throw new Error('Invalid favorites response')
            const entries = value.favorites.filter(entry => originalSelection(entry) !== null)
            publishFavorites(target, { entries, writable: true, error: null })
          } catch (error) {
            if (!target.signal.aborted) onError(error)
          }
        })
        return target.favoritesQueue
      }
      const favorites = {
        ...favoriteStore,
        refresh() {
          const target = connection
          if (target === undefined || target.refreshing) return
          target.refreshing = true
          void enqueueFavorites(target, 'getFavorites', undefined, error => {
            publishFavorites(target, { ...EMPTY_FAVORITES, error })
          }).finally(() => { target.refreshing = false })
        },
        toggle(provider, model, favorite) {
          const target = connection
          const key = favoriteKey({ provider, model })
          if (target === undefined || !favoriteStore.getSnapshot().writable || target.pending.has(key)
            || !originalProvider(provider)) return
          target.pending.add(key)
          publishFavorites(target, favoriteStore.getSnapshot())
          void enqueueFavorites(target, 'setFavorite', { provider, model, favorite }, error => {
            publishFavorites(target, { ...favoriteStore.getSnapshot(), writable: false, error })
            report('error.favoritesSave', error)
          }).finally(() => {
            target.pending.delete(key)
            publishFavorites(target, favoriteStore.getSnapshot())
          })
        },
      }
      return {
        catalog,
        favorites,
        connect() {
          const controller = new AbortController()
          connection = { signal: controller.signal, pending: new Set(), favoritesQueue: Promise.resolve() }
          load()
          favorites.refresh()
          return () => {
            controller.abort()
            connection = undefined
            catalog.publish(EMPTY_CATALOG)
            favoriteStore.publish(EMPTY_FAVORITES)
          }
        },
        load,
        async select(selection) {
          const signal = connection?.signal
          if (signal === undefined || !originalProvider(selection.provider)) throw new Error('Model selection unavailable')
          const value = selectChild === undefined
            ? await requestSessionHost(sessionId, 'selectSessionModel', signal, selection)
            : await selectChild(selection, signal)
          signal.throwIfAborted()
          const selected = originalSelection(value?.selected)
          if (selected?.provider !== selection.provider || selected.model !== selection.model
            || selected.reasoningEffort !== selection.reasoningEffort) {
            throw new Error('Invalid model selection response')
          }
          return selected
        },
      }
    }

    // ---------------------------------------------------------- availability

    /**
     * The Host catalog's routable provider list, which is what marks a
     * provider "Unavailable" in the picker. The shared model directory does
     * not carry it, so this reads the same `models/catalog` RPC once
     * per Host generation and refreshes on the events that can change it.
     *
     * @param remote - the client remote service.
     * @returns a snapshot store of `{ status, providers }`.
     */
    function createRoutableStore(remote) {
      let value = { status: 'idle', providers: [], controlsRevision: 0 }
      const listeners = new Set()
      let inflight
      let generation = 0
      const publish = (next) => {
        value = { ...value, ...next }
        for (const listener of [...listeners]) listener()
      }
      const load = () => {
        if (inflight !== undefined) return inflight
        const current = generation
        publish({ status: 'loading', providers: value.providers })
        inflight = Promise.resolve()
          .then(() => remote.models.catalog())
          .then((response) => {
            if (generation !== current) return
            if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
            publish({ status: 'ready', providers: response.value.routableProviders.filter(originalProvider) })
          })
          .catch((error) => {
            if (generation !== current) return
            console.warn('[t3-model-picker] provider availability unavailable:', error)
            publish({ status: 'error', providers: [] })
          })
          .finally(() => { if (generation === current) inflight = undefined })
        return inflight
      }
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        load,
        refresh() {
          generation += 1
          inflight = undefined
          publish({ controlsRevision: value.controlsRevision + 1 })
          void load()
        },
      }
    }

    // --------------------------------------------------------- session controls

    const SPEEDS = new Set(['standard', 'fast', 'ultrafast'])
    const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'])

    function record(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function validEffort(value) {
      return typeof value === 'string' && value.length > 0 && value.trim() === value
    }

    function validOptions(options, validate) {
      return Array.isArray(options) && options.every(validate) && new Set(options).size === options.length
    }

    function validControl(control, validate) {
      return record(control) && validOptions(control.options, validate) && control.options.includes(control.value)
    }

    // An empty successful response delegates to the provider's own model directory.
    // A missing extension is also normal on a native-only Host. Never infer this
    // from a failed read, a legacy controls payload or a Magpie batch refusal.
    function nativeControls(view) {
      return view === null || (record(view) && Object.keys(view).length === 0)
    }

    function draftControlValue(control, selected) {
      return control?.options.includes(selected) ? selected : control?.value
    }

    const WINDOW_REFRESH_MS = 1000
    const SEARCH_SETTLE_MS = 350
    const SESSION_INACTIVE = Symbol('session inactive')
    const SESSION_NOT_FOUND = Symbol('session not found')
    const inactiveSession = value => value === SESSION_INACTIVE || value === SESSION_NOT_FOUND
    const INACTIVE_RETRY_MS = [250, 750]
    const WINDOW_REASON_KEYS = new Map([
      ['unavailable', 'warning.windowUnavailable'],
      ['measurement-failed', 'warning.windowMeasurementFailed'],
      ['over-budget', 'warning.windowOverBudget'],
    ])

    function validTokens(tokens) {
      return Number.isSafeInteger(tokens) && tokens > 0
    }

    function validWindowEvent(event) {
      return record(event) && typeof event.id === 'string' && event.id.length > 0 && validTokens(event.target)
    }

    function validControls(value) {
      if (!record(value)) return false
      const { pendingWindow, windowWarning, contextWindow } = value
      return (value.batch === undefined || (value.batch === true && typeof value.revision === 'string'
          && (value.reasoningEffort === null || validEffort(value.reasoningEffort))))
        && (value.runningEdits === undefined || (typeof value.runningEdits === 'boolean' && value.batch === true))
        && (value.speed === undefined || validControl(value.speed, speed => SPEEDS.has(speed)))
        && (contextWindow === undefined || validControl(contextWindow, validTokens))
        && (value.efforts === undefined || validOptions(value.efforts, validEffort))
        && (pendingWindow === undefined || (value.runningEdits === true && validWindowEvent(pendingWindow)
          && contextWindow?.options.includes(pendingWindow.target) && pendingWindow.target < contextWindow.value))
        && (windowWarning === undefined || (value.runningEdits === true && pendingWindow === undefined
          && validWindowEvent(windowWarning) && typeof windowWarning.reason === 'string'
          && windowWarning.retained === contextWindow?.value && windowWarning.target < windowWarning.retained))
    }

    function controlValue(controls, field) {
      return field === 'reasoningEffort' ? controls?.reasoningEffort : controls?.[field]?.value
    }

    function rejectMatches(result, base, target) {
      const warning = result?.windowWarning
      return warning !== undefined && warning.id !== base?.windowWarning?.id
        && warning.target === target && warning.retained === result.contextWindow?.value
    }

    function candidateSettled(result, base) {
      const candidate = base?.pendingWindow
      return candidate !== undefined && result?.pendingWindow === undefined
        && (result?.contextWindow?.value === candidate.target
          || (result?.windowWarning?.id === candidate.id && rejectMatches(result, base, candidate.target)))
    }

    function rebaseWindowSettlement(base, latest) {
      if (base.runningEdits === true && latest?.runningEdits === true && candidateSettled(latest, base)
        && latest.speed?.value === base.speed?.value && latest.reasoningEffort === base.reasoningEffort
        && ['speed', 'contextWindow', 'efforts'].every((field) => {
          const options = view => field === 'efforts' ? view.efforts : view[field]?.options
          return JSON.stringify(options(latest)) === JSON.stringify(options(base))
        })) return latest
      return base
    }

    function confirmsChange(result, base, field, target, allowRunning) {
      if (field !== 'contextWindow' || !allowRunning) return controlValue(result, field) === target
      if (result.pendingWindow !== undefined) return result.pendingWindow.target === target
      return controlValue(result, field) === target || rejectMatches(result, base, target)
    }

    function remoteControlsAddress(sessionId, provider, model) {
      const session = REMOTE_PROVIDER.exec(sessionId)
      const remote = REMOTE_PROVIDER.exec(provider)
      if (session === null || remote === null || session[1] !== remote[1]) return null
      const original = provider.slice(remote[0].length)
      if (!sessionId.slice(session[0].length).trim() || !originalProvider(original) || !original.trim()
        || typeof model !== 'string' || !model.trim()) return null
      return { sessionId, provider, model }
    }

    // The session endpoint rejects inactive models. Ask Zen for read-only draft capabilities instead.
    async function describeModel(hostId, provider, model, signal) {
      const response = await fetch(new URL('/_dsh/zen-remote/new-conversation', document.baseURI), {
        method: 'POST', headers: { 'content-type': 'application/json' }, mode: 'same-origin', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        body: JSON.stringify({ hostId, modelControls: { provider, model } }),
      })
      if (response.status === 404 || response.status === 405) return {}
      const payload = await response.json()
      if (!response.ok || payload?.ok !== true || !record(payload.value)
        || (payload.value.efforts !== undefined && !validOptions(payload.value.efforts, validEffort))) {
        throw new Error('invalid-session-controls')
      }
      return payload.value
    }

    async function requestSessionControls(address, signal, change, base) {
      const remote = address.sessionId.startsWith('zr~')
      const path = remote ? '_dsh/zen-remote/model-controls' : 'api/magpie-session-controls'
      const url = new URL(path, document.baseURI)
      if (change === undefined) url.search = new URLSearchParams(address).toString()
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      const response = await fetch(url, {
        method: change === undefined ? 'GET' : 'POST',
        headers: { accept: 'application/json', ...change === undefined ? {} : { 'content-type': 'application/json' } },
        ...change === undefined ? {} : { body: JSON.stringify({ ...address, ...change }) },
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: requestSignal,
      })
      const payload = await response.json().catch(() => {
        requestSignal.throwIfAborted()
        return undefined
      })
      const hostError = payload?.ok === false && typeof payload.error === 'string' ? payload.error : undefined
      const gatewayError = remote && payload?.ok === false && typeof payload.error?.code === 'string' ? payload.error : undefined
      if (change === undefined) {
        const missingEndpoint = response.status === 404 || response.status === 405
        if (!remote && missingEndpoint && payload?.error === undefined) return null
        if (remote && missingEndpoint && (gatewayError?.code === 'remote-unsupported'
          || payload?.error === undefined)) return null
        if (remote && response.status === 404 && hostError === 'Session not found') return SESSION_NOT_FOUND
        if (response.status === 404 && hostError === 'Session is not active') return SESSION_INACTIVE
      }
      if (!response.ok || payload?.ok === false) {
        const error = new Error(hostError || gatewayError?.message || gatewayError?.code || `HTTP ${response.status}`)
        error.status = response.status
        error.code = gatewayError?.code
        error.rejected = (hostError !== undefined || gatewayError !== undefined) && response.status >= 400 && response.status < 500
        throw error
      }
      const values = change?.changes ?? (change === undefined ? {} : { [change.field]: change.value })
      if (payload?.ok !== true || !validControls(payload.value)
        || (change?.changes !== undefined && payload.value.batch !== true)
        || Object.entries(values).some(([field, value]) => !confirmsChange(payload.value, base, field, value, change?.allowRunning))) {
        throw new Error('invalid-session-controls')
      }
      return payload.value
    }

    function controlErrorMessage(error, t) {
      if (error === SESSION_INACTIVE) return t('error.sessionInactive')
      if (error?.message === 'stale-session-controls') return t('error.controlsChanged')
      if (error?.message === 'invalid-session-controls') return t('error.controlsInvalid')
      if (error?.name === 'TimeoutError') return t('error.controlsTimeout')
      if (error?.code === 'session/writer-held') return t('error.sessionInUse')
      return error?.message ?? String(error)
    }

    function createNoticeStore() {
      let notice = null
      let seq = 0
      const listeners = new Set()
      const publish = (value) => {
        notice = value
        for (const listener of listeners) listener()
      }
      return {
        getSnapshot: () => notice,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        report: (key, error) => publish({ seq: ++seq, key, error }),
        reportWindow: (window) => publish({ seq: ++seq, window }),
        dismiss: (current) => { if (notice === current) publish(null) },
      }
    }

    function PickerNotice({ notices, renderFactorySlot, t }) {
      const notice = useSnapshot(notices)
      if (notice === null) return null
      const text = notice.window === undefined ? t(notice.key, { message: controlErrorMessage(notice.error, t) })
        : t('warning.windowRejected', {
          target: notice.window.target,
          retained: notice.window.retained,
          reason: t(WINDOW_REASON_KEYS.get(notice.window.reason) ?? 'warning.windowUnknown'),
        })
      const onDone = () => notices.dismiss(notice)
      return renderFactorySlot?.('workspace.toast.content', { seq: notice.seq, text, tone: 'warning', onDone })
        ?? h(Toast, { key: notice.seq, text, icon: h(IconWarningOutlineRegular), onDone })
    }

    // This page-local cache carries trigger labels only. A live binding GET still
    // owns capabilities, write revisions and the submission guard.
    const MAX_REMOTE_DISPLAY_ENTRIES = 64

    function createRemoteControlDisplay() {
      const changes = createPickerStore(0)
      const routes = new Map()
      const entries = new Map()
      const triggerPresentations = new Map()
      let owner
      let defaultAuthority = {}
      let removalEpoch = 0
      const notify = () => changes.publish(changes.getSnapshot() + 1)
      const authority = sessionId => routes.get(REMOTE_PROVIDER.exec(sessionId)?.[1]) ?? defaultAuthority
      const grant = sessionId => owner !== undefined && authority(sessionId).epoch !== undefined ? authority(sessionId) : undefined
      const clearHost = serverId => {
        for (const id of entries.keys()) if (REMOTE_PROVIDER.exec(id)?.[1] === serverId) entries.delete(id)
      }
      const withdraw = serverId => {
        if (routes.get(serverId)?.blocked) return false
        routes.set(serverId, { blocked: true })
        clearHost(serverId)
        return true
      }
      const forget = sessionId => {
        const changed = entries.delete(sessionId) || triggerPresentations.delete(sessionId)
        if (changed) notify()
      }
      return {
        ...changes,
        grant,
        authority,
        removalEpoch: () => removalEpoch,
        removeSession(id) {
          if (REMOTE_PROVIDER.exec(id) === null) return
          removalEpoch += 1
          forget(id)
        },
        owner(epoch) {
          if (typeof epoch !== 'string' || !epoch || owner === epoch) return
          if (owner !== undefined) routes.clear()
          defaultAuthority = {}
          entries.clear()
          triggerPresentations.clear()
          owner = epoch
          notify()
        },
        route({ serverId, routeEpoch, available }) {
          if (!/^[0-9a-f]{8}$/u.test(serverId) || typeof routeEpoch !== 'string' || !routeEpoch) return
          const previous = routes.get(serverId)
          if (available === true) {
            if (previous?.epoch === routeEpoch) return
            routes.set(serverId, { epoch: routeEpoch })
            clearHost(serverId)
          } else if (previous?.epoch !== routeEpoch || !withdraw(serverId)) return
          notify()
        },
        invalidate({ serverId, routeEpoch, sessionId }) {
          if (routes.get(serverId)?.epoch !== routeEpoch || REMOTE_PROVIDER.exec(sessionId)?.[1] !== serverId) return
          // Fence outstanding reads even before the route-withdrawal frame arrives.
          withdraw(serverId)
          notify()
        },
        reset(blocked = false) {
          defaultAuthority = { blocked }
          routes.clear()
          entries.clear()
          triggerPresentations.clear()
          owner = undefined
          notify()
        },
        forget,
        reject(address, scope, error) {
          if (!scope.authorized()) return false
          if ((error.status === 401 || error.status === 403) && error.code === 'forbidden') {
            if (defaultAuthority.blocked !== true || owner !== undefined || routes.size > 0) this.reset(true)
            return true
          }
          if (['revoked', 'remote-unpaired', 'remote-mismatch', 'remote-binding-changed', 'remote-connecting', 'remote-offline'].includes(error.code)) {
            const serverId = REMOTE_PROVIDER.exec(address.sessionId)[1]
            if (routes.has(serverId) && withdraw(serverId)) notify()
            return true
          }
          const denied = error.code === 'not-shared' || error.status === 403 || error.status === 401
          if (denied) this.removeSession(address.sessionId)
          else if (scope.current() && (error.status === 409 || error.message === 'invalid-session-controls')) {
            forget(address.sessionId)
            return true
          }
          return denied
        },
        read(sessionId) {
          const entry = entries.get(sessionId)
          return entry !== undefined && entry.grant === grant(sessionId) ? entry : undefined
        },
        readTriggerPresentation(sessionId) {
          return triggerPresentations.get(sessionId)
        },
        rememberTriggerPresentation(sessionId, presentation) {
          if (typeof sessionId !== 'string' || presentation?.selection === undefined || typeof presentation.label !== 'string') return
          const previous = triggerPresentations.get(sessionId)
          if (previous?.label === presentation.label
            && previous.selection?.provider === presentation.selection.provider
            && previous.selection?.model === presentation.selection.model) return
          triggerPresentations.set(sessionId, presentation)
          if (triggerPresentations.size > MAX_REMOTE_DISPLAY_ENTRIES) {
            triggerPresentations.delete(triggerPresentations.keys().next().value)
          }
          notify()
        },
        rememberLabel(sessionId, expected, label) {
          if (expected === undefined || entries.get(sessionId) !== expected || expected.grant !== grant(sessionId)) return
          const previous = expected.label
          if (previous?.name === label.name && previous?.reasoning === label.reasoning && previous?.effort === label.effort
            && previous?.projectedEffort === label.projectedEffort) return
          // Keep the identity of the controls confirmation for in-flight saves.
          expected.label = label
          notify()
        },
        confirm(address, currentGrant, confirmed) {
          const { sessionId, provider, model } = address
          if (currentGrant === undefined || currentGrant !== grant(sessionId) || inactiveSession(confirmed)) return
          const window = confirmed?.contextWindow?.value
          const speed = confirmed?.speed?.value
          if (window === undefined && speed === undefined) { forget(sessionId); return }
          const original = provider.slice(REMOTE_PROVIDER.exec(provider)[0].length)
          const previous = entries.get(sessionId)
          const label = previous?.provider === original && previous.model === model ? previous.label : undefined
          entries.delete(sessionId)
          entries.set(sessionId, { provider: original, model, window, speed, grant: currentGrant, label })
          // Insertion order tracks the most recently confirmed sessions.
          if (entries.size > MAX_REMOTE_DISPLAY_ENTRIES) entries.delete(entries.keys().next().value)
          notify()
        },
      }
    }

    function createControlOperations({ report, reportWindow }, remoteDisplay) {
      let controller = new AbortController()
      let sessions = new WeakMap()
      let generation = 0
      const active = new Set()
      // More than one composer can show the same binding and route.
      const localReaders = new Map()
      const canRetry = entry => localReaders.has(entry) || entry.isCurrent?.()
      const listeners = new Set()
      const seenWarnings = new Set()
      let version = 0
      const publish = () => {
        version += 1
        for (const listener of listeners) listener()
      }
      const captureDisplay = entry => entry.displayScopes?.values().next().value?.()
      const confirm = (entry, confirmed, scope, saved = false) => {
        entry.confirmed = confirmed
        entry.inactive = undefined
        entry.confirmedAuthority = scope?.authority
        entry.confirmedProjectionEffort = scope?.projectedEffort
        entry.displayRejected = false
        if (scope?.current()) remoteDisplay.confirm(entry.address, scope.grant, confirmed)
        else if (saved && scope?.authorized() && scope.cached !== undefined
          && remoteDisplay.read(entry.address.sessionId) === scope.cached) {
          // A save can finish after the seat goes away. Discard its old labels
          // without replacing any newer read from a remounted seat.
          remoteDisplay.forget(entry.address.sessionId)
        }
        const warning = confirmed?.windowWarning
        if (warning === undefined) return
        const { sessionId } = entry.address
        const remote = sessionId.startsWith('zr~')
        if (remote && !entry.isCurrent?.()) return
        const key = remote ? JSON.stringify([sessionId, warning.id]) : warning.id
        if (!seenWarnings.has(key)) {
          seenWarnings.add(key)
          reportWindow(warning)
        }
      }

      const sessionFor = (binding) => {
        let session = sessions.get(binding)
        if (session === undefined) {
          session = { routes: new Map(), queue: [], signal: controller.signal }
          sessions.set(binding, session)
        }
        return session
      }

      const route = (binding, address) => {
        if (binding == null || address === null) return null
        const session = sessionFor(binding)
        const key = JSON.stringify([address.provider, address.model])
        let entry = session.routes.get(key)
        if (entry === undefined) {
          entry = { address, session, failed: {}, pending: [] }
          session.routes.set(key, entry)
        }
        return entry
      }

      // A refresh that started before a save cannot publish over that save's receipt.
      const load = (entry, mode, retry = 0) => {
        if (entry.session.signal.aborted || (mode !== undefined && (entry.inactive || entry.confirmed?.pendingWindow === undefined))) return
        window.clearTimeout(entry.inactiveRetry)
        if (entry.reading || entry.pending.length > 0 || entry.unknown) {
          if (mode !== 'poll') entry.refreshRequested = true
          return
        }
        entry.refreshRequested = false
        const scope = captureDisplay(entry)
        const tag = { retryOnFailure: false }
        entry.reading = tag
        void requestSessionControls(entry.address, entry.session.signal).then((confirmed) => {
          if (entry.session.signal.aborted || entry.reading !== tag || entry.refreshRequested) return
          entry.loadError = undefined
          if (!inactiveSession(confirmed)) {
            confirm(entry, confirmed, scope)
            return
          }
          // Remote labels have a separate authorization-scoped cache. Local
          // values stay with this binding and model while its agent starts.
          if (entry.address.sessionId.startsWith('zr~')) confirm(entry, null)
          entry.inactive = confirmed
          if (retry < INACTIVE_RETRY_MS.length && canRetry(entry)) {
            entry.inactiveRetry = window.setTimeout(() => {
              if (canRetry(entry)) load(entry, undefined, retry + 1)
            }, INACTIVE_RETRY_MS[retry])
          } else if (localReaders.has(entry)) {
            entry.loadError = SESSION_INACTIVE
          }
        }, (error) => {
          if (entry.session.signal.aborted || entry.reading !== tag) return
          if (scope !== undefined && remoteDisplay.reject(entry.address, scope, error)) entry.displayRejected = true
          entry.loadError = error
        }).finally(() => {
          if (entry.session.signal.aborted || entry.reading !== tag) return
          entry.reading = undefined
          publish()
          if (entry.refreshRequested) load(entry)
          else if (tag.retryOnFailure) recoverLocal(entry)
        })
      }

      // Activation, opening and the first running status can arrive together.
      // Accept a successful in-flight read and only follow up if it failed.
      const recoverLocal = entry => {
        if (!localReaders.has(entry) || entry.unknown || entry.pending.length) return
        if (entry.reading) entry.reading.retryOnFailure = true
        else if (entry.inactive || entry.loadError !== undefined) load(entry)
      }

      // An uncertain write must be followed by a complete read under the same connection.
      const verify = (entry) => {
        if (!entry.unknown) return
        if (entry.verifying) return entry.verifying
        const { signal } = entry.session
        const scope = captureDisplay(entry)
        entry.verifying = requestSessionControls(entry.address, signal).then((confirmed) => {
          if (signal.aborted) throw signal.reason
          const uncertain = entry.unknown
          if (confirmed === null || inactiveSession(confirmed) || (uncertain !== 'legacy' && confirmed.batch !== true)) {
            throw new Error('invalid-session-controls')
          }
          if (record(uncertain) && confirmsBatch(confirmed, uncertain.verifyBase, uncertain.changes, true)) {
            uncertain.receipt = confirmed
          }
          confirm(entry, confirmed, scope, true)
          entry.unknown = undefined
          entry.loadError = undefined
          for (const [field, value] of Object.entries(entry.failed)) {
            const matches = record(uncertain) && uncertain.changes[field] === value
              ? uncertain.receipt !== undefined : controlValue(confirmed, field) === value
            if (matches) delete entry.failed[field]
          }
          if (Object.keys(entry.failed).length === 0) entry.failure = undefined
          publish()
        }).catch((error) => {
          if (!signal.aborted) {
            if (scope !== undefined && remoteDisplay.reject(entry.address, scope, error)) entry.displayRejected = true
            entry.loadError = error
            publish()
          }
          throw error
        }).finally(() => {
          entry.verifying = undefined
          if (entry.refreshRequested) load(entry)
        })
        return entry.verifying
      }

      const discard = (entry) => {
        entry.failed = {}
        entry.failure = undefined
        publish()
      }

      function confirmsBatch(result, base, changes, allowRunning = false) {
        if (result?.batch !== true || base?.batch !== true) return false
        if (allowRunning && (result.runningEdits !== true || result.revision === base.revision)) return false
        const fields = ['speed', 'contextWindow', 'reasoningEffort']
        return fields.every((field) => {
          const changed = Object.hasOwn(changes, field)
          if (allowRunning && field === 'contextWindow' && base.pendingWindow !== undefined) {
            const { id, target } = base.pendingWindow
            if (!changed) {
              return result.pendingWindow?.id === id || candidateSettled(result, base)
            }
            // The prior candidate can resolve on its own while the POST receipt is missing.
            if (changes[field] === target || (changes[field] === base.contextWindow?.value && result.windowWarning?.id === id)) return false
          }
          return confirmsChange(result, base, field, changed ? changes[field] : controlValue(base, field), allowRunning)
        })
      }

      const drain = async (session, cycle) => {
        const { signal } = session
        while (!signal.aborted && session.queue.length > 0) {
          const batch = session.queue.shift()
          const { entry, changes, base, predecessor, select, scope } = batch
          const remaining = { ...changes }
          let error
          try {
            if (batch.isCurrent?.() === false) throw new Error('stale-session-controls')
            await verify(entry)
            if (signal.aborted) return
            if (batch.isCurrent?.() === false) throw new Error('stale-session-controls')
            if (base?.batch === true) {
              // A known candidate resolution can advance the revision while this draft is open.
              const writeBase = rebaseWindowSettlement(predecessor?.receipt ?? base, entry.confirmed)
              const { revision: expectedRevision, runningEdits } = writeBase
              try {
                batch.receipt = await requestSessionControls(entry.address, signal, {
                  changes, expectedRevision, ...(runningEdits && { allowRunning: true }),
                }, writeBase)
              } catch (error) {
                if (error.rejected) throw error
                batch.verifyBase = writeBase
                entry.unknown = runningEdits ? batch : 'batch'
                if (runningEdits) {
                  // Give a transient verification read one retry before failing a waiting send.
                  await verify(entry).catch(() => verify(entry)).catch(() => {})
                }
                if (batch.receipt === undefined) throw error
              }
              if (signal.aborted) return
              confirm(entry, batch.receipt, scope, true)
            } else {
              // A legacy Host keeps its independent writes and native effort selection.
              for (const [field, value] of Object.entries(changes)) {
                if (field === 'reasoningEffort') {
                  const { provider, model } = entry.address
                  const result = await select({ provider, model, ...(value === null ? {} : { reasoningEffort: value }) })
                  if (result?.ok !== true) throw result?.error ?? new Error('Model selection unavailable')
                } else {
                  try {
                    const receipt = await requestSessionControls(entry.address, signal, { field, value })
                    if (!signal.aborted) confirm(entry, receipt, scope, true)
                  } catch (error) {
                    if (!error.rejected) entry.unknown = 'legacy'
                    throw error
                  }
                }
                if (signal.aborted) return
                delete remaining[field]
              }
            }
            entry.loadError = undefined
          } catch (failure) {
            if (signal.aborted) return
            if (scope !== undefined && remoteDisplay.reject(entry.address, scope, failure)) entry.displayRejected = true
            error = failure
          }
          entry.pending.shift()
          if (error !== undefined) {
            // A newer queued choice supersedes a failed choice of the same field.
            for (const [field, value] of Object.entries(remaining)) {
              if (!entry.pending.some(item => Object.hasOwn(item.changes, field))) entry.failed[field] = value
            }
            cycle.error ??= error
            const failure = { error, promise: Promise.reject(error) }
            void failure.promise.catch(() => {})
            entry.failure = failure
            report('error.controlsSave', error)
            publish()
            if (!entry.unknown) {
              if (batch.isCurrent?.() !== false) load(entry)
            } else if (!record(entry.unknown)) {
              await verify(entry).catch(() => {})
              if (!entry.unknown && confirmsBatch(entry.confirmed, batch.verifyBase, changes)) batch.receipt = entry.confirmed
            }
          } else {
            if (Object.keys(entry.failed).length === 0) entry.failure = undefined
            publish()
            if (entry.refreshRequested) load(entry)
          }
        }
        if (signal.aborted) return
        session.cycle = undefined
        active.delete(session)
        if (cycle.error === undefined) cycle.resolve()
        else cycle.reject(cycle.error)
      }

      const waitForControls = (session, selection, remind) => {
        if (session.cycle) return session.cycle.promise
        if (selection == null) return
        const entry = session.routes.get(JSON.stringify([selection.provider, selection.model]))
        if (!entry?.unknown) {
          if (remind && entry?.failure) report('error.controlsSendBlocked', entry.failure.error)
          return entry?.failure?.promise
        }
        return verify(entry).then(() => session.cycle?.promise ?? entry.failure?.promise, (error) => {
          if (!session.signal.aborted) report('error.controlsSave', error)
          throw error
        })
      }

      const reportModelFailure = (error) => {
        if (error?.code === 'session/writer-held') report('error.sessionInUse', error)
        else report('error.action', error?.code && error.name !== 'TimeoutError'
          ? new Error(`${error.code}: ${error.message}`) : error)
      }

      const waitForModel = async (directory, target, connectionSignal, effortChange) => {
        const signal = AbortSignal.any([connectionSignal, AbortSignal.timeout(10_000)])
        signal.throwIfAborted()
        let unsubscribe
        let abort
        let graceTimer
        try {
          await new Promise((resolve, reject) => {
            abort = () => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            const confirm = () => {
              const { current, status, error } = directory.getSnapshot()
              if (status === 'error') {
                reject(new Error(error ?? 'Model selection unavailable'))
              } else if (status !== 'selecting' && current?.provider === target.provider && current.model === target.model
                && (!effortChange || current.reasoningEffort === target.reasoningEffort)) {
                resolve()
              } else if (status === 'ready' && current !== null) {
                // Allow the durable projection to arrive shortly after the RPC receipt.
                graceTimer ??= setTimeout(() => reject(new Error('Model selection changed')), 250)
              } else {
                clearTimeout(graceTimer)
                graceTimer = undefined
              }
            }
            unsubscribe = directory.subscribe(confirm)
            confirm()
          })
        } finally {
          clearTimeout(graceTimer)
          signal.removeEventListener('abort', abort)
          unsubscribe?.()
        }
      }

      return {
        route,
        load,
        recoverLocal,
        agentAvailable(sessionId) {
          for (const entry of localReaders.keys()) {
            if (entry.address.sessionId === sessionId) recoverLocal(entry)
          }
        },
        watchLocal(entry) {
          localReaders.set(entry, (localReaders.get(entry) ?? 0) + 1)
          return () => {
            const count = localReaders.get(entry)
            if (count > 1) localReaders.set(entry, count - 1)
            else {
              localReaders.delete(entry)
              window.clearTimeout(entry.inactiveRetry)
            }
          }
        },
        discard,
        retry(entry) {
          if (!entry.unknown) { load(entry); return }
          void verify(entry).catch((error) => {
            if (!entry.session.signal.aborted) report('error.controlsSave', error)
          })
        },
        generation: () => generation,
        getSnapshot: () => version,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        commit(entry, changes, base, predecessor, select, isCurrent) {
          const { session } = entry
          if (session.signal.aborted) return
          // Check before superseding a refresh. A rejected draft must leave the
          // read intact and stay rejected even if permission returns before drain.
          const current = isCurrent()
          if (current) entry.reading = undefined
          for (const field of Object.keys(changes)) delete entry.failed[field]
          const batch = { entry, changes, base, predecessor, select, isCurrent: () => current && isCurrent(), scope: captureDisplay(entry) }
          entry.pending.push(batch)
          session.queue.push(batch)
          if (session.cycle === undefined) {
            const cycle = {}
            cycle.promise = new Promise((resolve, reject) => { Object.assign(cycle, { resolve, reject }) })
            // A menu-only save still reports its failure when there is no send waiting.
            void cycle.promise.catch(() => {})
            session.cycle = cycle
            active.add(session)
            queueMicrotask(() => { void drain(session, cycle) })
          }
          publish()
        },
        modelTarget: binding => sessions.get(binding)?.switch?.target,
        async saveSwitchedControls(binding, address, changes, isCurrent, running) {
          const entry = route(binding, address)
          if (!entry || !isCurrent() || entry.pending.length || entry.unknown) throw new Error('stale-session-controls')
          const { session } = entry
          const base = await requestSessionControls(address, session.signal)
          if (!isCurrent() || entry.pending.length || entry.unknown || !record(base) || (running && !base.runningEdits)
            || Object.entries(changes).some(([field, value]) => !base[field]?.options.includes(value))) {
            throw new Error('stale-session-controls')
          }
          entry.reading = undefined
          confirm(entry, base, captureDisplay(entry))
          this.commit(entry, changes, base, undefined, undefined, isCurrent)
          await waitForControls(session, address, true)
        },
        switchModel(binding, directory, selection, select, isCurrent, afterSwitch) {
          const session = sessionFor(binding)
          if (session.switch) return
          const { current } = directory.getSnapshot()
          const switching = { target: selection }
          // Publish the whole barrier before waiting for any controls saved on close.
          switching.promise = Promise.resolve().then(async () => {
            try {
              await waitForControls(session, current, true)
              session.signal.throwIfAborted()
              const latest = directory.getSnapshot().current
              if (!isCurrent() || latest?.provider !== current?.provider || latest?.model !== current?.model) {
                throw new Error('Model selection changed')
              }
              try {
                const result = await select(selection)
                if (result?.ok !== true) throw result?.error ?? new Error('Model selection unavailable')
                await waitForModel(directory, selection, session.signal,
                  current?.provider === selection.provider && current?.model === selection.model)
                await afterSwitch?.()
              } catch (error) {
                if (!session.signal.aborted) reportModelFailure(error)
                throw error
              }
            } finally {
              session.switch = undefined
              if (!session.signal.aborted) publish()
            }
          })
          void switching.promise.catch(() => {})
          session.switch = switching
          publish()
        },
        wait(binding, selection, remind = false) {
          if (binding == null) return
          const session = sessionFor(binding)
          if (session.switch) return session.switch.promise
          return waitForControls(session, selection, remind)
        },
        reset() {
          controller.abort(new Error('Session connection changed'))
          for (const entry of localReaders.keys()) window.clearTimeout(entry.inactiveRetry)
          localReaders.clear()
          for (const session of active) {
            session.cycle.reject(session.signal.reason)
            session.cycle = undefined
            session.queue.length = 0
          }
          active.clear()
          sessions = new WeakMap()
          controller = new AbortController()
          generation += 1
          publish()
        },
      }
    }

    function SpeedIcon({ speed, className = 't3mp-speed-icon' }) {
      if (speed !== 'fast' && speed !== 'ultrafast') return null
      const bolt = 'm13 2-9 12h7l-1 8 10-12h-7l1-8Z'
      const children = speed === 'ultrafast'
        ? [
          h('path', { key: 'left', d: bolt, transform: 'translate(-3 1) scale(.9)' }),
          h('path', { key: 'right', d: bolt, transform: 'translate(3 -1) scale(.9)' }),
        ]
        : h('path', { d: bolt })
      return icon(children, {
        width: speed === 'ultrafast' ? 22 : 14,
        height: 16,
        strokeWidth: 1.7,
        fill: 'currentColor',
        className,
        'data-t3mp-speed-icon': speed,
      })
    }

    function speedIconNode(speed, placement) {
      if (speed !== 'fast' && speed !== 'ultrafast') return null
      return h(SpeedIcon, { speed, className: `t3mp-speed-icon t3mp-speed-icon-${placement}` })
    }

    function speedIconSlot(speed, placement) {
      return h('span', { className: `t3mp-speed-icon-slot t3mp-speed-icon-slot-${placement}`, 'aria-hidden': true },
        speedIconNode(speed, placement))
    }

    function speedOptionContent(field, value, label, placement) {
      if (field !== 'speed') return label
      const slot = speedIconSlot(value, placement)
      return placement === 'menu' ? h(React.Fragment, null, slot, label) : h(React.Fragment, null, label, slot)
    }

    // Keep the settings footprint while the Host describes the next model. Animate
    // from the current height even when the user arrows through several results.
    function ModelSettings({ pending, children }) {
      const box = useRef(null)
      const inner = useRef(null)
      const motion = useRef(null)
      const previous = useRef(null)
      const settled = useRef([])
      useLayoutEffect(() => {
        if (!pending) settled.current = children
        const node = box.current
        const height = inner.current.offsetHeight
        const from = motion.current?.playState === 'running' ? node.offsetHeight : previous.current
        if (pending && previous.current != null) {
          node.style.minHeight = `${previous.current}px`
          return
        }
        node.style.minHeight = ''
        if (previous.current === height) return
        previous.current = height
        motion.current?.cancel()
        if (from == null || !node.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
        motion.current = node.animate([{ height: `${from}px` }, { height: `${height}px` }],
          { duration: 170, easing: 'cubic-bezier(.2,.75,.25,1)' })
      })
      const rows = pending ? [
        ...children,
        ...settled.current.filter(row => row.props.field !== 'effort').map(row =>
          React.cloneElement(row, { disabled: true, pending: true })),
      ] : children
      return h('div', { ref: box, className: 't3mp-settings', 'aria-busy': pending || undefined },
        h('div', { ref: inner }, rows))
    }

    function DiscreteControl({ field, label, options, value, disabled, pending, engage, edit, t }) {
      const segmented = field !== 'effort'
      const slider = useRef(null)
      const stops = useRef(null)
      const [hover, setHover] = useState(null)
      const [drag, setDrag] = useState(null)
      const levels = options.filter(option => option.selectable !== false)
      const unavailable = disabled || levels.length < 2
      // The native range, rendered stops, pointer hit-testing and keyboard
      // changes all use this same explicit level array. An unlisted current
      // value may remain visible in the heading, but never changes the range
      // index or creates an extra slider stop.
      const current = levels.find(option => option.value === value) ?? options.find(option => option.value === value) ?? levels[0]
      const shown = levels.find(level => level.value === drag?.value) ?? current
      const index = Math.max(0, levels.indexOf(shown))
      const count = levels.length
      const effortLevelStyle = i => {
        if (segmented || count === 0) return undefined
        const interval = count === 1 ? 100 : 100 / (count - 1)
        const left = count === 1 ? 0 : i * interval - interval / 2
        return {
          '--t3mp-level-left': `${left}%`,
          '--t3mp-level-width': `${interval}%`,
          '--t3mp-tick-left': i === 0 ? 'calc(50% + 3px)' : i === count - 1 ? 'calc(50% - 3px)' : '50%',
        }
      }
      const choose = option => {
        if (!unavailable && option && option.selectable !== false && option.value !== value) edit(option.value)
      }

      // Hit-test the rendered centers so clicks in gaps follow the nearest option after a resize.
      function nearest(event) {
        const cells = stops.current.children
        let best = 0
        let distance = Infinity
        for (let i = 0; i < cells.length; i++) {
          // A long label can extend slightly beyond the midpoint between two ticks.
           const rect = (segmented ? cells[i] : cells[i].querySelector('.t3mp-tick')).getBoundingClientRect()
          if (event.clientY >= rect.top && event.clientY <= rect.bottom &&
              event.clientX >= rect.left && event.clientX <= rect.right) return levels[i]
          const delta = Math.abs(event.clientX - rect.left - rect.width / 2)
          if (delta < distance) { best = i; distance = delta }
        }
        return levels[best]
      }
      function cancelDrag() {
        setDrag(null)
        setHover(null)
      }
      // Share pointer capture across the track, labels and segmented buttons.
      // The native range retains the keyboard and accessible value in both layouts.
      const pointerHandlers = {
        onPointerDown(event) {
          if (unavailable || !event.isPrimary || event.button !== 0) return
          engage?.()
          // Don't let the following mousedown take focus back from the range.
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          slider.current.focus({ preventScroll: true })
          setHover(null)
          setDrag(nearest(event))
        },
        onPointerMove(event) {
          if (unavailable || !event.isPrimary) return
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setDrag(nearest(event))
          else if (event.pointerType === 'mouse') setHover(nearest(event).value)
        },
        onPointerLeave: () => setHover(null),
        onPointerCancel: cancelDrag,
        onLostPointerCapture: cancelDrag,
        onPointerUp(event) {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          // A native remote selection starts a request. Submit only the final stop.
          cancelDrag()
          choose(nearest(event))
        },
      }

      return h('div', {
        className: `t3mp-control-row ${segmented ? 't3mp-segmented' : 't3mp-effort'}`,
        inert: pending || undefined,
        'aria-disabled': unavailable || undefined,
      },
        h('div', { className: 't3mp-control-heading' },
          label,
          shown.selectable === false && h('span', { className: 't3mp-control-current' }, shown.label),
        ),
        count > 0 && h('div', { className: 't3mp-scale', 'data-dragging': drag ? '' : undefined, ...pointerHandlers },
          h('input', {
            ref: slider, className: 't3mp-control-slider', 'data-t3mp-control': field,
            type: 'range', min: 0, max: Math.max(0, levels.length - 1), step: 1, value: index,
            'aria-label': label, 'aria-valuetext': shown.ariaLabel ?? shown.label,
            'aria-disabled': unavailable || undefined, tabIndex: unavailable ? -1 : undefined,
            onChange: event => {
              if (!unavailable) engage?.()
              choose(levels[event.currentTarget.valueAsNumber])
            },
            onKeyDown(event) {
              if (!RANGE_KEYS.has(event.key)) return
              event.stopPropagation()
              if (unavailable || drag) event.preventDefault()
            },
          }),
          !segmented && h('div', {
            className: 't3mp-track', 'aria-hidden': true,
            style: {
              '--t3mp-rail-start': '0%',
              '--t3mp-rail-span': '100%',
              '--t3mp-progress': `${count > 1 ? Math.max(0, index) / (count - 1) * 100 : 0}%`,
              '--t3mp-inset': index === 0 ? '3px' : index === count - 1 ? '-3px' : '0px',
            },
          }, h('span', { className: 't3mp-thumb' })),
          h('div', {
            className: 't3mp-levels', ref: stops,
            style: segmented ? { '--t3mp-segment': `${100 / count}%`, '--t3mp-offset': `${100 * index / count}%` } : {
              '--t3mp-intervals': Math.max(1, count - 1),
              '--t3mp-count': count,
              '--t3mp-index': index,
            },
          }, levels.map((level, i) => h('button', {
            key: level.value, type: 'button', className: 't3mp-level', tabIndex: -1, disabled: unavailable,
            style: effortLevelStyle(i),
            'aria-label': level.ariaLabel, 'aria-pressed': i === index,
            'data-past': !segmented && i < index || undefined,
            'data-target': !unavailable && hover === level.value ? true : undefined,
            onClick() {
              slider.current.focus({ preventScroll: true })
              if (!unavailable) engage?.()
              choose(level)
            },
          }, !segmented && h('span', { className: 't3mp-tick' }),
            h('span', { className: 't3mp-level-text', 'data-label': segmented ? undefined : level.label },
              speedOptionContent(field, level.value, level.label, 'menu'))))),
        ),
      )
    }

    // ------------------------------------------------------------------ icons

    function icon(children, props) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        ...props,
      }, children)
    }

    function SearchIcon(props) {
      return icon([h('circle', { cx: 11, cy: 11, r: 8, key: 'c' }), h('path', { d: 'm21 21-4.3-4.3', key: 'p' })], props)
    }

    function ChevronDownIcon(props) {
      return icon(h('path', { d: 'm6 9 6 6 6-6' }), props)
    }

    function EffortGlyph({ level = 0 }) {
      const active = Math.max(0, Math.min(6, Number(level) || 0))
      return h('span', { className: 't3mp-effort-glyph t3mp-effort-icon', 'aria-hidden': true },
        Array.from({ length: 6 }, (_, index) => h('i', {
          key: index,
          className: index < active ? 't3mp-effort-bar t3mp-effort-bar-active' : 't3mp-effort-bar',
        })),
      )
    }

    function CopyIcon() {
      return icon([h('rect', { key: 1, x: 8, y: 8, width: 13, height: 13, rx: 3 }),
        h('path', { key: 2, d: 'M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2' })], { strokeWidth: 1.7 })
    }

    function AllIcon() {
      return icon([3, 14].flatMap(x => [3, 14].map(y =>
        h('rect', { key: `${x}-${y}`, x, y, width: 7, height: 7, rx: 1.5 }))), { strokeWidth: 1.7 })
    }

    function CheckIcon(props) {
      return icon(h('path', { d: 'M20 6 9 17l-5-5' }), props)
    }

    function StarIcon(props) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: props.filled === true ? 'currentColor' : 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        className: props.className,
      }, h('polygon', {
        points: '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2',
      }))
    }

    /** A slug-shaped provider name (`command-code`, `opencode_go`) as words. */
    function displayProviderName(name) {
      const value = String(name ?? '')
      if (!/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/u.test(value) || !/[_-]/u.test(value)) return value
      return value
        .split(/[_-]+/u)
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ')
    }

    // Brand paths and their licenses are recorded in THIRD_PARTY_NOTICES.txt.
    const LOGO_PATHS = {
      deepseek: "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z",
      codex: "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z",
      openai: "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z",
      magpie: "M1.5 5.5C1.3 5.7 1.2 6.5 1.2 6.9C1.2 6.9 1.2 7 1.2 7.1C1.1 7.4 1.3 8 1.4 8.3C1.4 8.4 1.5 8.5 1.5 8.7C1.5 8.9 1.7 9 1.8 9.3C2.2 9.9 2.2 10 2.3 10.1C2.4 10.2 2.5 10.3 2.6 10.5C2.8 10.8 3 11.1 3.2 11.3C3.3 11.3 3.4 11.6 3.6 11.8C3.8 12 4.1 12.4 4.2 12.5C4.7 13 5.2 13.7 5.4 13.9C6 14.5 6.5 15.1 6.7 15.3C6.7 15.4 6.9 15.5 6.9 15.7C7.3 15.9 7.7 16.5 7.9 16.8C7.9 16.8 8 16.9 8 16.9C8.1 16.9 8.2 17.2 8.2 17.3C8.2 17.3 8.1 17.2 8.1 17.1C7.9 16.9 7.9 16.9 7.6 16.6C7.5 16.5 7.4 16.5 7.4 16.3C7.2 16.2 6.7 15.7 6.3 15.2C6.1 15.1 6 14.9 6 14.9C5.9 14.8 5.7 14.7 5.7 14.6C5.6 14.5 5.4 14.3 5.3 14.2C5.1 14.1 4.9 13.8 4.7 13.5C4.5 13.3 4.2 13.1 4.1 12.9C4.1 12.9 3.8 12.7 3.8 12.5C3.5 12.3 3 11.8 2.8 11.4C1.8 10.5 0.9 9.6 0.7 9.6C0.6 9.7 0.6 9.8 0.5 10C0.5 10.1 0.6 10.2 0.5 10.3C0.5 10.4 0.6 10.5 0.6 10.6C0.5 10.7 0.5 10.9 0.6 11C0.5 11.1 0.6 11.4 0.6 11.5C0.9 12.9 1.3 13.8 2.8 14.9C2.9 15.1 3.3 15.3 3.4 15.4C3.4 15.5 3.6 15.6 3.7 15.7C4.2 16 6.4 17.8 7 18.4C7.4 18.8 7.4 18.8 7.5 18.9C7.6 19 7.7 19 7.7 19.1C7.7 19.2 7.8 19.2 7.9 19.2C7.9 19.3 8.1 19.4 8.1 19.5C8.2 19.6 8.2 19.7 8.3 19.7C8.3 19.7 8.3 19.7 8.2 19.7C8.2 19.6 8.1 19.6 8 19.6C7.9 19.5 7.9 19.4 7.8 19.4C7.7 19.3 7.6 19.2 7.6 19.2C7.6 19.1 7.5 19 7.3 18.9C7.2 18.9 6.9 18.6 6.7 18.4C6.1 17.8 4.5 16.6 3.5 16C3.4 15.8 3 15.6 2.9 15.5C2.6 15.3 1.5 14.6 0.9 14.3C0.7 14.1 0.6 14.1 0.6 14.2C0.5 14.5 0.8 15.9 0.9 16.1C0.9 16.2 1 16.2 0.9 16.3C1.2 16.8 1.9 17.6 2.7 18.3C2.8 18.5 4 19.2 4.7 19.5C6.2 20.5 6.6 20.7 7.4 21.5C8.2 22.2 8.7 22.7 9.3 23.6C9.5 24.1 9.9 24.4 10.3 25.3C10.4 25.5 10.5 25.8 10.5 25.8C10.7 25.8 10.8 25.7 11 25.4C11.6 25 11.9 24.6 12.3 24.3C12.8 24 13 23.8 13 23.7C13.1 23.7 13.1 23.8 13 24C12 24.8 11 26 10.2 26.9C10.1 27.1 9.9 27.5 9.7 27.7C9.5 27.8 9.4 28 9.4 28C9.4 28 9.3 28.3 9.1 28.5C8.6 29.2 7.7 30.8 7.7 30.9C7.7 31 7.8 31 8.3 30.8C9 30.4 9.5 30.2 10.4 30C11.7 29.6 12.5 29.6 11.6 30C10.5 30.2 9.7 30.6 9.2 31.2C8.8 31.7 8.8 31.7 9.3 31.7C10.1 31.8 10.9 31.9 11.6 32.2C12.8 32.7 13.5 33.1 15.5 34.8C16.4 35.5 17.3 36.2 17.8 36.4C17.9 36.5 18.1 36.7 18.2 36.8C19.1 37.3 21.2 38.1 22.3 38.3C22.4 38.3 22.7 38.3 22.8 38.3C22.8 38.5 23 38.5 23 38.5C23.1 38.5 23.2 38.5 23.3 38.5C23.6 38.6 25.9 38.6 26.1 38.5C26.2 38.5 26.3 38.5 26.4 38.5C26.5 38.5 26.6 38.5 26.7 38.3C26.7 38.3 27 38.3 27.1 38.3C28.3 38.1 30.2 37.3 31.4 36.7C31.5 36.7 31.7 36.4 31.8 36.4C32.2 36.2 33.2 35.4 33.4 35.2C34.2 34.5 35.5 33 35.8 32.6C35.8 32.5 36 32.2 36.1 32C36.4 31.8 36.6 31.4 36.6 31.2C36.7 31.1 36.8 30.9 36.9 30.8C37.2 30.4 37.5 29.6 37.7 29.2C37.7 29.1 37.8 28.7 37.9 28.7C38.1 28.5 38.4 27.1 38.5 26.8C39 25.2 39.1 23.7 39 22.4C39 22.2 38.9 21.9 38.9 21.8C38.9 21.7 38.9 21.6 38.9 21.4C38.6 20.5 38.5 19.9 38.2 19C37.9 18.5 37.5 17.5 37.3 17.2C37 16.8 36.8 15.8 36.8 15.2C36.8 13.8 37.7 12.7 39.6 12.2C40.1 12.1 41.3 11.8 42.1 11.7C43.5 11.5 43.5 11.5 43.4 11.3C42.9 10.7 40.9 9.9 39.2 9.7C37.9 9.5 38.1 9.5 37.6 9C37 8.6 36.4 8 36 7.9C36 7.8 35.8 7.8 35.7 7.7C35.1 7.3 34.2 7 33.1 6.9C32.6 6.7 31.6 6.9 31 7C29.6 7.3 28.3 8 27.3 9.2C26.7 9.8 26.2 10.8 25.7 11.7C25.5 12.1 24.8 13.4 24.7 13.7C24.6 13.9 24.5 14.1 24.1 14.7C23.5 15.7 22.1 16.9 20.6 17.8C20.5 18 20.3 18.2 20.1 18.3C19.7 18.5 19.4 18.8 19.1 19C18.9 19.1 18.7 19.3 18.5 19.4C18 19.8 17.2 20.3 17 20.5C16.9 20.5 16.8 20.6 16.7 20.7C16.3 20.8 16.1 20.9 16 20.9C15.5 20.8 14.9 20.5 14.2 20.2C13.7 19.8 12.7 18.9 12.4 18.6C12.3 18.5 12.2 18.4 12.1 18.2C11.9 18 11.2 17.1 11 16.6C10.9 16.5 10.8 16.4 10.7 16.3C10.7 16.2 10.6 16.1 10.6 15.9C10.5 15.9 10.4 15.7 10.4 15.6C10.3 15.5 10.2 15.2 10.1 15C10 14.8 9.8 14.4 9.7 14.2C9.6 14 9.5 13.7 9.4 13.6C9.4 13.4 9.3 13.2 9.2 13C9.2 12.8 9 12.6 9 12.5C8.9 12.3 8.7 12.1 8.7 12C8.7 12 8.5 11.7 8.5 11.7C8.3 11.2 8.2 10.9 7.5 10C6.4 8.3 4.2 6.4 2.7 5.8C2 5.5 1.6 5.4 1.5 5.5ZM28.4 16.7C29.2 16.9 29.7 17.2 29.9 17.7C30.1 18.2 30 18.9 29.6 19.4C29.2 19.9 28.2 20.9 27.6 21.2C26.8 21.7 25.3 22.4 24.2 22.7C23.9 22.8 23.6 22.9 23.5 22.9C22.8 23.2 20.7 23.7 19.6 24C19 24.2 18.4 24.3 18.1 24.4C17.9 24.4 16.1 24.9 15.3 25.1C14.6 25.2 14.7 25.1 15.7 23.6C16.4 22.7 18.5 20.6 19.4 19.9C20.8 18.8 21.4 18.4 23.2 17.6C23.8 17.4 25.6 16.8 25.9 16.8C25.9 16.8 26.3 16.8 26.6 16.7C26.8 16.7 28.2 16.7 28.4 16.7ZM30.4 20.2C30.5 20.3 30.6 20.6 30.6 20.7C31.7 23.1 33.4 24.6 35.6 25.3C36.1 25.5 36.7 25.7 37.2 25.8C37.7 25.8 37.8 25.9 37.8 26.1C37.7 26.2 37.7 26.3 37.7 26.5C37.7 26.6 37.7 26.8 37.6 27C37.4 28.5 36.8 29.9 36.1 31C36.1 31.2 35.9 31.4 35.9 31.6C35.7 31.9 35.2 32.6 34.7 33.3C32.6 35.6 29.7 37.3 26.6 37.8C26.5 37.8 26.3 37.9 26.2 37.9C25.8 37.9 23.7 37.9 23.3 37.9C23.2 37.9 23 37.8 22.9 37.8C21.1 37.6 19.3 36.8 18 35.7C17.7 35.4 17 34.7 16.8 34.5C16.3 33.8 16.1 33 16.3 32.5C16.5 31.8 16.8 31.6 17.9 31.1C19.1 30.5 19.4 30.4 20.2 30C21.4 29.4 23.2 28.4 23.9 27.9C23.9 27.8 24.2 27.7 24.5 27.6C26.3 26.3 28 24.6 28.9 22.9C29.5 22.2 29.7 21.6 29.9 20.7C30.1 20 30.2 19.9 30.4 20.2Z",
    }
    const PROVIDER_LOGOS = new Map([
      ['deepseek', 'deepseek'], ['deepseek-account', 'deepseek'], ['deepseek-official', 'deepseek'],
      ['magpie', 'magpie'], ['dsh-magpie-connect', 'magpie'],
      ['openai-codex', 'codex'], ['codex-subscription', 'codex'], ['openai', 'openai'],
    ])

    function ProviderLogo({ providerId, className }) {
      const brand = PROVIDER_LOGOS.get(providerId)
      return h('svg', {
        className,
        viewBox: brand === 'magpie' ? '0 0 44 44' : '0 0 24 24',
        'data-t3mp-logo': brand ?? 'generic',
        'aria-hidden': true,
        focusable: false,
      }, brand === undefined
        ? h('path', { d: 'M4 5h16v5H4zm0 9h16v5H4zm4-6h.01m0 9h.01', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' })
        : h('path', { d: LOGO_PATHS[brand], fill: 'currentColor', fillRule: 'evenodd' }))
    }

    // ------------------------------------------------------------------ store

    /** Subscribe a component to one snapshot store. */
    function useSnapshot(store) {
      const subscribe = useCallback(listener => store.subscribe(listener), [store])
      const getSnapshot = useCallback(() => store.getSnapshot(), [store])
      return useSyncExternalStore(subscribe, getSnapshot)
    }

    // ------------------------------------------------------------------- view

    const PANEL_WIDTH = 440
    const PANEL_MARGIN = 12

    // Persist only deliberate filter changes. Never cache remote model labels,
    // control data or permissions here. A composer can also run without storage.
    const FILTER_KEY = 'dsh.t3-model-picker.providers.v1'
    function readFilters() {
      try {
        const entries = JSON.parse(window.localStorage.getItem(FILTER_KEY))
        if (Array.isArray(entries)) return new Map(entries.filter(pair => Array.isArray(pair)
          && typeof pair[0] === 'string' && Array.isArray(pair[1]) && pair[1].every(id => typeof id === 'string')))
      } catch { /* browser storage may be unavailable */ }
      return new Map()
    }

    function rememberFilter(scope, order) {
      const filters = readFilters()
      filters.delete(scope)
      filters.set(scope, order)
      try { window.localStorage.setItem(FILTER_KEY, JSON.stringify([...filters].slice(-64))) } catch { /* keep in memory */ }
    }

    function compactTokens(tokens) {
      if (!validTokens(tokens)) return ''
      if (tokens % 1000000 === 0) return `${tokens / 1000000}M`
      return tokens % 1000 === 0 ? `${tokens / 1000}K` : String(tokens)
    }

    function qualifiedModelId(provider, model) {
      const id = `${provider}/${model}`
      return id.startsWith('magpie/magpie/') ? id.slice('magpie/'.length) : id
    }

    async function copyModelId(id, panel) {
      if (typeof id !== 'string' || !id) return false
      try {
        await navigator.clipboard.writeText(id)
        return true
      } catch {
        // HTTP pages may not expose navigator.clipboard. Preserve the user's
        // selection and the search caret while using the legacy copy command.
        const active = document.activeElement
        const input = document.createElement('textarea')
        input.value = id
        input.readOnly = true
        input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
        panel.appendChild(input)
        try {
          input.select()
          return document.execCommand('copy')
        } catch { return false } finally {
          input.remove()
          active?.focus({ preventScroll: true })
        }
      }
    }

    let dockContext
    function getDockContext() {
      return dockContext ??= React.createContext(null)
    }
    function ComposerScope({ children }) {
      const [speed, setSpeed] = useState(null)
      const [contextWindow, setWindow] = useState(null)
      const value = useMemo(() => ({ speed, contextWindow, setSpeed, setWindow }), [speed, contextWindow])
      return h(getDockContext().Provider, { value }, children)
    }
    function SpeedDock() {
      const dock = React.useContext(getDockContext())
      return dock && h('span', { ref: dock.setSpeed, className: 't3mp-dock' })
    }
    function WindowDock() {
      const dock = React.useContext(getDockContext())
      return dock && h('span', { ref: dock.setWindow, className: 't3mp-dock t3mp-dock-window' })
    }

    const EMPTY_AVAILABILITY = { status: 'idle', providers: EMPTY_LIST }
    const NO_PROFILE_FAVORITES = createPickerStore(undefined)
    const EMPTY_FAVORITES_STORE = createPickerStore(EMPTY_FAVORITES)
    const EMPTY_DIRECTORY = createPickerStore({ current: null })
    const EMPTY_CONTROLS = createPickerStore(0)
    const NOOP = () => {}
    const NO_BINDING = () => null

    function hostDirectoryState(catalog, selection, error = null) {
      return {
        groups: catalog?.groups.filter(group => originalProvider(group.id)) ?? EMPTY_LIST,
        failures: catalog?.failures?.filter(failure => originalProvider(failure.id)) ?? EMPTY_LIST,
        current: selection,
        status: error !== null ? 'error' : catalog == null ? 'loading' : 'ready',
        error,
      }
    }

    function hostAvailability(catalog) {
      return catalog == null ? EMPTY_AVAILABILITY
        : { status: 'ready', providers: catalog.routableProviders.filter(originalProvider) }
    }

    function LocalSessionPicker(props) {
      const { directory, routable, teamRemote, sessionId, useProjection, useSession, useSessions } = props
      const directoryState = useSnapshot(directory)
      const state = useMemo(() => localDirectoryState(directoryState), [directoryState])
      const catalog = useSnapshot(routable)
      const load = useCallback(() => {
        props.load()
        routable.load()
      }, [props.load, routable])
      const setTeamEnabled = useSnapshot(teamRemote)
      const teamMode = useProjection('agentTeam')
      const modelSelection = useProjection('modelSelection')
      const addressedChild = useSession(snapshot => snapshot.subagent != null)
      const running = useSession(snapshot => snapshot.running === true)
      const sessionOpen = useSession(snapshot => snapshot.openState === 'open')
      const listedChild = useSessions(snapshot => snapshot.byId[sessionId]?.origin === 'subagent')
      return h(ModelPicker, {
        ...props, load, state, catalog, setTeamEnabled, teamMode, modelSelection, running, sessionOpen,
        projectedEffort: state.current?.reasoningEffort,
        showTeam: !props.child && !addressedChild && !listedChild,
      })
    }

    function RemoteSessionPicker({
      sessionId, hostId, locked, connectionEpoch, available, useProjection, useSession, report, selectChild,
      guard, getBinding, selectionOperations, controlOperations, remoteDisplay, routable, ...props
    }) {
      const epoch = useSnapshot(connectionEpoch)
      useSnapshot(remoteDisplay)
      const { controlsRevision } = useSnapshot(routable)
      const backend = useMemo(() => createSessionHost(sessionId, report, selectChild), [epoch, report, sessionId, selectChild])
      const projection = useProjection('modelSelection')
      const running = useSession(snapshot => snapshot.running === true)
      const removed = useSession(snapshot => snapshot.removed === true)
      available = available && !removed
      const { value: catalog, error } = useSnapshot(backend.catalog)
      const [pendingTarget, setPending] = useState(undefined)
      const [receipt, setReceipt] = useState(null)
      const lifetime = useRef(null)
      const binding = getBinding()
      useLayoutEffect(() => {
        const token = {}
        lifetime.current = token
        setPending(undefined)
        setReceipt(null)
        const disconnect = available ? backend.connect() : NOOP
        return () => {
          lifetime.current = null
          disconnect()
        }
      }, [available, backend])
      useEffect(() => {
        if (backend.catalog.getSnapshot().error !== null) backend.load()
      }, [backend, controlsRevision])
      const seenProjection = useRef(projection)
      useLayoutEffect(() => {
        seenProjection.current = projection
        setReceipt(null)
      }, [projection])
      const boundSelection = (receipt?.binding === binding && receipt?.backend === backend
        && seenProjection.current === projection ? receipt?.selection : undefined)
        ?? projectedSelection(projection, hostId, undefined)
      const current = boundSelection ?? (selectChild === undefined ? projectedSelection(projection, hostId, catalog?.default) : null)
      const state = useMemo(() => hostDirectoryState(catalog, current, error), [catalog, current, error])
      const availability = useMemo(() => ({ ...hostAvailability(catalog), controlsRevision }), [catalog, controlsRevision])
      const provider = boundSelection?.provider
      const model = boundSelection?.model
      const address = useMemo(() => available && binding?.sessionId === sessionId && provider !== undefined
        ? remoteControlsAddress(binding.sessionId, `zr~${hostId}~${provider}`, model)
        : null, [available, binding, hostId, model, provider, sessionId])
      const currentAddress = useRef(address)
      useLayoutEffect(() => {
        currentAddress.current = address
        return () => { currentAddress.current = null }
      }, [address])
      const isAddressCurrent = useCallback(candidate => getBinding() === binding
        && currentAddress.current?.sessionId === candidate?.sessionId
        && currentAddress.current?.provider === candidate?.provider && currentAddress.current?.model === candidate?.model,
      [binding, getBinding])
      const authority = remoteDisplay.authority(sessionId)
      const grant = available && binding?.sessionId === sessionId ? remoteDisplay.grant(sessionId) : undefined
      const cached = grant === undefined ? undefined : remoteDisplay.read(sessionId)
      const display = cached !== undefined && (projection === undefined && boundSelection === null
        || cached.provider === boundSelection?.provider && cached.model === boundSelection?.model) ? cached : undefined
      const selectedProvider = boundSelection?.provider
      const selectedModel = boundSelection?.model
      useLayoutEffect(() => {
        const previous = remoteDisplay.read(sessionId)
        if (previous !== undefined && (projection !== undefined || selectedProvider !== undefined)
          && (previous.provider !== selectedProvider || previous.model !== selectedModel)) remoteDisplay.forget(sessionId)
      }, [projection, remoteDisplay, selectedModel, selectedProvider, sessionId])
      const projectedEffort = boundSelection?.reasoningEffort
      const rememberLabel = useCallback((expected, label) => {
        if (address !== null && isAddressCurrent(address)) remoteDisplay.rememberLabel(sessionId, expected, label)
      }, [address, isAddressCurrent, remoteDisplay, sessionId])
      const remoteControls = useMemo(() => ({ address, isAddressCurrent, authority, grant, remoteDisplay }), [address, authority, grant, isAddressCurrent, remoteDisplay])
      const applySelection = useCallback((selection, waitForControls, isCurrent, afterSwitch) => {
        const token = lifetime.current
        if (locked || !available || token == null || binding == null || getBinding() !== binding
          || selectionOperations.has(binding)) return
        setPending(selection)
        const operation = (async () => {
          if (waitForControls !== undefined) await waitForControls
          try {
            if (lifetime.current !== token || getBinding() !== binding || isCurrent() === false) {
              throw new Error('Model selection changed')
            }
            const selected = await backend.select(selection)
            if (lifetime.current === token && getBinding() === binding && seenProjection.current === projection) {
              setReceipt({ binding, backend, selection: selected })
            }
            if (afterSwitch) {
              if (selected.model !== selection.model || selected.provider !== selection.provider) throw new Error('Model selection changed')
              await afterSwitch(() => lifetime.current === token && getBinding() === binding && (seenProjection.current === projection
                || (currentAddress.current?.model === selected.model && currentAddress.current.provider === `zr~${hostId}~${selected.provider}`)))
            }
          } catch (error) {
            if (lifetime.current === token && getBinding() === binding) report('error.action', error)
            throw error
          }
        })().finally(() => {
          selectionOperations.delete(binding)
          if (lifetime.current === token) setPending(undefined)
        })
        selectionOperations.set(binding, operation)
        void operation.catch(() => {})
      }, [available, backend, binding, getBinding, hostId, locked, projection, report, selectionOperations])
      const waitForSelection = useCallback(() => selectionOperations.get(binding), [binding, selectionOperations])
      const load = useCallback(() => {
        backend.load()
        backend.favorites.refresh()
      }, [backend])
      return h(ModelPicker, {
         ...props, sessionId, locked, available, running, state, catalog: availability, pendingTarget, applySelection,
        showProviderIds: true, controlOperations, remoteControls, remoteDisplay: display, rememberLabel, projectedEffort,
        load, favorites: backend.favorites, guard, getBinding, waitForSelection,
      })
    }

    function DraftPickerView({
      hostId, catalog, catalogError = null, selection, onSelect, openerRef, disabled = false,
      modelControls, modelControlSelection, onSelectModelControl,
      favorites, setFavorite, favoritesError = null, onReload = NOOP, onReloadFavorites = NOOP,
      locale, profileFavorites, report,
    }) {
      useSnapshot(locale)
      const profile = useSnapshot(hostId === 'local' && favorites === undefined ? profileFavorites : NO_PROFILE_FAVORITES)
      const [pending, setPending] = useState(EMPTY_PENDING)
      const writes = useRef(new Set())
      const favoriteState = profile ?? {
        entries: favorites?.filter(entry => originalSelection(entry) !== null) ?? EMPTY_LIST,
        writable: setFavorite !== undefined && favoritesError === null && !disabled,
        error: favoritesError,
        pending,
      }
      const toggle = async (provider, model, favorite) => {
        if (profile !== undefined) {
          if (!disabled) profileFavorites.toggle(provider, model, favorite)
          return
        }
        const key = favoriteKey({ provider, model })
        if (!favoriteState.writable || writes.current.has(key) || !originalProvider(provider)) return
        writes.current.add(key)
        setPending(new Set(writes.current))
        try {
          await setFavorite({ provider, model, favorite })
        } catch (error) {
          report('error.favoritesSave', error)
        } finally {
          writes.current.delete(key)
          setPending(new Set(writes.current))
        }
      }
      const current = originalSelection(selection) ?? originalSelection(catalog?.default)
      const pendingControls = useRef(null)
      // Zen replaces its draft control callback after resolving the new route.
      useLayoutEffect(() => {
        const pending = pendingControls.current
        if (!pending) return
        if (pending.hostId !== hostId || current?.provider !== pending.provider || current?.model !== pending.model) {
          pendingControls.current = null
          return
        }
        if (!onSelectModelControl || !modelControls || pending.previous === modelControls) return
        pendingControls.current = null
        for (const [field, value] of Object.entries(pending.changes)) {
          if (modelControls[field]?.options?.includes(value)) onSelectModelControl(field, value)
        }
      }, [hostId, current?.provider, current?.model, modelControls, onSelectModelControl])
      const confirmDraft = (next, changes) => {
        const same = next.provider === current?.provider && next.model === current?.model
        pendingControls.current = !same && Object.keys(changes).length
          ? { ...next, hostId, previous: modelControls, changes } : null
        onSelect(next)
        if (same) for (const [field, value] of Object.entries(changes)) onSelectModelControl?.(field, value)
      }
      const state = hostDirectoryState(catalog, current, catalogError)
      return h(ModelPicker, {
        sessionId: hostId, available: true, locked: disabled, state, catalog: hostAvailability(catalog),
        load: onReload, favoriteState, toggleFavorite: toggle,
        reloadFavorites: profile === undefined ? onReloadFavorites : profileFavorites.refresh,
        applySelection: confirmDraft, openerRef, draftMode: true, showProviderIds: true, t: locale.bind(NS),
        modelControls, modelControlSelection, onSelectModelControl,
      })
    }

    /** Shared trigger and card for a Session or a new-conversation draft. */
    function ModelPicker({
      locked, available, directory = EMPTY_DIRECTORY, state, catalog, load, select, favorites = EMPTY_FAVORITES_STORE,
      favoriteState: controlledFavorites, toggleFavorite = favorites.toggle, reloadFavorites = favorites.refresh,
      setTeamEnabled, teamMode, modelSelection, showTeam, child = false, running = false, sessionOpen = false,
      controlOperations, guard, getBinding = NO_BINDING, remoteControls, remoteDisplay, rememberLabel, projectedEffort, waitForSelection,
      pendingTarget: selectionTarget, applySelection,
      modelControls, modelControlSelection, onSelectModelControl,
      sessionId, composerId, getSessionScope, registerPickerOpener, openerRef, draftMode = false, showProviderIds = false, t,
    }) {
      const storedFavorites = useSnapshot(favorites)
      const favoriteState = controlledFavorites ?? storedFavorites
      const { entries: favoriteList } = favoriteState
      const teamDescriptionId = React.useId()
      const [teamPending, setTeamPending] = useState(false)
      const [disableRequest, setDisableRequest] = useState(null)

      const [open, setOpen] = useState(false)
      const [guardedBinding, setGuardedBinding] = useState(null)
      const dock = React.useContext(getDockContext())
      const [menu, setMenu] = useState('models')
      const [showKeys, setShowKeys] = useState(false)
      const [keyboard, setKeyboard] = useState(false)
      const [copyStatus, setCopyStatus] = useState(null)
      const touch = useRef(null)
      const scope = JSON.stringify([draftMode ? 'draft' : 'session', sessionId, composerId])
      const [filter, setFilter] = useState(() => ({ scope, order: readFilters().get(scope) ?? [] }))
      const [visit, setVisit] = useState(null)
      const [history, setHistory] = useState({ scope, keys: [] })
      const [favoriteOrder, setFavoriteOrder] = useState(null)
      const [query, setQuery] = useState('')
      const [highlight, setHighlight] = useState(0)
      const [choice, setChoice] = useState(null)
      const [description, setDescription] = useState(null)
      const confirmRef = useRef(null)
      const [menuPos, setMenuPos] = useState(null)
      const [menuReady, setMenuReady] = useState(false)
      const [toast, setToast] = useState(null)
      const [composing, setComposing] = useState(false)
      const [focusSync, setFocusSync] = useState(0)

      const rootRef = useRef(null)
      const triggerRef = useRef(null)
      const speedRef = useRef(null)
      const windowRef = useRef(null)
      const dockAnchorRef = useRef(null)
      const activeTrigger = { models: triggerRef, speed: speedRef, contextWindow: windowRef }[menu]
      const panelRef = useRef(null)
      const modelPanelShownRef = useRef(false)
      const modelPanelForceVisibleRef = useRef(false)
      const searchRef = useRef(null)
      const railRef = useRef(null)
      const lastTriggerSelectionRef = useRef(null)
      const lastTriggerLabelRef = useRef(null)
      const lastTriggerLabelSessionRef = useRef(null)
      const rowRefs = useRef([])
      const toastSeq = useRef(0)
      const lastActionRef = useRef('load')
      const openRef = useRef(false)
      const draftRef = useRef(null)
      const closeRef = useRef(null)
      const waitRef = useRef(null)
      const searchManualRef = useRef(false)
      const searchSettleRef = useRef(null)
      const searchQueryRef = useRef(null)
      const [, redrawDraft] = useState(0)

      useSnapshot(controlOperations ?? EMPTY_CONTROLS)
      const binding = getBinding()
      const pendingTarget = controlOperations?.modelTarget(binding) ?? selectionTarget
      const groups = state.groups
      const current = state.current
      const displaySelection = pendingTarget ?? current
      const favoriteKeys = useMemo(
        () => new Set(favoriteList.map(favoriteKey)),
        [favoriteList],
      )
      const routableKnown = catalog.status === 'ready'
      const routableSet = useMemo(() => new Set(catalog.providers), [catalog.providers])

      /** Every advertised model with the provider facts the rows render. */
      const allRows = useMemo(() => {
        const rows = []
        groups.forEach((group, groupIndex) => {
          group.models.forEach((model, modelIndex) => {
            const key = `${group.id}\u0000${model.id}`
            rows.push({
              key,
              provider: group.id,
              providerName: showProviderIds ? group.id : displayProviderName(group.name),
              model,
              groupIndex,
              modelIndex,
              favorite: favoriteKeys.has(favoriteKey(favoriteAddress(group.id, model.id))),
              unavailable: routableKnown && !routableSet.has(group.id),
            })
          })
        })
        return rows
      }, [groups, favoriteKeys, routableKnown, routableSet, showProviderIds])

      const rowByKey = useMemo(() => new Map(allRows.map(row => [row.key, row])), [allRows])
      const currentRow = displaySelection === null
        ? undefined
        : rowByKey.get(`${displaySelection.provider}\u0000${displaySelection.model}`)
      const reasoning = current === null ? undefined
        : rowByKey.get(`${current.provider}\u0000${current.model}`)?.model.reasoning

      // Record only committed selections. An optimistic switch or an effort
      // edit must not evict the last successfully used model.
      const currentKey = current && `${current.provider}\u0000${current.model}`
      useEffect(() => {
        if (!currentKey || pendingTarget || !rowByKey.has(currentKey)) return
        setHistory(previous => {
          const keys = previous.scope === scope ? previous.keys : EMPTY_LIST
          if (keys[0] === currentKey) return previous
          return { scope, keys: [currentKey, ...keys.filter(key => key !== currentKey)].slice(0, 2) }
        })
      }, [scope, currentKey, rowByKey, pendingTarget])
      useLayoutEffect(() => {
        if (filter.scope !== scope) {
          setFilter({ scope, order: readFilters().get(scope) ?? [] })
          setVisit(null)
          setFavoriteOrder(null)
        }
      }, [scope, filter.scope])
      const recent = history.scope === scope ? history.keys : EMPTY_LIST
      const preferred = filter.scope === scope ? filter.order : EMPTY_LIST
      const order = visit ?? preferred
      const providers = useMemo(() => {
        const rank = id => order.includes(id) ? order.indexOf(id) : order.length
        return groups.filter(group => group.models.length).map(group => ({
          id: group.id, name: showProviderIds ? group.id : displayProviderName(group.name),
        })).sort((a, b) => rank(a.id) - rank(b.id))
      }, [groups, order, showProviderIds])
      const pane = preferred[0] && providers.some(p => p.id === preferred[0])
        && (!routableKnown || routableSet.has(preferred[0])) ? preferred[0] : ''
      const searching = normalize(query).length > 0

      // Keep a clicked star under the pointer until the next open. Initial
      // asynchronous favorite reads still take effect as soon as they arrive.
      const paneRows = useMemo(() => {
        const rank = row => {
          const index = recent.indexOf(row.key)
          if (index !== -1) return index
          return (favoriteOrder?.has(row.key) ?? row.favorite) ? 2 : 3
        }
        return allRows.filter(row => !pane || row.provider === pane).sort((a, b) => rank(a) - rank(b))
      }, [allRows, pane, recent, favoriteOrder])

      /** The visible order is shared by rendering, keyboard navigation, and jump shortcuts. */
      const visibleRows = useMemo(() => {
        if (searching) {
          const scored = []
          for (const row of allRows) {
            const score = scoreRow(row, query)
            if (score !== null) scored.push({ row, score })
          }
          scored.sort((left, right) => {
            if (left.score !== right.score) return left.score - right.score
            const leftFavorite = left.row.favorite ? 0 : 1
            const rightFavorite = right.row.favorite ? 0 : 1
            if (leftFavorite !== rightFavorite) return leftFavorite - rightFavorite
            if (left.row.groupIndex !== right.row.groupIndex) return left.row.groupIndex - right.row.groupIndex
            if (left.row.modelIndex !== right.row.modelIndex) return left.row.modelIndex - right.row.modelIndex
            return searchText(left.row).localeCompare(searchText(right.row))
          })
          return scored.map(entry => entry.row)
        }
        return paneRows
      }, [allRows, paneRows, query, searching])

      /** Cmd/Ctrl+1..9 for the first nine visible rows. */
      const jumpLabels = useMemo(() => new Map(visibleRows.slice(0, JUMP_COUNT)
        .map((row, index) => [row.key, jumpLabel(index)])), [visibleRows])

      const busy = pendingTarget !== undefined
      const controlsBusy = busy || state.pending != null || state.status === 'selecting'
      const provider = current?.provider
      const model = current?.model
      const localAddress = useMemo(() => !draftMode && remoteControls === undefined && available
        && typeof sessionId === 'string' && sessionId.length > 0 && !sessionId.startsWith('zr~')
        && originalProvider(provider) && typeof model === 'string'
        ? { sessionId, provider, model }
        : null, [draftMode, remoteControls, available, sessionId, provider, model])
      const address = remoteControls === undefined ? localAddress : remoteControls.address
      const generation = controlOperations?.generation()
      const entry = controlOperations?.route(binding, address) ?? null
      const confirmed = entry?.confirmed
      useLayoutEffect(() => {
        if (entry !== null && localAddress !== null) return controlOperations.watchLocal(entry)
      }, [controlOperations, entry, localAddress])
      useLayoutEffect(() => {
        if (entry === null || remoteControls === undefined) return
        const isCurrent = () => remoteControls.isAddressCurrent(entry.address)
        entry.isCurrent = isCurrent
        const { authority, grant, remoteDisplay } = remoteControls
        const scopes = entry.displayScopes ??= new Map()
        scopes.set(isCurrent, () => {
          const removalEpoch = remoteDisplay.removalEpoch()
          const authorized = () => remoteDisplay.authority(entry.address.sessionId) === authority
            && remoteDisplay.grant(entry.address.sessionId) === grant && remoteDisplay.removalEpoch() === removalEpoch
          const cached = remoteDisplay.read(entry.address.sessionId)
          const sameModel = cached?.model === entry.address.model
            && cached?.provider === entry.address.provider.slice(REMOTE_PROVIDER.exec(entry.address.provider)[0].length)
          return { authority, grant, projectedEffort, cached: sameModel ? cached : undefined, authorized,
            current: () => scopes.has(isCurrent) && isCurrent() && authorized() }
        })
        return () => {
          scopes.delete(isCurrent)
          if (entry.isCurrent === isCurrent) entry.isCurrent = scopes.keys().next().value
          if (scopes.size === 0) window.clearTimeout(entry.inactiveRetry)
        }
      }, [entry, projectedEffort, remoteControls])
      const canGuard = binding != null && guardedBinding === binding
      const batchEnabled = canGuard && confirmed?.batch === true
      const pending = entry?.pending ?? []
      const pendingChanges = Object.assign({}, ...pending.map(batch => batch.changes))
      const pendingWindowId = entry?.inactive ? undefined : confirmed?.pendingWindow?.id
      const draftControls = draftMode && current !== null && record(modelControls) ? modelControls : undefined
      const draftControlsPending = draftMode
        && typeof onSelectModelControl === 'function'
        && !record(modelControls)
      const draftSpeed = validControl(draftControls?.speed, speed => SPEEDS.has(speed)) ? draftControls.speed : undefined
      const draftWindow = validControl(draftControls?.contextWindow, validTokens) ? draftControls.contextWindow : undefined
      const values = {
        reasoningEffort: batchEnabled && !child ? confirmed.reasoningEffort : current?.reasoningEffort ?? null,
        speed: draftMode ? draftControlValue(draftSpeed, modelControlSelection?.speed) : confirmed?.speed?.value,
        contextWindow: draftMode ? draftControlValue(draftWindow, modelControlSelection?.contextWindow)
          : confirmed?.pendingWindow?.target ?? confirmed?.contextWindow?.value,
        ...pendingChanges,
      }
      const effectiveWindow = confirmed?.runningEdits === true ? confirmed.contextWindow?.value : values.contextWindow
      const draft = draftRef.current?.entry === entry ? draftRef.current : null
      const editedValues = { ...values, ...draft?.changes }
      const menuControls = draftMode ? {
        speed: draftSpeed, contextWindow: draftWindow,
        efforts: validOptions(draftControls?.efforts, validEffort) ? draftControls.efforts : undefined,
      } : draft === null ? confirmed : draft.base
      const menuBatch = canGuard && menuControls?.batch === true
      const nativeRemoteEffort = remoteControls !== undefined && menuControls?.batch !== true
      const revokedDisplay = remoteControls !== undefined && (remoteControls.authority.blocked || entry?.displayRejected
        || (entry?.confirmedAuthority !== undefined && entry.confirmedAuthority !== remoteControls.authority))
      // A history grant only controls cached labels. A live batch has its own
      // authorization and revision, but a native edit has no such receipt.
      const blockedNative = revokedDisplay && (!menuBatch || child)
      // Older Magpie installations can return an empty view for unlisted
      // models. Only a positive Host capability unlocks their controls.
      const nativeRoute = provider !== 'magpie' && provider !== 'dsh-magpie-connect'
        && nativeControls(confirmed) && nativeControls(menuControls)
      const runningBatch = menuControls?.batch === true && confirmed?.runningEdits === true && menuControls.runningEdits === true
      const runningNativeDraft = (running || draft?.running === true) && menuControls?.batch !== true
      // Only the child selection RPC can restore a nonresident continuable
      // child. Neither a missing session nor a later refusal grants this path.
      const restoreChild = child && !running && entry?.inactive === SESSION_INACTIVE
        && entry.reading === undefined && (entry.loadError === undefined || entry.loadError === SESSION_INACTIVE)
      const requireFreshRead = (runningNativeDraft && nativeRoute) || (running && child)
      const loadingControls = entry !== null && !restoreChild && entry.loadError === undefined
        && (confirmed === undefined || (requireFreshRead && entry.reading !== undefined))
      // Preserve the idle local fallback on a transient first lookup failure.
      // Cached controls, authorization failures and running sessions never use it.
      const legacyIdle = !running && localAddress !== null && confirmed === undefined
        && entry?.loadError?.status === 503
      function disabledReason(field) {
        if (controlsBusy) return 'status.switchingModel'
        if (locked || !available || (running && revokedDisplay) || (blockedNative && field === 'effort')) return 'status.controlsUnavailable'
        if (teamPending) return 'status.teamSaving'
        if (currentRow?.unavailable || (running && (catalog.status === 'error' || state.status === 'error'))) {
          return 'status.modelUnavailable'
        }
        if (draftMode) return field !== 'effort' && !onSelectModelControl ? 'status.controlsUnavailable' : undefined
        if (field === 'effort' && restoreChild) return
        if (entry?.inactive) return 'error.sessionInactive'
        if (entry?.loadError !== undefined && !legacyIdle) return 'status.controlsUnavailable'
        if (loadingControls) return 'status.controlsLoading'
        if (entry === null) return 'status.controlsUnavailable'
        // Children may have no composer prompt to guard. Their own selection
        // RPC still needs a native route or the Host's in-run permission.
        if (field === 'effort' && child) return running && !nativeRoute && !runningBatch ? 'status.controlsIdleOnly' : undefined
        if (!canGuard) return 'status.controlsUnavailable'
        if (running && !runningBatch) {
          if (field !== 'effort' || !nativeRoute) return 'status.controlsIdleOnly'
          if (!routableKnown || state.status !== 'ready') return 'status.loading'
        }
      }
      const { efforts, speed, contextWindow } = menuControls ?? {}
      const options = useMemo(() => {
        const effortOptions = reasoning?.efforts
          .filter(level => level.id !== undefined && (efforts === undefined || efforts.includes(level.id)))
          .map(level => ({ value: level.id, label: level.name })) ?? []
        return {
          effort: effortOptions,
          speed: speed?.options.map(value => ({ value, label: t(`speed.${value}`) })) ?? [],
          contextWindow: contextWindow?.options.map(value => ({
            value,
            label: compactTokens(value),
            ariaLabel: t('contextWindow.tokens', { count: value }),
          })) ?? [],
        }
      }, [reasoning, efforts, menuBatch, draftMode, speed, contextWindow, t])
      const effectiveEffort = values.reasoningEffort ?? reasoning?.defaultEffort
      const effortLabel = reasoning === undefined || options.effort.length === 0 ? undefined
        : effectiveEffort === undefined ? t('effort.providerDefault')
        : reasoning.efforts.find(level => level.id === effectiveEffort)?.name ?? effectiveEffort
      const useDisplay = confirmed === undefined || entry?.inactive !== undefined
      const shownWindow = revokedDisplay ? undefined : useDisplay && effectiveWindow === undefined ? remoteDisplay?.window : effectiveWindow
      const shownSpeed = revokedDisplay ? undefined : useDisplay && values.speed === undefined ? remoteDisplay?.speed : values.speed
      const windowLabel = busy || shownWindow === undefined ? undefined
        : t('contextWindow.tokens', { count: shownWindow })
      const speedLabel = busy || shownSpeed === undefined ? undefined : t(`speed.${shownSpeed}`)
      const controlsError = !busy && localAddress !== null && entry?.loadError !== undefined
        ? t(windowLabel || speedLabel ? 'trigger.controlsStale' : 'trigger.controlsError') : undefined
      const controlLabels = [controlsError].filter(Boolean)
      const triggerSelection = displaySelection ?? remoteDisplay ?? null
      const cachedTriggerPresentation = remoteControls?.remoteDisplay.readTriggerPresentation(sessionId)
      const commonTriggerPresentation = TRIGGER_PRESENTATION_CACHE.get(sessionId)
      const canReuseTriggerPresentation = remoteControls === undefined || remoteControls.authority.blocked !== true
      const displayTriggerSelection = triggerSelection
        ?? (state.status === 'loading' && canReuseTriggerPresentation
          ? lastTriggerSelectionRef.current ?? cachedTriggerPresentation?.selection
            ?? commonTriggerPresentation?.selection ?? null : null)
      useLayoutEffect(() => {
        if (triggerSelection !== null) lastTriggerSelectionRef.current = triggerSelection
        else if (triggerSelection === null && state.status !== 'loading') lastTriggerSelectionRef.current = null
      }, [state.status, triggerSelection])
      const triggerRow = currentRow ?? (triggerSelection === null ? undefined
        : rowByKey.get(`${triggerSelection.provider}\u0000${triggerSelection.model}`))
      const waiting = displayTriggerSelection === null && state.status === 'loading'

      const cachedLabel = revokedDisplay ? undefined : remoteDisplay?.label
      const sameEffort = current === null || cachedLabel?.projectedEffort === projectedEffort
      const liveBatch = !child && remoteControls !== undefined && !revokedDisplay && confirmed?.batch === true
        && entry.confirmedProjectionEffort === projectedEffort
      const displayReasoning = triggerRow === undefined ? cachedLabel?.reasoning : triggerRow.model.reasoning
      const displayEffort = liveBatch ? confirmed.reasoningEffort
        : cachedLabel !== undefined && sameEffort ? cachedLabel.effort : current?.reasoningEffort
      const displayEffectiveEffort = displayEffort ?? displayReasoning?.defaultEffort
      const remoteEffort = displayReasoning === undefined || (currentRow && !options.effort.length) ? undefined : displayEffectiveEffort === undefined
        ? t('effort.providerDefault')
        : displayReasoning.efforts.find(level => level.id === displayEffectiveEffort)?.name ?? displayEffectiveEffort
      const matchingLabel = busy ? undefined : cachedLabel
      const modelLabel = waiting
        ? t('trigger.loading')
        : displayTriggerSelection === null ? t('trigger.fallback')
          : displayTriggerSelection.model
      const triggerProviderName = triggerRow?.providerName ?? (matchingLabel === undefined ? undefined : displayTriggerSelection?.provider)
      const triggerEffort = busy ? undefined : remoteControls === undefined ? effortLabel : remoteEffort
      const hasEffortLadder = Array.isArray(displayReasoning?.efforts) && displayReasoning.efforts.length > 0
        && options.effort.length > 0
      const triggerEffortId = busy || !hasEffortLadder ? undefined
        : remoteControls === undefined ? effectiveEffort : displayEffectiveEffort
      useLayoutEffect(() => {
        if (revokedDisplay || busy || confirmed === undefined || entry?.inactive) return
        if (currentRow === undefined && (!liveBatch || cachedLabel === undefined)) return
        rememberLabel?.(remoteDisplay, { name: modelLabel, reasoning: displayReasoning, effort: displayEffort, projectedEffort })
      }, [busy, cachedLabel, confirmed, currentRow, displayEffort, displayReasoning, entry?.inactive, liveBatch,
        modelLabel, projectedEffort, rememberLabel, remoteDisplay, revokedDisplay])
      const triggerLabel = triggerEffortId === undefined ? modelLabel : `${modelLabel}:${triggerEffortId}`
      const loadingPreviousLabel = canReuseTriggerPresentation && !revokedDisplay
        && (remoteControls === undefined || remoteControls.grant !== undefined)
        && state.status === 'loading' && triggerSelection === null
        ? lastTriggerLabelSessionRef.current === sessionId
          ? lastTriggerLabelRef.current : cachedTriggerPresentation?.label ?? commonTriggerPresentation?.label
        : null
      const displayTriggerLabel = loadingPreviousLabel ?? triggerLabel
      const triggerVisualEffort = loadingPreviousLabel === null && triggerEffort !== undefined
        ? String(triggerEffort).replace(/^./u, character => character.toLowerCase()) : undefined
      useLayoutEffect(() => {
        if (remoteControls?.authority.blocked === true || revokedDisplay) {
          lastTriggerLabelRef.current = null
          lastTriggerLabelSessionRef.current = null
          TRIGGER_PRESENTATION_CACHE.delete(sessionId)
          return
        }
        if (state.status !== 'loading' && triggerSelection !== null) {
          lastTriggerLabelRef.current = triggerLabel
          lastTriggerLabelSessionRef.current = sessionId
          if (!busy) TRIGGER_PRESENTATION_CACHE.set(sessionId, { selection: triggerSelection, label: triggerLabel })
          if (remoteControls !== undefined && !revokedDisplay && remoteControls.grant !== undefined) {
            remoteControls.remoteDisplay.rememberTriggerPresentation(sessionId, { selection: triggerSelection, label: triggerLabel })
          }
        } else if (state.status !== 'loading' && triggerSelection === null) {
          lastTriggerLabelRef.current = null
          lastTriggerLabelSessionRef.current = null
          TRIGGER_PRESENTATION_CACHE.delete(sessionId)
        }
      }, [remoteControls, revokedDisplay, sessionId, state.status, triggerLabel, triggerSelection])
      const triggerAria = waiting
        ? t('trigger.loading')
        : displayTriggerSelection === null
          ? t('trigger.fallback')
          : triggerEffort === undefined
            ? t('trigger.aria', { model: modelLabel })
            : t('trigger.ariaEffort', { model: modelLabel, effort: triggerEffort })
      const triggerUnavailable = currentRow?.unavailable === true
        || (displaySelection !== null && routableKnown && !routableSet.has(displaySelection.provider))

      const reload = useCallback(() => {
        lastActionRef.current = 'load'
        load()
      }, [load])

      // The host can withdraw runningEdits or claim a native route while an
      // editor is open. An old draft must never change its transport on close.
      const writableDraft = canGuard && !locked && !blockedNative && (menuBatch
        ? confirmed?.batch === true && (!running || (runningBatch && !revokedDisplay))
        : !confirmed?.batch && (!runningNativeDraft || (nativeRoute && routableKnown && currentRow?.unavailable === false && state.status === 'ready')))
      const saveDraft = useCallback(() => {
        const draft = draftRef.current
        draftRef.current = null
        if (draft === null || draft.entry !== entry || Object.keys(draft.changes).length === 0 || getBinding() !== binding) return
        const isCurrent = () => {
          if (!writableDraft || getBinding() !== binding || entry.inactive || (entry.loadError !== undefined && !legacyIdle)) return false
          if (runningNativeDraft && (entry.reading || !nativeControls(entry.confirmed))) return false
          if (remoteControls) return remoteControls.isAddressCurrent(entry.address)
          const { current: latest, groups, status } = directory.getSnapshot()
          if (runningNativeDraft) {
            const group = groups.find(group => group.id === entry.address.provider)
            const model = group?.models.find(model => model.id === entry.address.model)
            const levels = model?.reasoning?.efforts
            const target = draft.changes.reasoningEffort
            if (status !== 'ready' || !levels?.some(level => validEffort(level.id) && (target === null || level.id === target))) return false
          }
          return latest?.provider === entry.address.provider && latest?.model === entry.address.model
        }
        // The save queue checks isCurrent before any I/O. A revoked draft must
        // follow the same unsaved-changes and submission path as a rejected POST.
        controlOperations.commit(entry, draft.changes, draft.base, draft.predecessor, select, isCurrent)
      }, [binding, controlOperations, directory, entry, getBinding, legacyIdle, remoteControls, runningNativeDraft, select, writableDraft])

      const shortcutOrigin = useRef(null)
      const close = useCallback((restoreFocus, cancel = false, target) => {
        if (!openRef.current) return
        const origin = shortcutOrigin.current
        shortcutOrigin.current = null
        setChoice(null)
        const focused = document.activeElement
        const ownsFocus = panelRef.current?.contains(focused) || rootRef.current?.contains(focused)
          || speedRef.current?.contains(focused) || windowRef.current?.contains(focused)
        if (cancel) draftRef.current = null
        else if (menu === 'models') confirmRef.current(target)
        else saveDraft()
        openRef.current = false
        setOpen(false)
        setShowKeys(false)
        setKeyboard(false)
        setVisit(null)
        setFavoriteOrder(null)
        setCopyStatus(null)
        setQuery('')
        setHighlight(0)
        if (restoreFocus !== true || !ownsFocus) return
        const trigger = activeTrigger.current ?? triggerRef.current
        queueMicrotask(() => {
          if (openRef.current || !rootRef.current) return
          if (document.activeElement !== focused && document.activeElement !== document.body) return
          if (!origin) {
            trigger?.focus({ preventScroll: true })
            return
          }
          const { editor, session } = origin
          if (origin.scope !== scope || getSessionScope?.() !== session || !isRendered(editor)
            || !editor.isContentEditable || editor.closest('[inert], [aria-disabled="true"]')
            || !rootRef.current.closest('[data-composer-card]')?.contains(editor)) return
          // The public input facade restores Lexical's stored selection as well as focus.
          session.get('conversation')?.input.for(session).focus()
        })
      }, [saveDraft, activeTrigger, getSessionScope, scope, menu])

      useLayoutEffect(() => {
        closeRef.current = close
        waitRef.current = () => waitForSelection?.() ?? controlOperations?.wait(binding,
          remoteControls === undefined ? directory.getSnapshot().current : address, true)
      }, [address, binding, close, controlOperations, directory, remoteControls, waitForSelection])
      useLayoutEffect(() => {
        const unregister = !available || binding == null ? undefined
          : guard.register(binding, () => closeRef.current?.(), () => waitRef.current?.())
        setGuardedBinding(unregister === undefined ? null : binding)
        return unregister
      }, [available, binding, generation, guard, controlOperations])
      useLayoutEffect(() => {
        if (draftRef.current !== null && draftRef.current.entry !== entry) close(false, true)
      }, [entry, close])

      // Load on selection and refresh, including while closed so inline status is available.
      // Warm opens display cached values while the refresh runs.
      useEffect(() => {
        if (entry !== null) controlOperations.load(entry)
      }, [entry, catalog.controlsRevision, controlOperations, projectedEffort, remoteControls])
      const previousLocal = useRef(null)
      useEffect(() => {
        const previous = previousLocal.current
        previousLocal.current = { entry, sessionOpen, running }
        if (localAddress === null || entry === null || previous?.entry !== entry) return
        if ((sessionOpen && !previous.sessionOpen) || (running && !previous.running)) controlOperations.recoverLocal(entry)
      }, [controlOperations, entry, localAddress, running, sessionOpen])
      useEffect(() => {
        if (entry === null || pendingWindowId === undefined) return
        if (!running) {
          controlOperations.load(entry, 'settle')
          return
        }
        const timer = window.setInterval(() => { controlOperations.load(entry, 'poll') }, WINDOW_REFRESH_MS)
        return () => { window.clearInterval(timer) }
      }, [entry, pendingWindowId, running, controlOperations])

      const show = useCallback((target = 'models') => {
        if (!available || locked || !isRendered(rootRef.current)) return false
        setMenu(target)
        if (openRef.current) {
          if (target === 'models') searchRef.current?.focus({ preventScroll: true })
          return true
        }
        openRef.current = true
        setVisit(preferred)
        setQuery('')
        setHighlight(0)
        setOpen(true)
        reload()
        if (entry !== null) controlOperations.load(entry)
        return true
      }, [available, controlOperations, entry, preferred, locked, reload])

      useImperativeHandle(openerRef, () => show, [show])
      const showRef = useRef(show)
      useLayoutEffect(() => { showRef.current = show }, [show])
      useLayoutEffect(() => {
        if (!available || typeof composerId !== 'string') return
        return registerPickerOpener?.({ sessionId, composerId }, () => showRef.current())
      }, [available, composerId, registerPickerOpener, sessionId])

      /** Only a shortcut from this composer's editor should return to that editor. */
      const toggle = useCallback(() => {
        if (openRef.current) return close(true, true)
        const editor = document.activeElement?.closest('[data-composer-input]')
        const session = editor && rootRef.current?.closest('[data-composer-card]')?.contains(editor)
          ? getSessionScope?.() : undefined
        if (show() && session) shortcutOrigin.current = { editor, session, scope }
      }, [close, show, getSessionScope, scope])

      const openMenu = (target) => {
        if (openRef.current && target === menu) {
          const panelHidden = panelRef.current !== null
            && getComputedStyle(panelRef.current).visibility === 'hidden'
          if (panelHidden && modelPanelShownRef.current) {
            modelPanelForceVisibleRef.current = true
            setMenuReady(true)
            return
          }
          close(true)
        }
        else show(target)
      }

      const edit = (field, value, restoring = false) => {
        if (!openRef.current || entry === null || disabledReason(field === 'reasoningEffort' ? 'effort' : field)) return
        const baseline = batchEnabled ? values : { ...values, reasoningEffort: effectiveEffort ?? null }
        const editing = draftRef.current ?? {
          entry, running, values: baseline, base: canGuard ? confirmed : null, predecessor: pending.at(-1), changes: {}, restored: new Set(),
        }
        if (editing.entry !== entry) return
        if (restoring) editing.restored.add(field)
        else editing.restored.delete(field)
        if (editing.values[field] === value) delete editing.changes[field]
        else editing.changes[field] = value
        draftRef.current = editing
        redrawDraft(count => count + 1)
      }

      const discardFailed = () => {
        if (draft !== null) {
          for (const field of draft.restored) delete draft.changes[field]
          draft.restored.clear()
        }
        controlOperations.discard(entry)
      }

      const reportFailure = useCallback((text) => {
        setToast({ seq: ++toastSeq.current, text })
      }, [])

      const copy = useCallback(async (row) => {
        const card = panelRef.current
        if (!card) return
        const ok = await copyModelId(qualifiedModelId(row.provider, row.model.id), card)
        if (card === panelRef.current) {
          setCopyStatus({ key: row.key, ok, text: t(ok ? 'model.copied' : 'model.copyFailed') })
        }
      }, [t])
      useEffect(() => {
        if (!copyStatus) return
        const timer = window.setTimeout(() => setCopyStatus(null), 1600)
        return () => window.clearTimeout(timer)
      }, [copyStatus])

      // A touch press uses the same copy path and consumes its following tap.
      // Scroll gestures cancel before the timeout, including on WebKit.
      const cancelPress = useCallback(() => {
        window.clearTimeout(touch.current?.timer)
        touch.current = null
      }, [])
      useLayoutEffect(() => cancelPress, [cancelPress, menu, open, scope, query, pane])
      const startPress = (event, row) => {
        cancelPress()
        if (event.pointerType !== 'touch' || !event.isPrimary) return
        const press = { x: event.clientX, y: event.clientY, key: row.key, copied: false }
        touch.current = press
        press.timer = window.setTimeout(() => {
          press.copied = true
          void copy(row)
        }, 550)
      }

      const teamLocked = locked || controlsBusy || teamPending || pending.length > 0 || modelSelection === undefined
      const confirmDisable = disableRequest?.sessionId === sessionId
      const saveTeam = async (enabled, onFailure) => {
        if (teamLocked || setTeamEnabled === undefined) return false
        setTeamPending(true)
        try {
          const result = await setTeamEnabled(sessionId, enabled)
          if (result.ok) return true
          onFailure(t('team.failed', { message: result.error.message }))
        } catch (error) {
          onFailure(t('team.failed', { message: error instanceof Error ? error.message : String(error) }))
        } finally {
          setTeamPending(false)
        }
        return false
      }

      const selectTeam = (enabled) => {
        if (teamLocked) return
        if (!enabled && modelSelection.lastUsed !== null) {
          close()
          triggerRef.current?.focus()
          setDisableRequest({ sessionId, error: null })
          return
        }
        void saveTeam(enabled, reportFailure)
      }

      const confirmTeamDisable = async () => {
        const request = disableRequest
        const saved = await saveTeam(false, (error) => {
          setDisableRequest(current => current === request ? { ...request, error } : current)
        })
        if (saved) setDisableRequest(current => current === request ? null : current)
      }

      const cancelTeamDisable = () => {
        if (!teamPending) setDisableRequest(null)
      }

      const staged = choice?.scope === scope && choice.from === currentKey && choice.binding === binding
        && choice.generation === generation && menu === 'models' ? choice : null
      const candidate = staged ? rowByKey.get(staged.key) : undefined
      const switching = candidate && candidate.key !== currentKey
      const host = draftMode ? sessionId : REMOTE_PROVIDER.exec(sessionId)?.[1] ?? 'local'
      const targetKey = switching ? candidate.key : undefined
      const targetControls = description?.key === targetKey && description?.scope === scope && description.generation === generation
        ? description.controls : undefined
      useEffect(() => {
        if (!targetKey) return
        const controller = new AbortController()
        const [provider, model] = targetKey.split('\u0000')
        const finish = (controls, error) => {
          if (!controller.signal.aborted) setDescription({ key: targetKey, scope, generation, controls, error })
        }
        describeModel(host, provider, model, controller.signal).then(value => finish(value), error => finish({}, error))
        return () => controller.abort()
      }, [host, scope, targetKey, generation])
      useLayoutEffect(() => { setChoice(null); setDescription(null); setComposing(false) },
        [scope, currentKey, binding, generation, menu, open])

      // A pointer or keyboard gesture on a control claims the selection, so a
      // pending search preview cannot replace the row under the pointer.
      const engage = () => {
        searchManualRef.current = true
        if (staged?.implicit === true) setChoice({ ...staged, implicit: false })
      }

      const preselect = (row, changes = {}, source = {}) => {
        if (!row || row.unavailable || controlsBusy || locked || !available) return
        const implicit = source.implicit === true
        if (!implicit) searchManualRef.current = true
        else if (!rowRefs.current.includes(document.activeElement)) {
          // An automatic preview proposes this row, so the highlight must name it too.
          const index = visibleRows.indexOf(row)
          if (index >= 0) setHighlight(index)
          setKeyboard(true)
        }
        setChoice({ scope, from: currentKey, generation, binding, key: row.key, implicit,
          changes: { ...(row.key === staged?.key ? staged.changes : {}), ...changes } })
      }

      // Stopping input for a moment previews the first result. The preview
      // follows the filter without committing; any explicit gesture upgrades it.
      const searchFirstKey = visibleRows[0]?.key ?? null
      useLayoutEffect(() => {
        searchSettleRef.current = { visibleRows, preselect, staged }
      })
      useEffect(() => {
        if (searchQueryRef.current !== query) {
          searchQueryRef.current = query
          searchManualRef.current = false
        }
        if (!open || menu !== 'models' || !searching || composing) return
        const timer = window.setTimeout(() => {
          const latest = searchSettleRef.current
          if (latest === null || searchManualRef.current) return
          if (latest.staged !== null && latest.staged.implicit !== true) return
          const row = latest.visibleRows[0]
          if (!row || row.unavailable) return
          latest.preselect(row, {}, { implicit: true })
        }, SEARCH_SETTLE_MS)
        return () => { window.clearTimeout(timer) }
      }, [open, menu, query, searching, searchFirstKey, composing, scope, currentKey, binding, generation])

      // Moving focus off a row restores the automatic preview's highlight.
      // Read the committed choice here rather than in the focus listener:
      // a row click focuses search before its explicit choice commits.
      useLayoutEffect(() => {
        if (!open || menu !== 'models' || staged?.implicit !== true) return
        if (rowRefs.current.includes(document.activeElement)) return
        const index = visibleRows.findIndex(row => row.key === staged.key)
        if (index < 0) return
        if (highlight !== index) setHighlight(index)
        if (!keyboard) setKeyboard(true)
      }, [focusSync, open, menu, staged, visibleRows, highlight, keyboard])

      // Apply only the final target. Wait for its model receipt before saving route-specific settings.
      useLayoutEffect(() => {
        confirmRef.current = explicit => {
          const row = explicit ?? (staged?.implicit === true ? undefined : candidate)
          if (!row) return saveDraft()
          const same = row.key === currentKey
          const changes = staged?.key === row.key ? staged.changes : {}
          const { reasoningEffort, ...controls } = changes
          if (locked || !available || controlsBusy || row.unavailable || getBinding() !== binding) {
            draftRef.current = null
            return
          }
          if (same && !draftMode && (reasoningEffort === undefined || (!nativeRemoteEffort && !child))) {
            if (reasoningEffort !== undefined) edit('reasoningEffort', reasoningEffort)
            return saveDraft()
          }
          if (same && reasoningEffort !== undefined && disabledReason('effort')) return saveDraft()
          const effort = reasoningEffort ?? (same ? current.reasoningEffort : row.model.reasoning?.defaultEffort)
          const selection = { provider: row.provider, model: row.model.id, ...(effort == null ? {} : { reasoningEffort: effort }) }
          if (draftMode) return applySelection(selection, controls)
          if (!binding) return
          if (!same) draftRef.current = null
          else saveDraft()
          const targetAddress = { sessionId, provider: remoteControls ? `zr~${host}~${row.provider}` : row.provider, model: selection.model }
          const save = Object.keys(controls).length === 0 ? undefined : (valid = () => {
            const latest = directory.getSnapshot().current
            return getBinding() === binding && latest?.provider === selection.provider && latest.model === selection.model
          }) => controlOperations.saveSwitchedControls(binding, targetAddress, controls,
            () => generation === controlOperations.generation() && valid(), running)
          if (remoteControls) {
            applySelection(selection, controlOperations.wait(binding, address, true), () => remoteControls.isAddressCurrent(address), save)
          } else {
            lastActionRef.current = 'select'
            controlOperations.switchModel(binding, directory, selection, select, () => getBinding() === binding, save)
          }
        }
      })

      // The panel and all four buttons share one draft. Moving to another
      // button must neither save nor cancel an in-progress change.
      useLayoutEffect(() => {
        if (!open) return
        const focus = () => {
          const target = searchRef.current ?? panelRef.current?.querySelector('[data-t3mp-control]') ?? panelRef.current
          target?.focus({ preventScroll: true })
        }
        focus()
        const frame = window.requestAnimationFrame(() => {
          if (!panelRef.current?.contains(document.activeElement)) focus()
        })
        return () => { window.cancelAnimationFrame(frame) }
      }, [open, menu])

      // Highlight always names a live row of the shown pane.
      useEffect(() => {
        if (!open) return
        setHighlight(0)
      }, [open, pane, query])

      useEffect(() => {
        if (highlight >= visibleRows.length) setHighlight(0)
      }, [highlight, visibleRows.length])

      useEffect(() => {
        if (!open || menu !== 'models' || !keyboard) return
        rowRefs.current[highlight]?.scrollIntoView({ block: 'nearest' })
      }, [highlight, open, menu, keyboard])

      // Outside press closes the card.
      useEffect(() => {
        if (!open) return
        const onPointerDown = (event) => {
          if (rootRef.current?.contains(event.target) === true) return
          if (panelRef.current?.contains(event.target) === true) return
          if (speedRef.current?.contains(event.target) || windowRef.current?.contains(event.target)) return
          close(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
      }, [close, open])

      // Escape and jump chords work even when focus has moved outside the picker.
      useEffect(() => {
        if (!open) return
        const onKeyDown = (event) => {
          if (!openRef.current || event.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close(true, true)
            return
          }
          if (menu !== 'models') return
          if (event.key === (isCommandPlatform() ? 'Meta' : 'Control')) setShowKeys(true)
          if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyC') {
            event.preventDefault()
            event.stopPropagation()
            const row = visibleRows[highlight]
            if (row) void copy(row)
            return
          }
          if (locked || busy) return
          const index = jumpIndexFromEvent(event)
          if (index === null) return
          const row = visibleRows[index]
          if (row === undefined || (row.unavailable && row.provider !== provider)) return
          event.preventDefault()
          event.stopPropagation()
          setKeyboard(true)
          setHighlight(index)
          preselect(row)
        }
        const resetKeys = () => setShowKeys(false)
        const onKeyUp = event => { if (event.key === 'Meta' || event.key === 'Control') resetKeys() }
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('keyup', onKeyUp, true)
        window.addEventListener('blur', resetKeys)
        return () => {
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('keyup', onKeyUp, true)
          window.removeEventListener('blur', resetKeys)
        }
      }, [close, locked, busy, provider, open, visibleRows, menu, highlight, copy, preselect])

      // Lend this seat to the document-wide toggle chord. The handle reads the
      // live DOM and the current props, so it is never stale between the
      // keystroke and the render that follows it.
      useEffect(() => {
        if (!available) return undefined
        const handle = {
          enabled: () => locked !== true && isRendered(rootRef.current),
          hasFocus: () => {
            const focused = document.activeElement
            const root = rootRef.current
            return panelRef.current?.contains(focused) === true || root?.contains(focused) === true ||
              speedRef.current?.contains(focused) || windowRef.current?.contains(focused) ||
              root?.closest('[data-composer-card], [data-zen-remote="new-conversation"]')?.contains(focused) === true
          },
          toggle,
        }
        mountedPickers.add(handle)
        return () => { mountedPickers.delete(handle) }
      }, [available, locked, toggle])

      const hasTeam = showTeam && teamMode !== undefined && setTeamEnabled !== undefined
      const modelMenuPending = menu === 'models' && (controlsBusy || loadingControls)
      useEffect(() => {
        if (!open || menu !== 'models') return undefined
        let frame = 0
        let attempts = 0
        const focusSearch = () => {
          if (!openRef.current || menu !== 'models' || panelRef.current?.contains(document.activeElement)) return
          const input = searchRef.current
          if (input !== null) {
            input.focus({ preventScroll: true })
            return
          }
          if (attempts++ < 8) frame = window.requestAnimationFrame(focusSearch)
        }
        frame = window.requestAnimationFrame(focusSearch)
        return () => window.cancelAnimationFrame(frame)
      }, [menuReady, modelMenuPending, open, menu])
      // Align above the active button, including buttons portaled into the
      // dock. Let short results shrink and remeasure after async data arrives.
      useLayoutEffect(() => {
        if (!open) {
          setMenuPos(null)
          setMenuReady(false)
          return
        }
        if (!modelPanelShownRef.current) setMenuReady(false)
        const getTriggerNode = () => menu === 'models'
          ? triggerRef.current
          : dockAnchorRef.current ?? activeTrigger.current
            ?? document.querySelector(`[data-t3mp-composer-control="${menu}"]`)
        let readyTimer = null
        const commitReady = () => {
          if (draftControlsPending || modelMenuPending) return
          setMenuReady(true)
          if (menu === 'models') modelPanelShownRef.current = true
        }
        const scheduleReady = () => {
          if (draftControlsPending || modelMenuPending) return
          if (menu !== 'models' || modelPanelShownRef.current) {
            commitReady()
            return
          }
          if (readyTimer !== null) window.clearTimeout(readyTimer)
          readyTimer = window.setTimeout(() => {
            readyTimer = null
            commitReady()
          }, 120)
        }
        const place = () => {
          const triggerNode = getTriggerNode()
          const compactMenu = menu !== 'models'
          const rect = triggerNode?.getBoundingClientRect()
          if (rect === undefined) return
          const panel = panelRef.current
          const margin = compactMenu ? 8 : PANEL_MARGIN
          const width = compactMenu
            ? rect.width
            : panel?.offsetWidth ?? PANEL_WIDTH
          const above = rect.top - margin - margin
          const below = window.innerHeight - rect.bottom - margin - margin
          // Include the border when choosing a side. Anchor the near edge so a
          // change in content height never changes the gap to the trigger.
          const content = compactMenu && panel?.firstElementChild
          const height = content
            ? panel.offsetHeight + content.scrollHeight - content.clientHeight
            : Math.min(panel?.offsetHeight ?? 360, 360)
          const fitsAbove = above >= height || above >= below
          const maxHeight = Math.max(1, fitsAbove ? above : below)
          const left = compactMenu
            ? Math.max(0, Math.min(rect.left, window.innerWidth - width))
            : Math.max(PANEL_MARGIN, Math.min(rect.right - width, window.innerWidth - width - PANEL_MARGIN))
          const top = fitsAbove ? undefined : rect.bottom + margin
          const bottom = fitsAbove ? window.innerHeight - rect.top + margin : undefined
          const next = { left, top, bottom, maxHeight, width: compactMenu ? width : undefined }
          setMenuPos(previous => previous?.left === next.left && previous.top === next.top
            && previous.bottom === next.bottom && previous.maxHeight === next.maxHeight && previous.width === next.width
            ? previous : next)
          scheduleReady()
        }
        place()
        const frame = window.requestAnimationFrame(() => {
          place()
          window.requestAnimationFrame(place)
        })
        const settleTimer = window.setTimeout(place, 50)
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
          place()
          scheduleReady()
        }) : null
        if (panelRef.current) observer?.observe(panelRef.current)
        const triggerNode = getTriggerNode()
        if (triggerNode) observer?.observe(triggerNode)
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        return () => {
          window.cancelAnimationFrame(frame)
          window.clearTimeout(settleTimer)
          if (readyTimer !== null) window.clearTimeout(readyTimer)
          observer?.disconnect()
          window.removeEventListener('scroll', place, true)
          window.removeEventListener('resize', place)
        }
      }, [activeTrigger, draftControlsPending, loadingControls, menu, modelMenuPending, open])

      const highlighted = visibleRows[highlight]
      if (!available) return null

      const onPanelKeyDown = event => {
        if (menu !== 'models' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        const active = document.activeElement
        const rowIndex = rowRefs.current.indexOf(active)
        const search = active === searchRef.current
        if (event.key === 'Enter' && (search || rowIndex !== -1 || active?.hasAttribute('data-t3mp-control'))) {
          event.preventDefault()
          const focused = rowIndex !== -1 ? visibleRows[rowIndex] : search && searching ? highlighted : undefined
          const target = staged?.implicit === true ? focused : candidate ?? focused
          if (target?.unavailable || (search && searching && !target)) return
          close(true, false, target)
          return
        }
        if (!search && rowIndex === -1) return
        if (event.key === 'Tab') {
          if (event.altKey || event.ctrlKey || event.metaKey || controlsBusy || locked || teamPending) return
          const row = search ? candidate ?? (searching ? highlighted : currentRow ?? highlighted) : visibleRows[rowIndex]
          if (!row || row.unavailable) return
          const same = row.key === currentKey
          if (same && disabledReason('effort')) return
          const ladder = row.model.reasoning?.efforts?.filter(level => validEffort(level.id)) ?? []
          const availableEfforts = same ? efforts : row === candidate ? targetControls?.efforts : undefined
          const allowed = level => !Array.isArray(availableEfforts) || availableEfforts.includes(level.id)
          const initial = same ? editedValues.reasoningEffort ?? effectiveEffort : row.model.reasoning?.defaultEffort
          const from = ladder.findIndex(level => level.id === ((row === candidate ? staged.changes.reasoningEffort : undefined) ?? initial))
          if (from < 0 || ladder.filter(allowed).length < 2) return
          const next = (event.shiftKey ? ladder.slice(0, from).reverse() : ladder.slice(from + 1)).find(allowed)
          if (!next) return
          event.preventDefault()
          setKeyboard(true)
          setHighlight(visibleRows.indexOf(row))
          preselect(row, { reasoningEffort: next.id })
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const count = visibleRows.length
          let index = rowIndex !== -1 ? rowIndex : visibleRows.indexOf(candidate ?? (searching ? highlighted : currentRow))
          const delta = event.key === 'ArrowDown' ? 1 : -1
          if (index < 0 && delta < 0) index = 0
          for (let i = 0; i < count; i++) {
            index = (index + delta + count) % count
            if (visibleRows[index].unavailable) continue
            searchRef.current?.focus({ preventScroll: true })
            setKeyboard(true)
            setHighlight(index)
            preselect(visibleRows[index])
            break
          }
        }
      }

      const railSelect = (id) => {
        const selected = id === pane ? '' : id
        const order = [selected, ...preferred.filter(item => item && item !== selected)].slice(0, 16)
        setChoice(null)
        setFilter({ scope, order })
        rememberFilter(scope, order)
        setKeyboard(false)
        setQuery('')
        setHighlight(0)
        if (panelRef.current) panelRef.current.querySelector('.t3mp-list').scrollTop = 0
        searchRef.current?.focus({ preventScroll: true })
      }

      const onRailKeyDown = (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
        const index = buttons.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1)
        const next = buttons[index] ?? searchRef.current
        next?.focus({ preventScroll: true })
        if (buttons[index]) next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }

      const onSearchKeyDown = (event) => {
        if (event.nativeEvent.isComposing) return
        if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault()
          const ids = [...providers.filter(p => !routableKnown || routableSet.has(p.id)).map(p => p.id), '']
          railSelect(ids[(ids.indexOf(pane) + (event.key === 'ArrowLeft' ? -1 : 1) + ids.length) % ids.length])
          return
        }
        if (event.key === 'ArrowRight' && query.length === 0 && !searching) {
          event.preventDefault()
          railRef.current?.querySelector('button:not(:disabled)')?.focus()
          return
        }
      }

      const renderModelRow = (row, index) => {
        const isFavorite = row.favorite
        const favoritePending = favoriteState.pending.has(favoriteKey(favoriteAddress(row.provider, row.model.id)))
        const starDisabled = !favoriteState.writable || favoritePending || (draftMode && locked)
        const starLabel = t(favoritePending ? 'favorite.saving' : starDisabled ? 'favorite.readOnly'
          : isFavorite ? 'favorite.remove' : 'favorite.add')
        const isSelected = displaySelection !== null
          && displaySelection.provider === row.provider
          && displaySelection.model === row.model.id
        const label = jumpLabels.get(row.key)
        const disabled = locked || (busy && !isSelected)
          || (row.unavailable && provider !== row.provider && !isSelected)
        const capacity = compactTokens(isSelected && windowLabel ? shownWindow : row.model.contextWindow)
        const isRecent = recent.includes(row.key)
        const modelId = qualifiedModelId(row.provider, row.model.id)
        const copyLabel = t('model.copy', { id: modelId })
        const copyFeedback = copyStatus?.key === row.key ? copyStatus : null
        const title = `${modelId} · ${row.model.name}`
        return h('div', {
          key: row.key,
          className: ['t3mp-row', row === (candidate ?? (searching && keyboard ? highlighted : currentRow)) && 't3mp-row-selected',
            keyboard && highlight === index && 't3mp-row-active', disabled && 't3mp-row-disabled'].filter(Boolean).join(' '),
          onMouseMove: () => {
            if (candidate || rowRefs.current.includes(document.activeElement)) return
            setKeyboard(false)
            setHighlight(index)
          },
          onMouseDown: event => event.preventDefault(),
        },
          h('button', {
            ref: node => { rowRefs.current[index] = node },
            type: 'button', className: 't3mp-pick', 'data-t3mp-row': '', disabled, title,
            'aria-pressed': isSelected, 'aria-keyshortcuts': 'Alt+C',
            onFocus: () => { setHighlight(index); setKeyboard(true) },
            onPointerDown: event => startPress(event, row),
            onPointerMove: event => {
              const press = touch.current
              if (press && !press.copied && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress()
            },
            onPointerUp: () => { if (!touch.current?.copied) cancelPress() },
            onPointerCancel: cancelPress,
            onContextMenu: event => { if (touch.current) event.preventDefault() },
            onClick: event => {
              const skip = event.detail > 0 && touch.current?.copied && touch.current.key === row.key
              cancelPress()
              if (!skip) {
                setKeyboard(false)
                setHighlight(index)
                preselect(row)
                searchRef.current?.focus({ preventScroll: true })
              }
            },
          },
            h('span', { className: 't3mp-row-provider', role: 'img', 'aria-label': row.providerName, title: row.providerName },
              h(ProviderLogo, { providerId: row.provider, className: 't3mp-row-provider-glyph' })),
            h('span', { className: 't3mp-row-meta' },
              h('span', { className: 't3mp-row-id', title: modelId }, modelId),
              h('span', { className: 't3mp-row-name', title: row.model.name }, row.model.name),
            ),
            row.unavailable ? h('span', { className: 't3mp-badge' }, t('badge.unavailable')) : null,
            label !== undefined && h('kbd', { className: 't3mp-kbd', title: t('shortcut.aria', { label }) }, label),
          ),
          h('button', {
            type: 'button', className: `t3mp-copy${copyFeedback ? ` t3mp-copy-${copyFeedback.ok ? 'done' : 'failed'}` : ''}`,
            tabIndex: -1, title: copyFeedback?.text ?? copyLabel, 'aria-label': copyFeedback?.text ?? copyLabel,
            onClick: event => { event.stopPropagation(); void copy(row) },
          }, copyFeedback?.ok === true
            ? h('span', { className: 't3mp-copy-done', 'aria-hidden': true }, '✓')
            : copyFeedback?.ok === false
              ? h('span', { className: 't3mp-copy-failed', 'aria-hidden': true }, '!')
              : h(CopyIcon)),
          h('span', { className: 't3mp-capacity' }, capacity),
          h('span', { className: 't3mp-check-cell' }, isSelected ? h(CheckIcon, { className: 't3mp-check' }) : null),
          h('button', {
            type: 'button', disabled: starDisabled,
            className: `t3mp-star${isFavorite ? ' t3mp-star-on' : ''}${isRecent ? ' t3mp-recent' : ''}`,
            'aria-label': `${starLabel} · ${row.model.name}`, 'aria-pressed': isFavorite,
            title: isRecent ? `${t('model.recent')} · ${starLabel}` : starLabel,
            onClick: () => {
              if (!favoriteOrder) setFavoriteOrder(new Set(allRows.filter(item => item.favorite).map(item => item.key)))
              toggleFavorite(row.provider, row.model.id, !isFavorite)
            },
          },
            isRecent && icon(h('path', { d: 'M3 5v6h6M3 11a9 9 0 1 1 2 7M12 7v5l3 2' }), { className: 't3mp-clock' }),
            h(StarIcon, { filled: isFavorite, className: 't3mp-star-icon' })),
        )
      }

      const empty = state.status === 'ready' && visibleRows.length === 0

      const rail = searching ? null : h('div', {
        ref: railRef,
        className: 't3mp-rail',
        role: 'toolbar',
        'aria-label': t('rail.aria'),
        'aria-orientation': 'horizontal',
        onKeyDown: onRailKeyDown,
      },
        h('div', { className: 't3mp-rail-inner' },
          providers.map(provider => h('button', {
            key: provider.id,
            type: 'button',
            'data-t3mp-rail': provider.id,
            className: 't3mp-rail-button',
            'aria-pressed': pane === provider.id,
            'aria-label': provider.name,
            disabled: routableKnown && !routableSet.has(provider.id),
            title: routableKnown && !routableSet.has(provider.id)
              ? `${provider.name} — ${t('badge.unavailable')}`
              : provider.name,
            onMouseDown: (event) => { event.preventDefault() },
            onClick: () => { railSelect(provider.id) },
          }, h(ProviderLogo, { providerId: provider.id, className: 't3mp-rail-glyph' }))),
        ),
        h('button', {
          type: 'button', className: 't3mp-rail-button', 'data-t3mp-rail': '',
          'aria-pressed': !pane, 'aria-label': t('rail.all'), title: t('rail.all'),
          onMouseDown: event => event.preventDefault(), onClick: () => railSelect(''),
        }, h(AllIcon)),
      )

      const header = h('div', { className: 't3mp-search' },
        h('div', { className: 't3mp-search-inner' },
          h(SearchIcon, { className: 't3mp-search-icon' }),
          h('input', {
            ref: searchRef,
            className: 't3mp-search-input',
            type: 'text',
            value: query,
            placeholder: t('search.placeholder'),
            'aria-label': t('search.placeholder'),
            autoComplete: 'off',
            spellCheck: false,
            onChange: (event) => {
              setChoice(null)
              setKeyboard(!!event.target.value)
              searchManualRef.current = false
              setQuery(event.target.value)
            },
            onCompositionStart: () => setComposing(true),
            onCompositionEnd: () => setComposing(false),
            onKeyDown: onSearchKeyDown,
            onMouseDown: (event) => { event.stopPropagation() },
          }),
          rail ?? h('button', {
            type: 'button', className: 't3mp-rail-button', 'aria-label': t('search.clear'),
            onClick: () => { setChoice(null); setQuery(''); setKeyboard(false); searchRef.current?.focus() },
          }, icon(h('path', { d: 'm6 6 12 12M18 6 6 18' }))),
        ),
      )

      const statusNodes = []
      if (state.status === 'loading' && groups.length === 0) {
        statusNodes.push(h('div', { className: 't3mp-status', key: 'loading' }, t('status.loading')))
      }
      if (state.error !== null && lastActionRef.current === 'load') {
        statusNodes.push(h('div', { className: 't3mp-error', key: 'error' },
          h('span', {}, t('error.load', { message: state.error })),
          h('button', { type: 'button', className: 't3mp-retry', onClick: reload }, t('action.retry')),
        ))
      }
      if (favoriteState.error !== null) {
        statusNodes.push(h('div', { className: 't3mp-error', key: 'favorites-error', role: 'status' },
          h('span', {}, favoriteState.error === 'unavailable' ? t('error.favoritesUnavailable')
            : t('error.favoritesLoad', { message: controlErrorMessage(favoriteState.error, t) })),
          favoriteState.error === 'unavailable' ? null
            : h('button', { type: 'button', className: 't3mp-retry', onClick: reloadFavorites }, t('action.retry')),
        ))
      }
      for (const failure of state.failures) {
        statusNodes.push(h('div', { className: 't3mp-warning', key: `failure:${failure.id}` },
          h('span', {}, t('warning.groupLoad', { name: failure.name, message: failure.message })),
          h('button', { type: 'button', className: 't3mp-retry', onClick: reload }, t('action.retry')),
        ))
      }

      const changes = staged?.changes ?? {}
      const targetSpeed = targetControls?.speed
      const targetWindow = targetControls?.contextWindow
      const targetReasoning = candidate?.model.reasoning
      const sliderOptions = switching ? {
        effort: targetReasoning?.efforts?.filter(level => validEffort(level.id)
          && (!Array.isArray(targetControls?.efforts) || targetControls.efforts.includes(level.id)))
          .map(level => ({ value: level.id, label: level.name ?? level.id })) ?? [],
        speed: validControl(targetSpeed, value => SPEEDS.has(value))
          ? targetSpeed.options.map(value => ({ value, label: t(`speed.${value}`) })) : [],
        contextWindow: validControl(targetWindow, validTokens) ? targetWindow.options.map(value => ({
          value, label: compactTokens(value), ariaLabel: t('contextWindow.tokens', { count: value }),
        })) : [],
      } : options
      const controlValues = {
        effort: changes.reasoningEffort ?? (switching ? targetReasoning?.defaultEffort
          : menuBatch ? editedValues.reasoningEffort : editedValues.reasoningEffort ?? reasoning?.defaultEffort ?? null),
        speed: changes.speed ?? (switching ? targetSpeed?.value : editedValues.speed),
        contextWindow: changes.contextWindow ?? (switching ? targetWindow?.value : editedValues.contextWindow),
      }
      const modelsOpen = menu === 'models'
      const keepControls = (nativeRemoteEffort || child) && pendingTarget?.provider === provider && pendingTarget?.model === model
      const visibleControls = Object.entries(sliderOptions).filter(([field, choices]) => {
        if (choices.length <= (field === 'effort' ? 0 : 1)) return false
        return modelsOpen || field === menu
      })
      const reasons = new Set()
      const controlRows = visibleControls.map(([field, choices]) => {
        const value = controlValues[field]
        const isListed = choices.some(choice => choice.value === value)
        const reason = switching
          ? (controlsBusy || locked || teamPending || candidate.unavailable || revokedDisplay
            || (field !== 'effort' && (draftMode ? !onSelectModelControl : !canGuard)) ? 'status.controlsUnavailable' : undefined)
          : disabledReason(field) ?? (isListed && choices.length === 1 ? 'status.singleEffort' : undefined)
        if (reason) reasons.add(reason)
        return h(DiscreteControl, {
          key: `${sessionId}\u0000${field}`,
          field, t,
          label: t(`${field}.row`),
          options: isListed ? choices : [{ value, label: switching ? t('effort.providerDefault') : effortLabel, selectable: false }, ...choices],
          value,
          disabled: reason !== undefined,
          engage,
          edit: (value) => {
            const name = field === 'effort' ? 'reasoningEffort' : field
            if (switching || draftMode || (field === 'effort' && (child || nativeRemoteEffort || staged?.changes.reasoningEffort))) {
              preselect(candidate ?? currentRow, { [name]: value })
            } else {
              engage()
              edit(name, value)
            }
          },
        })
      })
      let controlsFeedback = null
      if (busy) {
        controlsFeedback = h('div', { className: 't3mp-status', role: 'status' }, t('status.switchingModel'))
      } else if (switching) {
        if (targetControls && description.error) controlsFeedback = h('div', { className: 't3mp-error', role: 'alert' }, t('status.controlsUnavailable'))
      } else if (entry?.loadError !== undefined) {
        controlsFeedback = h('div', { className: 't3mp-error', role: 'alert' },
          h('span', null, t('error.controlsLoad', { message: controlErrorMessage(entry.loadError, t) })),
          h('button', {
            type: 'button', className: 't3mp-retry', onClick: () => { controlOperations.retry(entry) },
          }, t('action.retry')),
        )
      } else if (loadingControls) {
        controlsFeedback = h('div', { className: 't3mp-status', role: 'status' }, t('status.controlsLoading'))
      } else if (reasons.size > 0) {
        controlsFeedback = h('div', { className: 't3mp-warning', role: 'status' }, [...reasons].map(reason => t(reason)).join(' '))
      }
      const restorable = Object.entries(entry?.failed ?? {}).filter(([field, value]) => options[field === 'reasoningEffort' ? 'effort' : field]
        .some(choice => choice.value === value))
      const saveFeedback = entry?.failure === undefined ? null : h('div', { className: 't3mp-unsaved' },
        restorable.length === 0 ? null : h('button', {
          type: 'button', className: 't3mp-retry',
          disabled: restorable.some(([field]) => disabledReason(field === 'reasoningEffort' ? 'effort' : field)),
          onClick: () => {
            for (const [field, value] of restorable) edit(field, value, true)
          },
        }, t('action.restoreControls')),
        h('button', {
          type: 'button', className: 't3mp-retry', onClick: discardFailed,
        }, t('action.discardControls')),
      )

      const compactControl = !modelsOpen && visibleControls.length === 1 && (() => {
        const [field, choices] = visibleControls[0]
        const value = controlValues[field]
        const disabled = disabledReason(field) !== undefined
        const index = Math.max(0, choices.findIndex(choice => choice.value === value))
        return h('div', { className: 't3mp-control-row t3mp-compact-row', 'aria-disabled': disabled || undefined },
          h('div', { className: 't3mp-scale' },
            h('input', {
              className: 't3mp-control-slider', 'data-t3mp-control': field, type: 'range',
              min: 0, max: Math.max(0, choices.length - 1), step: 1, value: index,
              'aria-label': t(`${field}.row`), 'aria-valuetext': choices[index]?.ariaLabel ?? choices[index]?.label,
              'aria-disabled': disabled || undefined, tabIndex: disabled ? -1 : undefined,
              onChange: event => edit(field, choices[event.currentTarget.valueAsNumber]?.value),
              onKeyDown: event => { if (RANGE_KEYS.has(event.key)) event.stopPropagation() },
            }),
            h('div', { className: 't3mp-compact-menu', role: 'listbox', 'aria-label': t(`${field}.row`) },
              choices.map(choice => h('button', {
                key: choice.value,
                type: 'button',
                className: 't3mp-compact-option',
                role: 'option',
                'aria-selected': choice.value === value,
                'aria-pressed': choice.value === value,
                disabled: disabled || choice.selectable === false,
                onClick: () => {
                  edit(field, choice.value)
                  close(true)
                },
              }, choice.label)))))
      })()

      const panelStyle = {
        ...(menuPos ?? { left: 0, top: 0 }),
        visibility: menuReady && (!draftControlsPending || modelPanelShownRef.current || modelPanelForceVisibleRef.current)
          && (!modelMenuPending || modelPanelShownRef.current) ? 'visible' : 'hidden',
      }
      const panel = open && h('div', {
        ref: panelRef,
        className: 't3mp-panel',
        tabIndex: -1,
        'data-menu': menu,
        'data-show-keys': showKeys || undefined,
        style: panelStyle,
        role: 'dialog',
        'aria-label': t(modelsOpen ? 'panel.aria' : `${menu}.row`),
        onFocusCapture: () => setFocusSync(value => value + 1),
        onBlurCapture: () => setFocusSync(value => value + 1),
        onKeyDown: onPanelKeyDown,
      },
        h('div', { className: 't3mp-main' },
          compactControl,
          modelsOpen && header,
          compactControl ? null : statusNodes,
          modelsOpen && h('div', { className: 't3mp-list scrollable' }, visibleRows.map(renderModelRow)),
          modelsOpen && empty ? h('div', { className: 't3mp-empty' }, t('empty.models')) : null,
          compactControl ? null : busy && !keepControls && !(modelsOpen && draftMode) ? null
            : modelsOpen ? h(ModelSettings, { pending: switching && !targetControls }, controlRows) : controlRows,
          !modelsOpen && !busy && !controlRows.length && !controlsFeedback
            ? h('div', { className: 't3mp-status', role: 'status' }, t('status.controlsUnavailable')) : null,
          compactControl ? null : controlsFeedback,
          compactControl || busy || switching ? null : saveFeedback,
          modelsOpen && copyStatus && h('span', { className: 't3mp-copy-status-sr', role: 'status', 'aria-live': 'polite' }, copyStatus.text),
          modelsOpen && hasTeam && h('section', { className: 't3mp-team t3mp-team-panel', 'aria-label': t('team.settings') },
            h('label', { className: 't3mp-team-row', title: t('team.description') }, t('team.label'),
              h('input', { className: 't3mp-team-switch', type: 'checkbox', role: 'switch',
                checked: teamMode.enabled, disabled: teamLocked, 'aria-describedby': teamDescriptionId,
                onChange: event => selectTeam(event.target.checked),
              })),
            h('span', { hidden: true, id: teamDescriptionId }, t('team.description')),
          ),
        ),
      )

      const controlTrigger = (field, ref, label, className, extra = {}) => {
        if (field !== 'effort' && (draftMode || typeof sessionId !== 'string' || sessionId.length === 0)) return null
        const choices = options[field]
        const canOpen = choices.length > (field === 'effort' ? 0 : 1)
        if (field !== 'effort' && (label === undefined || !canOpen)) return null
        if (label === undefined && (!canOpen || (busy && !keepControls))) return null
        const expanded = open && menu === field
        const title = [t(`${field}.row`), label].filter(Boolean).join(' · ')
        const button = h('button', {
          type: 'button', className: `t3mp-control-trigger ${className}`, ref,
          'data-t3mp-composer-control': field,
          'aria-label': title, title, 'aria-expanded': expanded, 'aria-haspopup': 'dialog',
          disabled: locked || !canOpen, ...extra, onClick: event => {
            if (field === 'speed') speedRef.current = event.currentTarget
            if (field === 'contextWindow') windowRef.current = event.currentTarget
            dockAnchorRef.current = event.currentTarget
            openMenu(field)
          },
        }, h('span', { className: 't3mp-control-value' }, label ?? t(`${field}.row`)),
        // Reserve the widest option so the trigger box and popup can share a
        // width without clipping any localized choice.
        choices.map(choice => h('span', {
          key: choice.value, className: 't3mp-option-measure', 'aria-hidden': true, 'data-label': choice.label,
        })),
        h(ChevronDownIcon, { className: expanded ? 't3mp-chevron t3mp-chevron-open' : 't3mp-chevron' }))
        return dock?.[field] ? ReactDOM.createPortal(button, dock[field]) : null
      }

      return h(React.Fragment, null, h('div', {
        ref: rootRef,
        className: 't3mp-root',
        onMouseDown: (event) => {
          if (event.target instanceof Element && event.target.closest('button') !== null) event.preventDefault()
        },
      },
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 't3mp-trigger',
          'aria-label': [triggerAria, ...controlLabels, triggerProviderName].filter(Boolean).join(' · '),
          'aria-haspopup': 'dialog',
          'aria-expanded': open && modelsOpen,
          title: [displayTriggerLabel, ...controlLabels, triggerProviderName, locked ? t('status.controlsUnavailable') : toggleLabel()].filter(Boolean).join(' · '),
          disabled: locked && !open,
          onClick: () => openMenu('models'),
        },
          shownSpeed === 'fast' || shownSpeed === 'ultrafast' ? speedIconNode(shownSpeed, 'trigger') : null,
          h('span', { className: 't3mp-trigger-label' }, triggerVisualEffort === undefined
            ? displayTriggerLabel
            : h(React.Fragment, null,
              h('span', { className: 't3mp-trigger-model' }, modelLabel),
              h('span', { className: 't3mp-trigger-effort-separator', 'aria-hidden': true }, ':'),
              h('span', { className: 't3mp-trigger-effort-label' }, triggerVisualEffort))),
          displayTriggerSelection !== null
            ? h(ProviderLogo, { providerId: displayTriggerSelection.provider, className: 't3mp-trigger-glyph' })
            : h(ChevronDownIcon, { className: 't3mp-trigger-fallback' }),
          triggerUnavailable
            ? h('span', { className: 't3mp-badge' }, t('badge.unavailable'))
            : null,
          controlsError && h('span', { 'data-t3mp-controls-error': '', title: controlsError, 'aria-hidden': true }, '!'),
        ),
        controlTrigger('speed', speedRef, speedLabel, 't3mp-speed-trigger', { 'data-t3mp-speed': speedLabel && shownSpeed }),
        controlTrigger('contextWindow', windowRef, windowLabel && compactTokens(shownWindow),
          windowLabel ? 't3mp-window-trigger t3mp-trigger-window' : 't3mp-window-trigger'),
        open ? ReactDOM.createPortal(panel, document.body) : null,
        toast === null ? null : h('div', { key: toast.seq, className: 't3mp-toast', role: 'status' }, toast.text),
      ), confirmDisable ? h(Modal, {
        open: true,
        tone: 'warning',
        title: t('team.disableTitle'),
        closeLabel: t('team.disableClose'),
        onClose: cancelTeamDisable,
        className: 't3mp-disable-dialog',
        contentClassName: 't3mp-disable-content',
        footer: h(React.Fragment, null,
          h(Button, { variant: 'outline', disabled: teamPending, 'data-modal-autofocus': true, onClick: cancelTeamDisable }, t('team.disableCancel')),
          h(Button, { variant: 'primary', disabled: teamLocked, onClick: () => { void confirmTeamDisable() } }, t('team.disableConfirm')),
        ),
      },
        h('div', { className: 't3mp-disable-copy' },
          h('p', null, t('team.disableDescription')),
          h('p', null, t('team.disableWarning')),
        ),
        disableRequest.error === null ? null : h('p', { role: 'alert', className: 't3mp-disable-error' }, disableRequest.error),
      ) : null)
    }

    // ----------------------------------------------------------------- styles

    const CSS = `
.t3mp-root { position: relative; display: flex; align-items: center; min-width: 0; gap: 2px; }
.t3mp-dock { display: inline-flex; align-items: center; flex: none; }
.t3mp-dock:empty { display: none; }
.t3mp-dock-window { order: 1; }
.t3mp-dock:not(:empty)::before { content: '·'; color: var(--dsw-alias-label-tertiary); margin-left: -8px; margin-right: 3px; }
.t3mp-control-trigger {
  position: relative; display: inline-grid; place-items: center; flex: none; border: 0;
  padding: 1px 0; border-radius: 7px; background: transparent; white-space: nowrap;
  font-family: inherit; font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: 20px; font-weight: 400; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-caption)); cursor: pointer;
}
.t3mp-control-trigger:disabled { cursor: default; }
.t3mp-control-trigger:disabled .t3mp-chevron { visibility: hidden; }
.t3mp-control-value { grid-area: 1 / 1; margin-inline: 11px; }
.t3mp-speed-icon { display: block; flex: 0 0 auto; }
.t3mp-speed-icon-slot { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 22px; width: 22px; height: 18px; line-height: 1; }
.t3mp-speed-icon-trigger { margin-left: 0; }
.t3mp-speed-icon-slot-menu { margin-right: 4px; }
.t3mp-option-measure {
  grid-area: 1 / 1; visibility: hidden; height: 0; padding-inline: 5px;
  font: inherit; font-weight: 400; font-variant-numeric: tabular-nums;
}
.t3mp-option-measure::before { content: attr(data-label); }
.t3mp-control-trigger .t3mp-chevron { position: absolute; inset-inline-end: 0; width: 11px; height: 11px; }
.t3mp-effort-trigger {
  display: inline-flex; align-items: center; justify-content: center; gap: 3px;
  width: 42px; min-width: 42px; height: 28px; padding-inline: 4px;
  color: var(--dsw-alias-label-secondary);
}
.t3mp-trigger-effort {
  display: inline-flex; align-items: center; justify-content: center;
  flex: 0 0 18px; width: 18px; min-width: 18px; max-width: none; overflow: visible;
}
.t3mp-effort-icon { width: 18px; height: 18px; flex: 0 0 auto; visibility: visible; }
.t3mp-root .t3mp-control-trigger { flex: none; }
.t3mp-trigger[aria-expanded=true], .t3mp-control-trigger:is(:enabled:hover, [aria-expanded=true]) {
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover);
}
.t3mp-control-trigger:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.t3mp-dock .t3mp-control-trigger, .t3mp-compact-row .t3mp-compact-option {
  font-family: var(--dsw-font-family, inherit); font-size: 11.5px; font-weight: 400; font-variant-numeric: tabular-nums;
}
@container (max-width: 480px) {
  .t3mp-control-trigger:not(.t3mp-effort-trigger) { font-size: 11.5px; }
  .t3mp-root:has(.t3mp-speed-trigger, .t3mp-window-trigger) .t3mp-control-trigger .t3mp-chevron { display: none; }
}

.t3mp-trigger {
  display: flex; align-items: center; gap: 4px; min-width: 0;
  width: fit-content; max-width: 45cqw; height: 32px; padding: 0 10px;
  border: none; border-radius: 18px / 24px; corner-shape: round; outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px; line-height: 20px; font-weight: 400; cursor: pointer;
}
.t3mp-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.t3mp-trigger:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-border-l3); }
.t3mp-trigger:disabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
.t3mp-trigger-label {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  display: var(--dsh-composer-model-text-display, inline-flex); align-items: baseline; gap: 5px;
}
.t3mp-trigger > :is(.t3mp-trigger-label, .t3mp-trigger-glyph, .t3mp-speed-icon) { transform: translateY(1px); }
.t3mp-trigger-model { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t3mp-trigger-effort-separator { display: none; }
.t3mp-trigger-effort-label { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.t3mp-trigger-effort { max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t3mp-trigger [data-t3mp-controls-error] {
  flex: none; width: 14px; line-height: 14px; text-align: center; font-size: 11px; font-weight: 700;
  color: var(--dsw-alias-state-warn-primary); border: 1px solid currentColor; border-radius: 50%;
}
.t3mp-trigger > .t3mp-badge { min-width: 0; flex-shrink: 1; overflow: hidden; text-overflow: ellipsis; }
.t3mp-unsaved { display: flex; flex-wrap: wrap; gap: 8px; padding: 6px 8px; font-size: 12px; }
.t3mp-trigger-glyph, .t3mp-trigger-fallback { flex: 0 0 auto; }
.t3mp-chevron { flex: 0 0 auto; width: 11px; height: 11px; color: var(--dsw-alias-label-caption); transition: transform 120ms ease; }
.t3mp-chevron-open { transform: rotate(180deg); }

.t3mp-badge {
  flex: 0 0 auto; padding: 0 5px; border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px; color: var(--dsw-alias-label-caption);
  font-size: 10px; line-height: 15px; font-weight: 500; white-space: nowrap;
}

.t3mp-panel {
  position: fixed; z-index: 1100; display: flex; flex-direction: row;
  width: ${PANEL_WIDTH}px; max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px); box-sizing: border-box;
  overflow: hidden; padding: 0; border: 0; border-radius: 16px;
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-primary);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  font-family: var(--dsw-font-family);
}

.t3mp-panel:focus { outline: none; }
.t3mp-panel button { font-family: inherit; }
.t3mp-panel[data-menu="speed"], .t3mp-panel[data-menu="contextWindow"] {
  width: max-content; max-width: 100vw; padding: 4px 0;
  outline: 1px solid var(--dsw-alias-border-l1); outline-offset: -1px; border-radius: var(--dsw-radius-sm);
}
.t3mp-panel[data-menu="speed"] .t3mp-main,
.t3mp-panel[data-menu="contextWindow"] .t3mp-main { overflow-y: auto; overflow-x: hidden; scrollbar-width: none; width: 100%; }
.t3mp-compact-menu { display: grid; gap: 2px; width: 100%; min-width: 0; }
.t3mp-compact-option {
  display: flex; align-items: center; justify-content: center; width: 100%; height: 30px;
  box-sizing: border-box; padding: 0; border: 0; border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary); background: transparent;
  white-space: nowrap; cursor: pointer;
}
.t3mp-compact-option[aria-selected="true"], .t3mp-compact-option:enabled:hover { color: var(--dsw-alias-label-primary); }
.t3mp-compact-option:enabled:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));
}
.t3mp-compact-option:disabled { cursor: default; opacity: 0.55; }
.t3mp-control-row.t3mp-compact-row { margin: 0; }
.t3mp-compact-row .t3mp-scale { position: relative; width: 100%; touch-action: pan-y; }
.t3mp-compact-row .t3mp-control-slider { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.t3mp-rail { display: flex; flex: none; align-items: center; gap: 2px; min-width: 0; max-width: 52%; padding-left: 6px; border-left: 1px solid var(--dsw-alias-border-l1); }
.t3mp-rail-inner { display: flex; min-width: 0; gap: 2px; overflow-x: auto; scrollbar-width: none; }
.t3mp-rail-inner::-webkit-scrollbar { display: none; }
.t3mp-rail-button {
  position: relative; display: flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; flex: 0 0 auto; border: none; border-radius: 8px;
  background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 0;
  transition: background-color 120ms ease;
}
.t3mp-rail-button:disabled { cursor: default; opacity: .5; }
.t3mp-rail-button:is(:enabled:hover, [aria-pressed=true]) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.t3mp-panel button:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.t3mp-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1 1 auto; overflow-y: auto; }
.t3mp-search { padding: 0 11px; flex: 0 0 auto; }
.t3mp-search-inner {
  box-sizing: border-box; display: flex; align-items: center; gap: 7px; height: 45px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); padding-left: 2px;
}
.t3mp-search-icon { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); stroke-width: 1.7; }
.t3mp-search-input {
  flex: 1 1 auto; min-width: 0; border: none; outline: none; background: transparent;
  color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 26px; font-family: inherit; padding: 0;
}
.t3mp-search-input::placeholder { color: var(--dsw-alias-label-tertiary); }

.t3mp-list { box-sizing: border-box; flex: 0 1 auto; min-height: 56px; max-height: 278px; overflow-y: auto; overscroll-behavior: contain; padding: 3px 6px; scrollbar-width: thin; }
.t3mp-list:empty { display: none; }
.t3mp-status, .t3mp-empty { flex: 0 0 auto; padding: 12px 12px; color: var(--dsw-alias-label-caption); font-size: 12px; }
.t3mp-error, .t3mp-warning {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin: 6px 8px; padding: 6px 8px; border-radius: 8px; font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
  color: var(--dsw-alias-label-secondary);
}
.t3mp-warning { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); }
.t3mp-retry {
  border: none; background: transparent; color: var(--dsw-alias-link);
  font: inherit; cursor: pointer; padding: 0 4px; flex: 0 0 auto;
}

.t3mp-row {
  --end: 22px; position: relative; display: grid; grid-template-columns: minmax(0, 1fr) 22px 36px 14px 22px; column-gap: 7px; align-items: center;
  border-radius: 8px; color: var(--dsw-alias-label-primary);
}
.t3mp-row-selected, .t3mp-row-active { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.13)); }
.t3mp-row:not(.t3mp-row-selected):not(.t3mp-row-active):hover {
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 55%, transparent);
}
.t3mp-pick {
  grid-column: 1; display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; min-height: 34px;
  color: inherit; padding: 3px 4px 3px 8px; border: 0; border-radius: inherit;
  background: transparent; text-align: left; cursor: pointer;
}
.t3mp-pick:disabled { opacity: .55; cursor: not-allowed; }
.t3mp-row-meta { display: flex; flex: 1 1 auto; align-items: center; min-width: 0; }
.t3mp-row-id, .t3mp-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 17px; letter-spacing: -.12px; }
.t3mp-row-id { flex: 1 1 auto; font-family: inherit; font-weight: 500; }
.t3mp-row-name, .t3mp-row-copy-separator, .t3mp-row-capabilities { display: none; }
.t3mp-row-provider { display: inline-flex; flex: none; color: var(--dsw-alias-label-secondary); }
.t3mp-row-provider-glyph { width: 15px; height: 15px; }
.t3mp-check-cell { grid-column: 4; width: 14px; display: inline-flex; }
.t3mp-check { width: 14px; height: 14px; }
.t3mp-capacity { grid-column: 3; width: 36px; text-align: right; white-space: nowrap; font: inherit; font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.t3mp-kbd { width: 36px; flex: none; text-align: right; white-space: nowrap; font: inherit; font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.t3mp-kbd { display: none; }
.t3mp-star, .t3mp-copy {
  position: static; display: inline-flex; align-items: center; justify-content: center;
  padding: 0; width: 22px; height: 26px; border: 0; background: transparent; border-radius: 6px;
  color: var(--dsw-alias-label-tertiary); cursor: pointer;
}
.t3mp-star { grid-column: 5; opacity: 0; }
.t3mp-star:disabled { cursor: default; }
.t3mp-star-icon, .t3mp-clock { width: 12px; height: 12px; stroke-width: 1.7; }
.t3mp-star-on, .t3mp-recent { opacity: .8; }
.t3mp-star:not(.t3mp-star-on):not(:is(:focus-visible, :hover)) .t3mp-star-icon { fill: none; }
.t3mp-star-on .t3mp-star-icon { fill: currentColor; }
.t3mp-recent:not(:is(:focus-visible, :hover)) .t3mp-star-icon, .t3mp-recent:is(:focus-visible, :hover) .t3mp-clock { display: none; }
.t3mp-row:hover .t3mp-star, .t3mp-star:focus-visible { opacity: 1; }
.t3mp-star:enabled:hover, .t3mp-copy:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
/* Only a pointer hovering this row reveals copy. Selection and keyboard
   navigation keep the same column widths without leaving an invisible hit target. */
.t3mp-copy { grid-column: 2; visibility: hidden; pointer-events: none; }
.t3mp-copy svg { width: 14px; height: 14px; }
.t3mp-copy-done, .t3mp-copy-failed { font-size: 14px; font-weight: 700; line-height: 1; }
.t3mp-copy-done { color: var(--dsw-alias-state-success-primary); }
.t3mp-copy-failed { color: var(--dsw-alias-state-error-primary); }
.t3mp-copy-status-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.t3mp-effort-glyph { display: inline-flex; align-items: flex-end; justify-content: center; gap: 1px; width: 18px; height: 18px; }
.t3mp-effort-bar { display: block; width: 2px; height: 5px; border-radius: 2px; background: currentColor; opacity: .42; }
.t3mp-effort-bar:nth-child(2) { height: 7px; }
.t3mp-effort-bar:nth-child(3) { height: 9px; }
.t3mp-effort-bar:nth-child(4) { height: 11px; }
.t3mp-effort-bar:nth-child(5) { height: 13px; }
.t3mp-effort-bar:nth-child(6) { height: 15px; }
.t3mp-effort-bar-active { opacity: 1; }
.t3mp-touch-hint { display: none; }
@media (any-hover: hover) {
  .t3mp-row:hover .t3mp-copy { visibility: visible; pointer-events: auto; }
}
.t3mp-panel[data-show-keys] .t3mp-pick { padding-right: 6px; }
.t3mp-panel[data-show-keys] .t3mp-row { --end: 60px; }
.t3mp-panel[data-show-keys] .t3mp-kbd { display: block; color: inherit; font-size: 11.5px; }
.t3mp-panel[data-show-keys] :is(.t3mp-copy, .t3mp-capacity) { display: none; }
@media (pointer: coarse) {
  .t3mp-list { max-height: 326px; }
  .t3mp-pick { min-height: 40px; -webkit-touch-callout: none; user-select: none; }
  .t3mp-touch-hint { display: inline; }
  .t3mp-rail-button { width: 30px; height: 32px; }
  .t3mp-star { opacity: 1; height: 32px; }
  .t3mp-star .t3mp-clock { display: none; }
  .t3mp-star.t3mp-recent .t3mp-star-icon { display: block; }
  .t3mp-star.t3mp-star-on .t3mp-star-icon { fill: currentColor; }
}
@media (any-hover: none) {
  .t3mp-pick { padding-right: 9px; }
  .t3mp-row { --end: 64px; }
}

.t3mp-settings { flex: none; overflow: clip; position: relative; }
.t3mp-settings[aria-busy]::after {
  content: ''; position: absolute; inset: auto 12px 6px 95px; height: 2px; border-radius: 2px;
  background: var(--dsw-alias-border-l2); pointer-events: none;
}
.t3mp-control-row {
  flex: 0 0 auto; margin: 0 12px; font-size: 12px; user-select: none;
  color: var(--dsw-alias-label-primary);
  --t3mp-selected: color-mix(in srgb, var(--dsw-alias-label-primary) 89%, #a5c5ed);
  --t3mp-soft: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-alias-bg-layer-2));
}
.t3mp-control-heading {
  display: flex; align-items: center; flex-wrap: wrap; column-gap: 8px;
  line-height: 16px; font-weight: 550; overflow-wrap: anywhere;
}
.t3mp-control-current { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 400; }
.t3mp-scale { position: relative; cursor: pointer; touch-action: none; }
.t3mp-control-slider { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; pointer-events: none; }
.t3mp-control-slider:focus-visible ~ .t3mp-levels { outline: none; }
.t3mp-levels { display: flex; align-items: stretch; }
.t3mp-level {
  position: relative; display: flex; justify-content: center; align-items: center; min-width: 0;
  padding: 0; margin: 0; border: none; background: none; cursor: inherit; text-align: center;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; line-height: 15px; overflow-wrap: anywhere;
}
.t3mp-level[aria-pressed="false"]:is([data-target], :enabled:hover) { color: var(--dsw-alias-link); }

/* Equal spacing when the labels fit. Give longer labels a wider cell on narrow screens. */
.t3mp-effort { display: grid; grid-template-columns: 83px minmax(0, 1fr); align-items: center; padding: 7px 0 9px; overflow-x: clip; }
.t3mp-effort .t3mp-control-heading { min-height: 22px; }
.t3mp-effort .t3mp-scale { container-type: inline-size; }
.t3mp-effort .t3mp-levels {
  position: relative; display: block; height: 15px; overflow: clip;
  padding-top: 26px; border-radius: 4px;
}
.t3mp-effort .t3mp-level {
  position: absolute; left: var(--t3mp-level-left); width: var(--t3mp-level-width);
  min-height: 15px; overflow: visible; letter-spacing: -.012em; font-size: 10.8px; white-space: nowrap; overflow-wrap: normal;
}
.t3mp-effort .t3mp-level:only-child { margin: auto; }
.t3mp-effort .t3mp-level-text { flex: none; max-width: none; min-width: max-content; width: max-content; white-space: nowrap; }
.t3mp-effort .t3mp-level:where(:first-child, :last-child) .t3mp-level-text { max-width: none; }
.t3mp-effort .t3mp-level[aria-pressed="true"] { color: var(--dsw-alias-label-primary); font-weight: 600; }
@container (max-width: 280px) {
  .t3mp-effort .t3mp-level { font-size: 10px; }
  .t3mp-effort .t3mp-level-text {
    flex: 0 0 auto; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
  }
  .t3mp-effort .t3mp-level:where(:first-child, :last-child) .t3mp-level-text {
    min-width: 0; max-width: 100%;
  }
}
/* Keep the tick positions stable as the active label changes weight. */
.t3mp-effort .t3mp-level-text::after {
  content: attr(data-label); display: block; height: 0; overflow: hidden; visibility: hidden; font-weight: 600;
}
.t3mp-effort .t3mp-level:first-child .t3mp-level-text { transform: translateX(50%); }
.t3mp-effort .t3mp-level:last-child .t3mp-level-text { transform: translateX(-50%); }
.t3mp-track {
  position: absolute; inset: 0 0 auto; height: 26px; z-index: 1;
}
.t3mp-track::before, .t3mp-track::after {
  content: ''; position: absolute; left: var(--t3mp-rail-start); top: calc(50% - 1px); height: 2px; border-radius: 999px;
}
.t3mp-track::before {
  width: var(--t3mp-rail-span); background: color-mix(in srgb, var(--dsw-alias-label-primary) 16%, var(--dsw-alias-bg-layer-2));
}
.t3mp-track::after { width: var(--t3mp-progress); background: var(--t3mp-selected); }
.t3mp-track:active { cursor: grabbing; }
.t3mp-thumb {
  position: absolute; top: 50%; left: calc(var(--t3mp-progress) + var(--t3mp-inset));
  width: 12px; height: 12px; border-radius: 50%; corner-shape: round;
  transform: translate(-50%, -50%); background: var(--t3mp-selected); pointer-events: none;
}
.t3mp-tick {
  position: absolute; left: var(--t3mp-tick-left, 50%); top: -13px; transform: translate(-50%, -50%); z-index: 2;
  box-sizing: border-box; width: 6px; height: 6px; border-radius: 50% !important;
  clip-path: circle(50%); background: var(--dsw-alias-label-caption); pointer-events: none;
}
.t3mp-level[data-past] .t3mp-tick { background: var(--t3mp-selected); }
.t3mp-level[aria-pressed="true"] .t3mp-tick {
  width: 12px; height: 12px; opacity: 0;
}
.t3mp-effort .t3mp-level:first-child[aria-pressed="true"] .t3mp-tick { transform: translate(calc(-50% + 3px), -50%); }
.t3mp-effort .t3mp-level:last-child[aria-pressed="true"] .t3mp-tick { transform: translate(calc(-50% - 3px), -50%); }
.t3mp-effort .t3mp-level:is([data-target], :enabled:hover) .t3mp-tick {
  background: var(--dsw-alias-link);
}

.t3mp-segmented { display: grid; grid-template-columns: 83px minmax(0, 1fr); align-items: center; padding-top: 11px; }
.t3mp-segmented + .t3mp-segmented { border-top: none; }
.t3mp-segmented:not(:has(+ .t3mp-segmented)) { padding-bottom: 14px; }
/* Enlarge the touch area without increasing the visible height of the buttons. */
.t3mp-segmented .t3mp-scale::before { content: ''; position: absolute; inset: -4px 0; }
.t3mp-segmented .t3mp-levels { position: relative; background: var(--t3mp-soft); border-radius: 999px; }
.t3mp-segmented .t3mp-levels::before {
  content: ''; position: absolute; inset-block: 0; left: var(--t3mp-offset); width: var(--t3mp-segment);
  border-radius: inherit; background: var(--t3mp-selected); pointer-events: none;
}
.t3mp-segmented .t3mp-level { flex: 1 1 0; min-height: 22px; border-radius: 999px; font-size: 11.4px; font-variant-numeric: tabular-nums; }
.t3mp-segmented .t3mp-level-text { display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
.t3mp-segmented .t3mp-level[aria-pressed="true"] {
  color: var(--dsw-alias-bg-layer-2); font-weight: 550;
}
@keyframes t3mp-level-in { from { opacity: 0; translate: 0 2px; } }
@keyframes t3mp-wait { from { opacity: 0; } to { opacity: .7; } }
@media (prefers-reduced-motion: no-preference) {
  .t3mp-settings { --move: 160ms cubic-bezier(.2,.75,.25,1); }
  .t3mp-settings[aria-busy]::after { animation: t3mp-wait 180ms 110ms backwards; }
  .t3mp-settings .t3mp-scale:not([data-dragging]) .t3mp-thumb { transition: left var(--move); }
  .t3mp-settings .t3mp-scale:not([data-dragging]) .t3mp-track::after { transition: width var(--move); }
  .t3mp-settings .t3mp-segmented .t3mp-scale:not([data-dragging]) .t3mp-levels::before,
  .t3mp-settings .t3mp-effort .t3mp-level { transition: left var(--move), width var(--move); }
  .t3mp-settings .t3mp-level-text { animation: t3mp-level-in 135ms ease-out; }
  .t3mp-settings .t3mp-level-text { transition: color 100ms ease; }
  .t3mp-row { transition: background-color 100ms ease; }
}
.t3mp-control-row[aria-disabled="true"] { opacity: 0.55; }
.t3mp-star[aria-disabled="true"], .t3mp-control-row[aria-disabled="true"] * { cursor: default; }
.t3mp-team { flex: none; min-width: 0; }
.t3mp-copy-status { flex: none; margin: 4px 12px 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.t3mp-team-panel {
  flex: none; margin: 4px 12px 8px; padding-top: 4px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.t3mp-team-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  flex: 0 0 auto; padding: 6px 0; color: var(--dsw-alias-label-secondary); font-size: 12px; cursor: pointer;
}
.t3mp-team-row:has(:disabled) { opacity: 0.5; cursor: default; }
.t3mp-team-switch { appearance: none; width: 28px; height: 16px; margin: 0; padding: 2px; border: none; border-radius: 12px; box-sizing: border-box; background: var(--dsw-alias-label-caption); cursor: inherit; }
.t3mp-team-switch::before { content: ''; display: block; width: 12px; height: 12px; border-radius: 50%; background: var(--dsw-alias-label-on-color); }
.t3mp-team-switch:checked { background: var(--dsw-alias-link); }
.t3mp-team-switch:checked::before { transform: translateX(12px); }

.t3mp-disable-dialog { width: min(440px, 100%); max-height: 100%; }
.t3mp-disable-content { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.t3mp-disable-copy { min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 14px; line-height: 22px; }
.t3mp-disable-copy p { margin: 0; }
.t3mp-disable-copy p + p { margin-top: 12px; }
.t3mp-disable-error { color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }

.t3mp-trigger-glyph, .t3mp-rail-glyph { width: 16px; height: 16px; flex: 0 0 auto; }

.t3mp-toast {
  position: absolute; bottom: calc(100% + 8px); right: 0; z-index: 1200;
  max-width: 320px; padding: 8px 10px; border-radius: 10px;
  background: var(--dsw-alias-bg-overlay); box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4;
}
`

    // rc.5 shares the concrete Session between the composer and its slots.
    // Use one adapter per Session even when the client bundle is reloaded.
    function createSubmissionGuard(bindingFor) {
      const key = Symbol.for('dsh-t3-model-picker/submission-guard-v1')
      const owners = new Set()
      let disposed = false

      function waitFor(promise, signals) {
        if (signals.some(signal => signal.aborted)) return Promise.resolve(false)
        return new Promise(resolve => {
          const finish = value => {
            for (const signal of signals) signal.removeEventListener('abort', abort)
            resolve(value)
          }
          const abort = () => finish(false)
          for (const signal of signals) signal.addEventListener('abort', abort, { once: true })
          Promise.resolve(promise).then(value => finish(value !== false), () => finish(false))
        })
      }

      function readBarrier(owner) {
        try {
          owner.seal()
          return owner.wait()
        } catch (error) {
          return Promise.reject(error)
        }
      }

      function install(binding) {
        const { session } = binding
        const installed = session[key]
        if (installed !== undefined) return installed
        if (!Object.isExtensible(session) || typeof session.beginSubmission !== 'function' || typeof session.prompt !== 'function') return undefined
        const originals = ['beginSubmission', 'prompt'].map(name => Object.getOwnPropertyDescriptor(session, name))
        if (originals.some(descriptor => descriptor && !descriptor.configurable)) return undefined
        const begin = session.beginSubmission
        const prompt = session.prompt
        const attempts = new Map()
        const entry = { owner: undefined, carry: undefined, restore }
        let waiting = 0
        const methods = [['beginSubmission', beginSubmission], ['prompt', guardedPrompt]]

        function restore() {
          if (entry.owner || entry.carry || attempts.size || waiting) return
          for (const [index, [name, method]] of methods.entries()) {
            if (Object.getOwnPropertyDescriptor(session, name)?.value !== method) continue
            if (originals[index]) Object.defineProperty(session, name, originals[index])
            else delete session[name]
          }
          if (session[key] === entry) delete session[key]
        }

        function beginSubmission(...args) {
          const handle = begin.apply(this, args)
          const owner = entry.owner ?? entry.carry?.owner
          if (this !== session || !owner) return handle
          const signal = owner.connection.signal
          const pending = readBarrier(owner)
          const barrier = pending === undefined ? undefined : waitFor(pending, [signal])
          const forget = () => {
            if (!attempts.delete(handle.requestId)) return false
            restore()
            return true
          }
          const abandon = () => { if (forget()) handle.abandon() }
          attempts.set(handle.requestId, { owner, signal, barrier, carried: entry.carry?.result, abandon, forget })
          return { ...handle, abandon }
        }

        async function guardedPrompt(...args) {
          const attempt = attempts.get(args[3])
          const owner = attempt?.owner ?? entry.owner
          if (this !== session) return prompt.apply(this, args)
          if (!owner) {
            const carried = entry.carry
            if (carried && !await carried.result) return { ok: false, error: { code: 'session/controls-unconfirmed', message: 'Session settings were not confirmed' } }
            if (entry.owner) return guardedPrompt.apply(this, args)
            return prompt.apply(this, args)
          }
          const signals = [attempt?.signal ?? owner.connection.signal, ...args[2] ? [args[2]] : []]
          const current = () => !signals.some(signal => signal.aborted) && owner.current()
          const carried = entry.carry?.result ?? attempt?.carried
          const stopped = () => {
            attempt?.abandon()
            return { ok: false, error: { code: 'session/controls-unconfirmed', message: 'Session settings were not confirmed' } }
          }
          waiting++
          try {
            if (!current()) return stopped()
            if (carried && !await waitFor(carried, signals)) return stopped()
            const pending = readBarrier(owner)
            const latest = pending === undefined ? undefined : waitFor(pending, signals)
            if (attempt?.barrier !== undefined && !await waitFor(attempt.barrier, signals)) return stopped()
            if (latest !== undefined && !await latest) return stopped()
            // A later settings edit can arrive during attachment serialization
            // or while waiting. Recheck until the current operation settles.
            let previous = pending
            let next = owner.wait()
            while (next !== undefined && next !== previous) {
              if (!await waitFor(next, signals)) return stopped()
              previous = next
              next = owner.wait()
            }
            if (!current()) return stopped()
            attempt?.forget()
          } catch {
            return stopped()
          } finally {
            waiting--
            restore()
          }
          return prompt.apply(this, args)
        }

        for (const [name, method] of methods) Object.defineProperty(session, name, { value: method, configurable: true, writable: true })
        Object.defineProperty(session, key, { value: entry, configurable: true })
        return entry
      }

      function register(binding, seal, wait) {
        if (!binding || disposed) return undefined
        const entry = install(binding)
        if (!entry) return undefined
        const owner = {
          seal, wait,
          current: () => bindingFor(binding.sessionId) === binding,
          connection: new AbortController(),
          detach() {
            owners.delete(owner)
            owner.connection.abort()
            if (entry.owner === owner) {
              entry.owner = undefined
              const pending = wait()
              if (pending !== undefined) {
                const carry = { owner, result: Promise.resolve(pending).then(() => true, () => false) }
                entry.carry = carry
                void carry.result.then(() => {
                  if (entry.carry === carry) entry.carry = undefined
                  entry.restore()
                })
              }
            }
            entry.restore()
          },
        }
        entry.owner = owner
        owners.add(owner)
        return owner.detach
      }

      return {
        register,
        reset() {
          for (const owner of owners) {
            owner.connection.abort()
            owner.connection = new AbortController()
          }
        },
        dispose() {
          disposed = true
          for (const owner of owners) {
            owner.connection.abort()
            owner.detach()
          }
        },
      }
    }

    // End submission guard

    // ------------------------------------------------------------------ apply

    /**
     * Required client services: the seat registry, locale, the model faces, and
     * the same remote namespaces as the shared model directory. Its methods
     * run behind the caller-context tracker. This plugin also reads the models
     * catalog directly and sends virtual child choices through subagents.
     */
    const inject = ['slots', 'locale', 'sessions', 'modelDirectories', 'remote', 'remote.session', 'remote.models', 'remote.subagents']

    /**
     * Client plugin body: register the plugin's dictionaries and shadow the
     * composer model seat with the T3 picker.
     * @param ctx - the plugin's client context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), 't3-model-picker: dictionaries')
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.t3ModelPicker = ''
        tag.textContent = CSS
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 't3-model-picker: styles')

      const notices = createNoticeStore()
      const favorites = createFavoritesStore(notices.report)
      const locale = ctx.locale
      ctx.provide('t3ModelPicker', {
        DraftPicker: props => h(DraftPickerView, {
          ...props, key: props.hostId, locale, profileFavorites: favorites, report: notices.report,
        }),
      })
      const connectionEpoch = createPickerStore(0)
      let reconnectFavorites = () => {}
      ctx.inject(['remote', 'remote.settings'], (scope) => {
        scope.effect(() => {
          reconnectFavorites = () => { favorites.connect(scope.remote.settings) }
          reconnectFavorites()
          return () => {
            reconnectFavorites = () => {}
            favorites.connect(undefined)
          }
        }, 't3-model-picker: profile favorites')
        scope.remote.$on('settings/document-updated', (namespace) => {
          if (namespace === FAVORITES_NAMESPACE) favorites.refresh()
        })
      })
      const routable = createRoutableStore(ctx.remote)
      const remoteDisplay = createRemoteControlDisplay()
      const controlOperations = createControlOperations(notices, remoteDisplay)
      let connectionGeneration
      const getBinding = (sessionId) => {
        if (connectionGeneration !== undefined && connectionGeneration.getSnapshot() === undefined) return undefined
        return ctx.sessions.binding?.(sessionId)
      }
      const guard = createSubmissionGuard(getBinding)
      const selectionOperations = new WeakMap()
      // The guard can still wait for an in-flight save from this factory during HMR.
      ctx.effect(() => () => { guard.dispose() }, 't3-model-picker: submission guard')
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 't3-model-picker.notice', locale: NS, inject: () => ({ notices }),
      }, PickerNotice))

      // Keep the picker available on profiles that omit the Team remote.
      const teamListeners = new Set()
      let teamSelection
      const publishTeamSelection = (select) => {
        teamSelection = select
        for (const listener of teamListeners) listener()
      }
      const teamRemote = {
        getSnapshot: () => teamSelection,
        subscribe(listener) {
          teamListeners.add(listener)
          return () => { teamListeners.delete(listener) }
        },
      }
      ctx.inject(['remote', 'remote.agentTeams'], (scope) => {
        scope.effect(() => {
          publishTeamSelection((sessionId, enabled) => scope.remote.agentTeams.setEnabled(sessionId, enabled))
          return () => { publishTeamSelection(undefined) }
        })
      })

      const refresh = routable.refresh
      let rejectedGeneration
      const acceptDisplayAuthority = () => {
        const current = connectionGeneration?.getSnapshot()?.id
        return current !== undefined && current !== rejectedGeneration
      }
      ctx.remote.$on('api-session/history-owner', ({ ownerEpoch }) => {
        if (acceptDisplayAuthority()) remoteDisplay.owner(ownerEpoch)
      })
      ctx.remote.$on('api-session/history-route', (route) => {
        if (acceptDisplayAuthority()) remoteDisplay.route(route)
      })
      ctx.remote.$on('api-session/history-unshared', (invalidation) => remoteDisplay.invalidate(invalidation))
      ctx.remote.$on('api-session/removed', (id) => remoteDisplay.removeSession(id))
      ctx.remote.$on('api-session/added', summary => {
        if (summary.agentAvailable === true) controlOperations.agentAvailable(summary.sessionId)
      })
      const endDisplayAuthority = ({ generation }) => {
        if (generation === undefined || generation !== connectionGeneration?.getSnapshot()?.id) return
        rejectedGeneration = generation
        remoteDisplay.reset(true)
      }
      ctx.on('connection/history-authorization-ended', endDisplayAuthority)
      ctx.on('connection/authentication-rejected', endDisplayAuthority)
      const invalidateControls = () => {
        connectionEpoch.publish(connectionEpoch.getSnapshot() + 1)
        guard.reset()
        controlOperations.reset()
        notices.dismiss(notices.getSnapshot())
      }
      ctx.inject(['connection'], (scope) => {
        scope.effect(() => {
          const source = scope.connection?.generation
          if (source === undefined) return
          connectionGeneration = source
          let previous = source.getSnapshot()?.id
          const unsubscribe = source.subscribe(() => {
            const current = source.getSnapshot()?.id
            if (current === previous) return
            const hadConnection = previous !== undefined
            previous = current
            if (hadConnection) {
              remoteDisplay.reset()
              invalidateControls()
            }
          })
          return () => {
            unsubscribe()
            connectionGeneration = undefined
            remoteDisplay.reset()
          }
        }, 't3-model-picker: connection generation')
      })
      ctx.on('connection/reset', () => {
        invalidateControls()
        reconnectFavorites()
        refresh()
      })
      ctx.remote.$on('llm/adapters-updated', refresh)
      ctx.remote.$on('llm/models-updated', refresh)
      ctx.remote.$on('credentials/record-updated', refresh)
      ctx.remote.$on('credentials/reference-updated', refresh)
      ctx.remote.$on('settings/document-updated', (namespace) => {
        if (namespace !== FAVORITES_NAMESPACE) refresh()
      })

      // Cmd/Ctrl+Shift+M opens and closes the card. It has to be
      // document-wide and live while the card is closed, so it lives here
      // rather than in the component, and it claims the chord with
      // stopImmediatePropagation so a host binding on the same keys never also
      // runs.
      ctx.effect(() => {
        const onKeyDown = (event) => {
          if (!isToggleChord(event) || document.querySelector('.t3mp-disable-dialog') !== null) return
          const target = toggleTarget()
          if (target === null) return
          event.preventDefault()
          event.stopImmediatePropagation()
          target.toggle()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => { window.removeEventListener('keydown', onKeyDown, true) }
      }, 't3-model-picker: toggle chord')

      const registerPickerOpener = (target, open) => ctx.modelDirectories.registerPickerOpener?.(target, open)
      const SessionPicker = (props) => typeof props.hostId === 'string'
        ? h(RemoteSessionPicker, props)
        : h(LocalSessionPicker, props)
      ctx.slots.inject('conversation.hero.draftComposer', () => ctx.slots.register({
        name: 'conversation.hero.draftComposer', id: 't3-model-picker.composer',
      }, ComposerScope))
      for (const [id, order, component] of [['speed', 0.5, SpeedDock], ['window', 2, WindowDock]]) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: `t3-model-picker.${id}`, order,
        }, component))
      }
      ctx.slots.inject('conversation.input.model', () => ctx.slots.register({
        name: 'conversation.input.model',
        // Lower than the shipped seat's default 0: same cell, different
        // priority, so this entry is the one the composer renders.
        priority: -1,
        locale: NS,
        inject: (sessionId) => {
          const getSessionScope = () => ctx.sessions.scope?.(sessionId)
          const remote = REMOTE_PROVIDER.exec(sessionId)
          const address = ctx.sessions.subagentAddress(sessionId)
          const child = address !== undefined
          const available = !child || address.mode === 'continuable'
          if (sessionId.startsWith('zr~')) {
            return {
              // Zen resolves both virtual IDs on the same Host. Only its ordinary
              // Session route accepts a bare provider and selectSessionModel.
              child, getSessionScope,
              selectChild: child && available && remote !== null ? async (selection, signal) => {
                signal.throwIfAborted()
                if (ctx.sessions.subagentAddress(sessionId)?.mode !== 'continuable') throw new Error('Subagent is unavailable')
                const provider = remote[0] + selection.provider
                const response = await ctx.remote.subagents.selectModelByUser({
                  childSessionId: sessionId, ...selection, provider,
                }, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
                if (!response.ok) throw response.error
                const selected = response.value?.selected
                if (selected?.provider !== provider || selected.reasoningEffort !== selection.reasoningEffort) {
                  throw new Error('Invalid subagent model selection response')
                }
                return { selected: { ...selected, provider: selection.provider } }
              } : undefined,
              hostId: remote?.[1] ?? '', connectionEpoch, report: notices.report, registerPickerOpener,
              controlOperations, remoteDisplay, routable, selectionOperations, guard, getBinding: () => getBinding(sessionId),
              available: available && remote !== null && sessionId.length > remote[0].length,
            }
          }
          // Share the per-Session projection and the /model command's dispatch.
          // The fork uses selectSessionModel on roots and selectModelByUser on children.
          const directory = ctx.modelDirectories.directoryFor(sessionId)
          return {
            available, child, getSessionScope,
            directory: directory.store,
            load: () => {
              if (available) directory.load().catch(() => { /* surfaced on the store */ })
            },
            select: selection => available && originalProvider(selection.provider)
              ? directory.select(selection)
              : Promise.resolve(undefined),
            favorites,
            routable,
            teamRemote,
            controlOperations,
            guard,
            getBinding: () => getBinding(sessionId),
            registerPickerOpener,
          }
        },
      }, SessionPicker))
    }

    return { inject, apply }
  },
})
