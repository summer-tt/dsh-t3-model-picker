/**
 * Browser regression for client.js with a stub of the Host connection and slots.
 * Run with React 19, React DOM 19 and Playwright installed and Chromium available.
 * Set T3_TEST_CHROMIUM to exercise a specific Chromium executable.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const browser = await chromium.launch({ executablePath: process.env.T3_TEST_CHROMIUM })
const origin = 'http://picker.test'
const mount = `${origin}/dsh-test/`
const sessionA = 'session-A'
const sessionB = 'session-B'
const model = 'codex/gpt-6.2-sol'
const otherModel = 'codex/gpt-6.2-astra'
const provider = 'magpie'
const remoteSession = 'zr~1234abcd~session-remote'
const remoteProvider = `zr~1234abcd~${provider}`
const controlsPath = '/dsh-test/_dsh/zen-remote/model-controls'
const key = (sessionId, modelId = model) => `${sessionId}/${modelId}`
const calls = []
const preferences = new Map()
const pageErrors = []
const denied = new Map()
const delays = new Map()
let availability = { speed: true, contextWindow: true }
let efforts = ['low', 'high']
let getOverride
let batch = true
let runningEdits = false
let revision = 0
let windowOutcome
let dropReceipt
let nextWindowId = 0
const defaultControls = { speed: 'fast', contextWindow: 500000 }
const readControls = (address) => {
  const pref = preferences.get(address) ?? defaultControls
  return {
    ...(availability.speed ? { speed: { value: pref.speed, options: ['standard', 'fast', 'ultrafast'] } } : {}),
    ...(availability.contextWindow ? { contextWindow: { value: pref.contextWindow, options: [272000, 500000, 872000] } } : {}),
    efforts,
    ...(batch && { batch: true, revision: String(revision), reasoningEffort: pref.reasoningEffort ?? null }),
    ...(runningEdits && { runningEdits: true }),
    ...(availability.contextWindow && pref.pendingWindow && { pendingWindow: pref.pendingWindow }),
    ...(availability.contextWindow && pref.windowWarning && { windowWarning: pref.windowWarning }),
  }
}
const settleWindow = (address, reason) => {
  const pref = preferences.get(address)
  assert.ok(pref.pendingWindow)
  const pending = pref.pendingWindow
  preferences.set(address, {
    ...pref, pendingWindow: undefined,
    ...(reason === undefined ? { contextWindow: pending.target } : {
      windowWarning: { ...pending, retained: pref.contextWindow, reason },
    }),
  })
  revision++
}
const deferred = () => {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}

async function createPickerPage(hasTouch) {
  const viewport = hasTouch ? { width: 320, height: 244 } : { width: 500, height: 600 }
  const context = await browser.newContext({ viewport, hasTouch, deviceScaleFactor: hasTouch ? 1 : 2 })
  await context.addCookies([{ name: 'owner-test', value: 'fixture', url: mount, httpOnly: true }])
  const page = await context.newPage()
  page.on('pageerror', error => pageErrors.push(error))
  page.setDefaultTimeout(4000)
  await page.route(`${origin}/_dsh/zen-remote/client/session-host`, async route => {
    const { sessionId, operation } = route.request().postDataJSON()
    assert.equal(sessionId, remoteSession)
    const reasoning = { defaultEffort: 'medium', efforts: ['low', 'medium', 'high'].map(id => ({ id, name: id })) }
    assert.ok(['modelCatalog', 'getFavorites'].includes(operation), `Unexpected remote operation ${operation}`)
    const value = operation === 'modelCatalog' ? {
      groups: [{ id: provider, name: 'Magpie', models: [{ id: model, name: model, reasoning }, { id: otherModel, name: otherModel }] }],
      failures: [], routableProviders: [provider], default: { provider, model },
    } : { favorites: [] }
    await route.fulfill({ json: { ok: true, value } })
  })
  await page.route(`${origin}/_dsh/zen-remote/new-conversation`, async route => {
    const { hostId, modelControls } = route.request().postDataJSON()
    assert.ok(hostId && modelControls.model && modelControls.provider)
    const { speed, contextWindow } = readControls('preview')
    await route.fulfill({ json: { ok: true, value: { speed, contextWindow } } })
  })
  await page.route(`${mount}**`, async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/dsh-test/session') {
      await route.fulfill({ contentType: 'text/html', body: `<!doctype html><base href="${mount}"><div id="app" style="position: fixed; bottom: 12px; right: 12px"></div><button id="outside">Outside</button><div id="overlays"></div>` })
      return
    }
    assert.match(await request.headerValue('cookie'), /owner-test=fixture/)
    assert.equal(await request.headerValue('authorization'), null)
    const method = request.method()
    const data = method === 'GET' ? Object.fromEntries(url.searchParams) : request.postDataJSON()
    assert.equal(url.pathname, data.sessionId === remoteSession ? controlsPath : '/dsh-test/api/magpie-session-controls')
    if (!hasTouch && data.provider === 'deepseek') {
      assert.equal(method, 'GET')
      assert.equal(data.model, 'deepseek-flash')
      await route.fulfill({ json: { ok: true, value: {} } })
      return
    }
    assert.equal(data.provider, data.sessionId === remoteSession ? remoteProvider : provider)
    const address = key(data.sessionId, data.model)
    calls.push({ method, ...data })
    if (method === 'GET') {
      const override = getOverride?.(address)
      const json = override?.json ?? { ok: true, value: readControls(address) }
      await delays.get(`GET ${address}`)?.promise
      await route.fulfill({ status: override?.status ?? 200, json })
      return
    }
    assert.equal(method, 'POST')
    const patch = data.changes ?? { [data.field]: data.value }
    for (const [field, value] of Object.entries(patch)) {
      assert.ok(field === 'reasoningEffort' ? value === null || efforts.includes(value) : (getOverride?.(address)?.json?.value ?? readControls(address))[field]?.options.includes(value), JSON.stringify({ address, field, value }))
    }
    if (data.changes) assert.equal(data.expectedRevision, String(revision))
    assert.equal(data.allowRunning, runningEdits ? true : undefined)
    await delays.get(`POST ${address}`)?.promise
    const error = denied.get(address)
    if (error !== undefined) {
      await route.fulfill({ status: 409, json: { ok: false, error } })
      return
    }
    const saved = { ...defaultControls, ...preferences.get(address), ...patch }
    if (data.allowRunning && Object.hasOwn(patch, 'contextWindow')) {
      const retained = readControls(address).contextWindow.value
      saved.pendingWindow = undefined
      saved.windowWarning = undefined
      if (patch.contextWindow < retained) {
        const candidate = { id: String(++nextWindowId), target: patch.contextWindow }
        saved.contextWindow = retained
        if (windowOutcome === undefined) saved.pendingWindow = candidate
        else saved.windowWarning = { ...candidate, retained, reason: windowOutcome }
      }
    }
    preferences.set(address, saved)
    revision++
    if (dropReceipt) {
      const onDrop = dropReceipt
      dropReceipt = undefined
      onDrop(address)
      await route.abort()
      return
    }
    await route.fulfill({ json: { ok: true, value: readControls(address) } })
  })
  await page.goto(`${mount}session`)
  // React 19 no longer ships UMD. Bundle only the fixture's shared React runtime.
  const runtime = await require('esbuild').build({
    stdin: {
      contents: `window.React = require('react'); window.ReactDOM = { ...require('react-dom'), ...require('react-dom/client') }`,
      resolveDir: dirname(fileURLToPath(import.meta.url)),
    },
    bundle: true, write: false, platform: 'browser', define: { 'process.env.NODE_ENV': '"development"' },
  })
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.evaluate(({ provider, model, otherModel, remoteSession, hasTouch }) => {
    let definition
    let seat
    let composerScope
    const docks = []
    let overlay
    const bindings = new Map()
    const sends = []
    const abandons = []
    let requestSequence = 0
    // Model-switch fixtures: one deferred selectModel per call, so a test can
    // hold a switch "in flight" and decide when it settles.
    const selects = []
    let selectDelay = 0
    let selectTimeout = Infinity
    function binding(sessionId) {
      if (!bindings.has(sessionId)) bindings.set(sessionId, { sessionId, session: {
        beginSubmission() {
          const requestId = String(++requestSequence)
          return { requestId, abandon: () => abandons.push(requestId) }
        },
        async prompt(content, mode, signal, requestId) {
          sends.push({ sessionId, content, mode, requestId })
          return { ok: true, value: { accepted: true } }
        },
      } })
      return bindings.get(sessionId)
    }
    let dictionary
    const localeListeners = new Set()
    let revision = 0
    let selectError
    const handlers = new Map()
    const directories = new Map()
    const selectCalls = []
    let remoteProjection = { next: null, lastUsed: null }
    const h = React.createElement
    const reasoning = {
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high'].map(id => ({ id, name: id })),
    }
    const desktopGroups = [
      { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 256000 }] },
      { id: provider, name: 'Magpie', models: [
        { id: model, name: 'Codex/GPT-6.2 Sol', reasoning },
        { id: otherModel, name: 'Codex/GPT-6.2 Astra', contextWindow: 500000 },
        { id: 'group/test', name: 'Group/拉磨的模型们', contextWindow: 500000 },
        { id: 'qoder/flash', name: 'Qoder/DeepSeek V4.1 Flash', contextWindow: 256000 },
        { id: 'zai/glm-5.4', name: 'Zai/GLM-5.4' },
      ] },
      { id: 'openai-codex', name: 'Codex', models: [
        { id: 'gpt-6.2-sol', name: 'Codex/GPT-6.2 Sol', contextWindow: 500000 },
        { id: 'gpt-6.1-mini', name: 'GPT-6.1 Mini', contextWindow: 256000 },
      ] },
    ]
    const makeDirectory = (sessionId, modelReasoning = reasoning) => {
      const groups = hasTouch ? [{ id: provider, name: 'Magpie', models: [model, otherModel].map(id => ({ id, name: id, reasoning: modelReasoning })) }] : desktopGroups
      let state = { status: 'ready', current: { provider, model }, groups, error: null, failures: [] }
      const listeners = new Set()
      const publish = () => { for (const listener of listeners) listener() }
      return {
        load: async () => {},
        store: {
          getSnapshot: () => state,
          subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        },
        update(selection) {
          state = { ...state, current: { ...state.current, ...selection } }
          publish()
        },
        async select(selection) {
          selectCalls.push({ sessionId, ...selection })
          // Mirror the real ModelDirectory: mark selecting+pending synchronously,
          // then settle to ready/current or error. The switch is deferred so a
          // test can observe the picker before it settles.
          const record = { sessionId, ...selection }
          record.promise = new Promise((resolve) => { record.release = resolve })
          selects.push(record)
          state = { ...state, status: 'selecting', pending: selection }
          publish()
          if (typeof selectDelay === 'number' && Number.isFinite(selectDelay)) setTimeout(() => record.release(), selectDelay)
          if (selectTimeout !== Infinity) {
            const timer = new Promise((_, reject) => setTimeout(() => reject(Object.assign(
              new Error('Request timed out'), { name: 'TimeoutError' },
            )), selectTimeout))
            try {
              await Promise.race([record.promise, timer])
            } catch (error) {
              state = { ...state, status: 'error', pending: null, error: error.message }
              publish()
              throw error
            }
          } else {
            await record.promise
          }
          if (selectError !== undefined) {
            state = { ...state, status: 'error', pending: null, error: selectError }
            publish()
            return { ok: false, error: { code: 'test/rejected', message: selectError } }
          }
          state = { ...state, status: 'ready', pending: null, error: null, current: selection }
          publish()
          return { ok: true }
        },
      }
    }
    window.__ModuleLoader__ = { load: entry => { definition = entry } }
    window.startPicker = () => definition.factory(pkg => ({
      react: React, 'react-dom': ReactDOM, '@deepseek-ai/dsh-client-ui-primitives/client': {},
    })[pkg]).apply({
      locale: {
        register: (_, values) => {
          dictionary = values.en
          window.fixture.setLocale = language => {
            dictionary = values[language]
            for (const listener of localeListeners) listener()
          }
        },
        bind: () => (name, params = {}) => dictionary[name].replace(/\{(\w+)\}/g, (_, param) => params[param]),
        getSnapshot: () => dictionary,
        subscribe: listener => { localeListeners.add(listener); return () => localeListeners.delete(listener) },
      },
      provide(name, value) {
        if (name === 't3ModelPicker') window.draftPicker = value.DraftPicker
      },
      effect: fn => fn(),
      on: (name, handler) => handlers.set(name, handler),
      inject: (keys, setup) => {
        if (keys.includes('remote.settings')) {
          if (hasTouch) return
          const favorites = desktopGroups.map(group => ({ provider: group.id, model: group.models[0].id, serverId: null }))
          const section = { ns: 't3-model-picker', revision: 1, applies: 'live', value: { favorites } }
          return setup({ effect: fn => fn(), remote: { $on() {}, settings: {
            describe: async () => ({ ok: true, value: { namespaces: [section], writable: true } }),
          } } })
        }
        return setup({ effect: fn => fn(), remote: { agentTeams: {} } })
      },
      remote: {
        $on: (name, handler) => handlers.set(name, handler),
        models: { catalog: async () => ({ ok: true, value: { routableProviders: hasTouch ? [provider] : desktopGroups.map(group => group.id) } }) },
      },
      sessions: { subagentAddress: () => undefined, binding, scope: id => window.editorScopes?.get(id) },
      modelDirectories: { directoryFor: sessionId => {
        if (!directories.has(sessionId)) directories.set(sessionId, makeDirectory(sessionId))
        return directories.get(sessionId)
      } },
      slots: {
        inject: (_, fn) => fn(),
        register: (options, component) => {
          if (options.name === 'conversation.input.model') seat = { options, component }
          if (options.name === 'conversation.hero.draftComposer') composerScope = component
          if (options.name === 'conversation.composer.dock') docks.push({ options, component })
          if (options.name === 'shell.overlay') overlay = { options, component }
        },
      },
    })
    const root = ReactDOM.createRoot(document.querySelector('#app'))
    const overlayRoot = ReactDOM.createRoot(document.querySelector('#overlays'))
    const t = (name, params) => dictionary[name].replace(/\{(\w+)\}/g, (_, param) => params[param])
    window.fixture = {
      send(sessionId) {
        const session = binding(sessionId).session
        const handle = session.beginSubmission({ text: 'preserve draft' })
        window.lastSend = session.prompt([{ type: 'text', text: 'preserve draft' }], 'queue', undefined, handle.requestId)
      },
      sends, abandons,
      render(sessionId, running = false, remount = false, teamMode = { enabled: false }, openState = 'open', composers) {
        if (remount) revision += 1
        const projection = remoteProjection
        if (overlay) overlayRoot.render(h(overlay.component, {
          ...overlay.options.inject?.(), t,
          renderFactorySlot: (name, props) => h('button', { 'data-notice': name, onClick: props.onDone }, props.text),
        }))
        const props = {
          ...seat.options.inject(sessionId), key: `${sessionId}:${revision}`, locked: false, sessionId,
          t: (name, params) => dictionary[name].replace(/\{(\w+)\}/g, (_, param) => params[param]),
          useProjection: name => name === 'agentTeam' ? teamMode ?? undefined
             : sessionId === remoteSession ? projection : { lastUsed: null },
          useSession: selector => selector({ running, openState, subagent: null }),
          useSessions: selector => selector({ byId: {} }),
        }
        if (!composers) return root.render(h(composerScope, null,
          h(seat.component, props), docks.map(({ component, options }) => h(component, { key: options.id }))))
        // Match the Host's wrapper. Each occurrence owns a separate composer card.
        root.render(composers.map(({ composerId, locked, id = sessionId }) =>
          h(composerScope, { key: composerId },
            h('section', { 'data-composer': composerId },
              h('div', { 'data-composer-card': '' }, h(seat.component, {
                ...props, ...seat.options.inject(id), sessionId: id, composerId, locked,
              })),
              docks.map(({ component, options }) => h(component, { key: options.id })),
            ),
          ),
        ))
      },
      renderDraft({ catalog = null, selection = null, modelControls, modelControlSelection } = {}) {
        if (typeof window.draftPicker !== 'function') throw new Error('draft picker provider missing')
        root.render(h(composerScope, { key: 'draft-fixture' },
          h('section', { 'data-draft-composer': '' },
            h(window.draftPicker, {
              hostId: 'local', catalog, selection, modelControls, modelControlSelection,
              onSelect: value => { window.draftSelection = value },
              onSelectModelControl: (field, value) => {
                window.draftControlChanges = [...(window.draftControlChanges ?? []), { field, value }]
              },
            }),
            docks.map(({ component, options }) => h(component, { key: options.id })),
          ),
        ))
      },
      setEfforts(sessionId, efforts) { directories.set(sessionId, makeDirectory(sessionId, { efforts })) },
      update(sessionId, selection) { directories.get(sessionId).update(selection) },
      added(sessionId, agentAvailable) { handlers.get('api-session/added')?.({ sessionId, agentAvailable }) },
      refresh() { handlers.get('settings/document-updated')() },
      relayReconnected() { handlers.get('llm/adapters-updated')() },
      reset() { handlers.get('connection/reset')() },
      project(selection) {
        remoteProjection = { next: selection, lastUsed: null }
        this.render(remoteSession)
      },
      failSelect(message) { selectError = message },
      selectCalls,
      selects,
      // Hold the next selectModel in flight for `ms`, or Infinity to wait for releaseSelect().
      delaySelect(ms) { selectDelay = ms },
      // Give the transport a `ms` timeout (or Infinity to disable it).
      setSelectTimeout(ms) { selectTimeout = ms },
      releaseSelect(sessionId, modelId) {
        const record = selects.findLast(item => !item.released
          && (sessionId === undefined || item.sessionId === sessionId)
          && (modelId === undefined || item.model === modelId))
        if (!record) throw new Error('releaseSelect: no in-flight selectModel')
        record.released = true
        record.release()
      },
    }
  }, { provider, model, otherModel, remoteSession, hasTouch })
  await page.addScriptTag({ path: fileURLToPath(new URL('../client.js', import.meta.url)) })
  await page.evaluate(sessionId => { window.startPicker(); window.fixture.render(sessionId) }, sessionA)
  return page
}

try {
  // A touch-only context cannot exercise the desktop hover media query.
  const desktop = await createPickerPage(false)
  const evidence = process.env.T3_TEST_EVIDENCE_DIR
  const capture = async name => {
    if (evidence) await desktop.locator('.t3mp-panel').screenshot({ path: join(evidence, `${name}.png`), caret: 'hide' })
  }
  if (process.env.T3_TEST_THEME_CSS) await desktop.addStyleTag({ path: process.env.T3_TEST_THEME_CSS })
  await desktop.evaluate(sessionId => {
    window.fixture.setLocale('zh')
    window.fixture.render(sessionId, false, false, { enabled: true })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async id => { window.copied = id } } })
  }, sessionA)
  await desktop.locator('.t3mp-trigger').waitFor()
  // DSH applies a superellipse to every element, including plugin buttons.
  const corners = await desktop.addStyleTag({ content: '* { corner-shape: superellipse(1.5) }' })
  const shape = await desktop.locator('.t3mp-trigger').evaluate(button =>
    CSS.supports('corner-shape: superellipse(1.5)') ? getComputedStyle(button).cornerShape : null)
  if (shape !== null) assert.ok(['round', 'superellipse(1)'].includes(shape), shape)
  await corners.evaluate(style => style.remove())
  const sizes = await desktop.locator('.t3mp-trigger').evaluate(button => {
    const sample = button.cloneNode(true)
    sample.style.position = 'fixed'
    button.after(sample)
    const measure = text => {
      sample.querySelector('.t3mp-trigger-label').textContent = text
      const box = sample.getBoundingClientRect()
      return { width: box.width, height: box.height,
        left: sample.firstElementChild.getBoundingClientRect().left - box.left,
        right: box.right - sample.lastElementChild.getBoundingClientRect().right }
    }
    const results = [measure('gpt low'), measure('codex/gpt-6.3-astra medium')]
    sample.remove()
    return results
  })
  assert.ok(sizes[0].width < sizes[1].width)
  assert.ok(sizes.every(s => s.height === 32 && s.left === 10 && s.right === 10), JSON.stringify(sizes))
  await desktop.locator('.t3mp-trigger').click()
  const selectedRow = desktop.locator('.t3mp-row:has([data-t3mp-row][aria-pressed="true"])')
  const copy = selectedRow.locator('.t3mp-copy')
  await desktop.mouse.move(3, 3)
  await selectedRow.waitFor()
  assert.equal(await copy.count(), 1)
  assert.ok(await copy.isHidden(), 'the checked model alone does not reveal its copy button')
  assert.equal(await desktop.locator('.t3mp-copy:visible').count(), 0)
  assert.equal(await desktop.locator('.t3mp-row').count(), 8)
  assert.equal(await desktop.locator('.t3mp-rail-button').count(), 4)
  assert.ok(await desktop.locator('.t3mp-rail-inner').evaluate(rail => rail.scrollWidth <= rail.clientWidth), 'three provider icons fit without clipping')
  assert.ok(await desktop.locator('.t3mp-row').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth)))
  await capture('C3-idle')
  await desktop.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  assert.ok(await copy.isHidden())
  await capture('C3-dark')
  await desktop.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  await selectedRow.hover()
  assert.ok(await copy.isVisible())
  assert.equal(await desktop.locator('.t3mp-copy:visible').count(), 1)
  await capture('C3-hover')
  await copy.click()
  assert.equal(await desktop.evaluate(() => window.copied), `${provider}/${model}`)
  assert.ok(await selectedRow.locator('.t3mp-row-id').textContent().then(text => text.includes(`${provider}/${model}`)))
  const other = desktop.locator('.t3mp-row').filter({ hasText: 'Codex/GPT-6.2 Sol' }).last()
  await other.hover()
  assert.ok(await copy.isHidden())
  await other.locator('.t3mp-copy').click()
  assert.equal(await desktop.evaluate(() => window.copied), 'openai-codex/gpt-6.2-sol')
  assert.equal(await desktop.evaluate(() => window.fixture.selectCalls.length), 0)
  await desktop.mouse.move(3, 3)
  assert.ok(await copy.isHidden(), 'the copy button hides when the pointer leaves the checked row')
  assert.equal(await desktop.locator('.t3mp-copy:visible').count(), 0)
  await selectedRow.locator('[data-t3mp-row]').focus()
  await desktop.keyboard.press('ArrowDown')
  assert.equal(await desktop.locator('.t3mp-copy:visible').count(), 0)
  assert.ok(await desktop.locator('.t3mp-search-input').evaluate(input => document.activeElement === input))
  await desktop.keyboard.down('Control')
  assert.equal(await desktop.locator('.t3mp-kbd:visible').count(), 8)
  await desktop.keyboard.up('Control')
  assert.equal(await desktop.locator('.t3mp-kbd:visible').count(), 0)
  await desktop.keyboard.press('Enter')
  await desktop.waitForFunction(() => window.fixture.selectCalls.length === 1)
  assert.equal(await desktop.evaluate(() => window.fixture.selectCalls[0].model), 'deepseek-flash')
  await desktop.evaluate(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
    window.editorScopes = new Map()
    window.fixture.render('primary', false, true, undefined, 'open', [
      { composerId: 'main', id: 'primary' }, { composerId: 'side', id: 'secondary' },
    ])
  })
  const settle = () => desktop.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const openShortcut = async () => {
    await desktop.keyboard.press('Meta+Shift+KeyM')
    await desktop.locator('.t3mp-search-input:focus').waitFor({ timeout: 3000 })
  }
  const escape = async () => {
    await desktop.keyboard.press('Escape')
    await desktop.locator('.t3mp-panel').waitFor({ state: 'detached' })
    await settle()
  }
  for (const [seat, id] of [['main', 'primary'], ['side', 'secondary']]) {
    const card = desktop.locator(`[data-composer="${seat}"] [data-composer-card]`)
    await card.waitFor()
    await card.evaluate((card, id) => {
      const editor = document.createElement('div')
      editor.contentEditable = 'true'
      editor.dataset.composerInput = 'true'
      editor.textContent = 'abcdef'
      card.prepend(editor)
      let range
      editor.onblur = () => { range = getSelection().getRangeAt(0).cloneRange() }
      const input = { focus() {
        editor.focus()
        getSelection().removeAllRanges()
        getSelection().addRange(range)
        editor.dataset.restored = 'yes'
      } }
      const scope = { get: name => name === 'conversation' && { input: { for: s => s === scope && input } } }
      window.editorScopes.set(id, scope)
    }, id)
    const editor = card.locator('[data-composer-input]')
    for (const query of ['', 'seek']) {
      await editor.evaluate((node, query) => {
        node.dataset.restored = ''
        node.focus()
        getSelection().setBaseAndExtent(node.firstChild, 2, node.firstChild, query ? 4 : 2)
      }, query)
      const draft = await editor.textContent()
      await openShortcut()
      assert.equal(await card.locator('.t3mp-trigger').getAttribute('aria-expanded'), 'true')
      if (query) await desktop.keyboard.type(query)
      await escape()
      assert.ok(await editor.evaluate(node => document.activeElement === node && node.dataset.restored === 'yes'), seat)
      assert.equal(await editor.textContent(), draft)
      await desktop.keyboard.type('X')
      assert.equal(await editor.textContent(), draft.slice(0, 2) + 'X' + draft.slice(query ? 4 : 2))
    }
    const button = card.locator('.t3mp-trigger')
    await button.click()
    await desktop.locator('.t3mp-search-input:focus').waitFor()
    await escape()
    assert.ok(await button.evaluate(node => document.activeElement === node))
  }
  const primary = desktop.locator('[data-composer="main"] [data-composer-input]')
  const secondary = desktop.locator('[data-composer="side"] [data-composer-input]')
  await primary.focus()
  await openShortcut()
  await desktop.keyboard.type('magpie sol')
  await desktop.keyboard.press('Tab')
  assert.equal(await desktop.locator('[data-t3mp-control="effort"]').getAttribute('aria-valuetext'), 'high')
  await escape()
  assert.ok(await primary.evaluate(node => document.activeElement === node))
  assert.equal(preferences.has(key('primary')), false)
  for (const action of ['click', 'focus', 'replace']) {
    await primary.focus()
    await openShortcut()
    if (action === 'click') await secondary.click()
    else {
      if (action === 'focus') await secondary.focus()
      else await desktop.evaluate(() => window.editorScopes.delete('primary'))
      await escape()
    }
    await settle()
    assert.ok(await primary.evaluate(node => document.activeElement !== node))
    if (action !== 'replace') assert.ok(await secondary.evaluate(node => document.activeElement === node))
  }
  await desktop.context().close()

  const page = await createPickerPage(true)
  const trigger = page.locator('.t3mp-trigger')
  const panel = page.getByRole('dialog')
  const draftReasoning = { defaultEffort: 'medium', efforts: ['low', 'medium', 'high'].map(id => ({ id, name: id })) }
  const draftCatalog = {
    groups: [{ id: provider, name: 'Magpie', models: [{ id: model, name: model, reasoning: draftReasoning }] }],
    failures: [], routableProviders: [provider], default: { provider, model },
  }
  assert.equal(await page.evaluate(() => typeof window.draftPicker), 'function', 'draft picker provider is available')
  await page.evaluate(() => window.fixture.renderDraft())
  const draftTrigger = page.locator('[data-draft-composer] .t3mp-trigger')
  if (await draftTrigger.count() === 0) throw new Error(`draft render failed: ${pageErrors.map(error => error.stack ?? error.message).join(' | ')}`)
  await draftTrigger.waitFor()
  await draftTrigger.click()
  const draftPanel = page.locator('.t3mp-panel')
  await draftPanel.waitFor({ state: 'attached' })
  await page.waitForTimeout(180)
  assert.equal(await draftPanel.evaluate(node => getComputedStyle(node).visibility), 'hidden',
    'new-session picker stays hidden until draft controls are complete')
  await page.evaluate(catalog => window.fixture.renderDraft({ catalog }), draftCatalog)
  await page.waitForTimeout(40)
  assert.equal(await draftPanel.evaluate(node => getComputedStyle(node).visibility), 'hidden',
    'catalog default arrival does not reveal an incomplete new-session picker')
  await page.evaluate(catalog => window.fixture.renderDraft({
    catalog,
    modelControls: { efforts: ['low', 'medium', 'high'] },
  }), draftCatalog)
  await page.waitForFunction(() => document.querySelector('.t3mp-panel')
    && getComputedStyle(document.querySelector('.t3mp-panel')).visibility === 'visible')
  await page.evaluate(catalog => window.fixture.renderDraft({ catalog }), draftCatalog)
  await page.waitForTimeout(40)
  assert.equal(await draftPanel.evaluate(node => getComputedStyle(node).visibility), 'visible',
    'a transient draft-controls refresh does not hide an already visible picker')
  await page.evaluate(catalog => window.fixture.renderDraft({
    catalog,
    modelControls: { speed: 'fast', contextWindow: 500000, efforts: ['low', 'medium', 'high'] },
    modelControlSelection: { speed: 'fast', contextWindow: 500000 },
  }), draftCatalog)
  await page.waitForFunction(() => document.querySelector('.t3mp-panel')
    && getComputedStyle(document.querySelector('.t3mp-panel')).visibility === 'visible')
  // A different model must use its own ladder, not the current model's controls.
  await page.evaluate(catalog => {
    catalog.groups[0].models.push({ id: 'unique', name: 'Unique', reasoning: {
      defaultEffort: 'high', efforts: ['medium', 'high', 'xhigh'].map(id => ({ id, name: id })),
    } }, { id: 'simple', name: 'Simple' })
    window.fixture.renderDraft({ catalog, modelControls: { efforts: ['low', 'medium', 'high'] } })
  }, draftCatalog)
  const queryBox = draftPanel.locator('.t3mp-search-input')
  const assertPreview = async (level, progress) => {
    assert.equal(await draftPanel.locator('.t3mp-row-active .t3mp-badge').count(), 0)
    assert.equal(await draftPanel.locator('[data-t3mp-control="effort"]').getAttribute('aria-valuetext'), level)
    assert.equal(await draftPanel.locator('.t3mp-effort [aria-pressed="true"]').textContent(), level)
    assert.equal(await draftPanel.locator('.t3mp-effort .t3mp-track').evaluate(el => el.style.getPropertyValue('--t3mp-progress')), progress)
  }
  await queryBox.fill('unique')
  await page.keyboard.press('Tab')
  await assertPreview('xhigh', '100%')
  assert.equal(await queryBox.inputValue(), 'unique')
  assert.ok(await queryBox.evaluate(node => node === document.activeElement))
  assert.equal(await draftPanel.locator('.t3mp-row-active .t3mp-row-id').count(), 1)
  assert.equal(await page.evaluate(() => window.draftSelection), undefined)
  await page.keyboard.press('Shift+Tab')
  await assertPreview('high', '50%')
  await page.keyboard.press('Shift+Tab')
  await assertPreview('medium', '0%')
  const passesTab = (node, init) => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init }))
  assert.ok(await queryBox.evaluate(passesTab, { shiftKey: true }))
  assert.ok(await queryBox.evaluate(passesTab, { isComposing: true }))
  assert.ok(await queryBox.evaluate(passesTab, { ctrlKey: true }))
  await page.keyboard.press('ArrowLeft')
  assert.equal(await queryBox.evaluate(node => node.selectionStart), 5)
  await page.keyboard.press('ArrowRight')
  assert.equal(await queryBox.evaluate(node => node.selectionStart), 6)
  await assertPreview('medium', '0%')
  await queryBox.fill('simple')
  await assertPreview('medium', '50%')
  assert.ok(await queryBox.evaluate(passesTab))
  await queryBox.fill('no-such-model')
  assert.ok(await queryBox.evaluate(passesTab))
  await queryBox.fill('unique')
  const unique = draftPanel.locator('[data-t3mp-row]').first()
  await unique.focus()
  await page.keyboard.press('Tab')
  assert.ok(await unique.evaluate(node => document.activeElement === node))
  assert.ok(await unique.evaluate(passesTab))
  await draftPanel.locator('.t3mp-effort .t3mp-level').first().click()
  await assertPreview('medium', '0%')
  assert.equal(await page.evaluate(() => window.draftSelection), undefined)
  await page.keyboard.press('End')
  await assertPreview('xhigh', '100%')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.draftSelection), { provider, model: 'unique', reasoningEffort: 'xhigh' })
  await page.keyboard.press('Escape')
  await page.evaluate(sessionId => window.fixture.render(sessionId), sessionA)
  await page.locator('.t3mp-trigger').waitFor()
  const control = (field, button) => ({
    field, button: button === undefined ? null : page.locator(button), slider: panel.locator(`[data-t3mp-control="${field}"]`),
  })
  const effort = control('effort')
  const speed = control('speed')
  const windowSize = control('contextWindow')
  const team = panel.getByRole('switch')
  const posts = () => calls.filter(call => call.method === 'POST')
  const gets = address => calls.filter(call => call.method === 'GET' && key(call.sessionId, call.model) === address)
  const openModel = async (expectedControls = 3) => {
    const searchBox = panel.getByRole('textbox')
    if (await panel.isHidden() || !await searchBox.isVisible()
      || await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
    await searchBox.waitFor()
    await page.waitForFunction(count => document.querySelectorAll('[data-t3mp-control]').length === count, expectedControls)
    assert.equal(await panel.getByRole('slider').count(), expectedControls)
    assert.equal(await panel.locator('.t3mp-control-row').count(), expectedControls)
    assert.equal(await panel.locator('.t3mp-footer').count(), 0)
    assert.equal(await page.locator('.t3mp-root .t3mp-control-trigger').count(), 0)
  }
  // Switching menus keeps a single draft until the user submits or closes the picker.
  const openControl = async item => {
    if (item.button !== null) {
      if (await item.button.getAttribute('aria-expanded') !== 'true') await item.button.click()
    } else {
      const searchBox = panel.getByRole('textbox')
      if (await panel.isHidden() || !await searchBox.isVisible()) await trigger.click()
    }
    const { slider } = item
    await slider.waitFor()
    assert.ok(await panel.isVisible())
  }
  const waitValue = async (item, text) => {
    await openControl(item)
    await page.waitForFunction(([name, value]) => {
      const input = document.querySelector(`[data-t3mp-control="${name}"]`)
      return input?.getAttribute('aria-valuetext') === value && input.getAttribute('aria-busy') !== 'true'
    }, [item.field, text])
  }
  const choose = async (item, keyboard) => {
    await openControl(item)
    await item.slider.focus()
    await page.keyboard.press(keyboard)
  }
  await trigger.click()
  await panel.waitFor()
  const openingSamples = await page.evaluate(() => new Promise(resolve => {
    const samples = []
    const started = performance.now()
    const sample = now => {
      const node = document.querySelector('.t3mp-panel')
      samples.push({
        time: now - started,
        visible: node ? getComputedStyle(node).visibility === 'visible' : false,
        rows: node?.querySelectorAll('.t3mp-control-row').length ?? 0,
        height: node?.getBoundingClientRect().height ?? 0,
      })
      if (now - started >= 180) resolve(samples)
      else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
  assert.ok(openingSamples.some(sample => sample.visible), 'model picker becomes visible while opening')
  assert.equal(Math.min(...openingSamples.filter(sample => sample.visible).map(sample => sample.rows)), 3,
    `model controls remain mounted while opening: ${JSON.stringify(openingSamples)}`)
  const visibleHeights = openingSamples.filter(sample => sample.visible).map(sample => sample.height)
  assert.ok(Math.max(...visibleHeights) - Math.min(...visibleHeights) < 4,
    `model picker height remains stable while opening: ${JSON.stringify(openingSamples)}`)
  await openModel()
  const initialPanel = page.locator('.t3mp-panel')
  assert.equal(await initialPanel.getAttribute('style').then(style => style.includes('visibility: visible')), true)
  assert.equal(await panel.getAttribute('aria-label'), 'Model picker')
  assert.equal(await page.locator('.t3mp-trigger-label').textContent(), `${model}:medium`)
  assert.equal(await page.locator('.t3mp-effort-trigger').count(), 0)
  assert.equal(await page.locator('[data-t3mp-composer-control="speed"], [data-t3mp-composer-control="contextWindow"]').count(), 2)
  const assertCompactDockMenu = async (field, expected, composer = page) => {
    const button = composer.locator(`[data-t3mp-composer-control="${field}"]`)
    const buttonBounds = await button.boundingBox()
    assert.ok(buttonBounds)
    await button.click()
    await page.locator(`.t3mp-panel[data-menu="${field}"]`).waitFor()
    const popup = page.locator(`.t3mp-panel[data-menu="${field}"]`)
    assert.deepEqual(await popup.locator('.t3mp-compact-option').allTextContents(), expected)
    assert.equal(await popup.locator('.t3mp-control-heading, .t3mp-segmented').count(), 0)
    if (evidence) await popup.screenshot({ path: join(evidence, `C3-${field}-${expected[0]}-${composer === page ? 'inline' : 'dock'}.png`), caret: 'hide' })
    const bounds = await popup.boundingBox()
    assert.ok(bounds)
    const geometry = await popup.evaluate((panel, field) => {
      const center = rect => rect.left + rect.width / 2
      const textBounds = node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getBoundingClientRect()
      }
      const value = document.querySelector(`[data-t3mp-composer-control="${field}"][aria-expanded="true"] .t3mp-control-value`)
      const valueCenter = center(textBounds(value))
      return {
        innerCenter: center(panel.querySelector('.t3mp-compact-menu').getBoundingClientRect()),
        options: Array.from(panel.querySelectorAll('.t3mp-compact-option'), option => {
          const rect = option.getBoundingClientRect()
          const text = textBounds(option)
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
            fits: text.width > 0 && text.left >= rect.left && text.right <= rect.right,
            textDelta: center(text) - valueCenter }
        }),
      }
    }, field)
    const details = `${field}: ${JSON.stringify({ buttonBounds, bounds, geometry })}`
    assert.ok(Math.abs(bounds.width - buttonBounds.width) < 0.1, `trigger width ${details}`)
    assert.ok(Math.abs(bounds.x - buttonBounds.x) < 0.1, `trigger left ${details}`)
    assert.ok(Math.abs(buttonBounds.y - bounds.y - bounds.height - 8) < 0.1, `gap ${details}`)
    assert.ok(Math.abs(geometry.innerCenter - (bounds.x + bounds.width / 2)) < 0.1, `list center ${details}`)
    assert.ok(geometry.options.every(option => option.left >= bounds.x && option.right <= bounds.x + bounds.width
      && option.top >= bounds.y && option.bottom <= bounds.y + bounds.height && option.fits
      && Math.abs(option.textDelta) < 0.1), `option alignment ${details}`)
    assert.ok(bounds.x >= 0, `${field} popup left overflow: ${JSON.stringify(bounds)}`)
    assert.ok(bounds.y >= 0, `${field} popup top overflow: ${JSON.stringify(bounds)}`)
    assert.ok(bounds.x + bounds.width <= page.viewportSize().width, `${field} popup right overflow: ${JSON.stringify(bounds)}`)
    assert.ok(bounds.y + bounds.height <= page.viewportSize().height, `${field} popup bottom overflow: ${JSON.stringify(bounds)}`)
    assert.equal(await popup.locator('.t3mp-compact-option[aria-selected="true"]').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
    await popup.locator('.t3mp-compact-option').first().hover()
    assert.notEqual(await popup.locator('.t3mp-compact-option').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
    if (evidence) console.log(details)
    await popup.locator('.t3mp-compact-option[aria-selected="true"]').click()
    await popup.waitFor({ state: 'hidden' })
  }
  await assertCompactDockMenu('speed', ['Standard', 'Fast', 'Ultrafast'])
  await openModel()
  await assertCompactDockMenu('contextWindow', ['272K', '500K', '872K'])
  await openModel()
  await effort.slider.focus()
  assert.equal(await panel.locator('.t3mp-effort .t3mp-levels').evaluate(node => getComputedStyle(node).outlineStyle), 'none')
  const effortTicks = await panel.locator('.t3mp-effort .t3mp-tick').evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node)
    return { radius: style.borderRadius, width: style.width, height: style.height }
  }))
  assert.ok(effortTicks.length >= 2)
  assert.ok(effortTicks.every(tick => tick.radius === '50%'))
   const effortTickCenters = await panel.locator('.t3mp-effort .t3mp-tick').evaluateAll(nodes => nodes.map(node => {
     const rect = node.getBoundingClientRect()
     return { center: rect.left + rect.width / 2, selected: node.closest('.t3mp-level')?.getAttribute('aria-pressed') === 'true' }
   }))
  const effortRail = await panel.locator('.t3mp-effort .t3mp-track').evaluate(node => ({
    progress: getComputedStyle(node).getPropertyValue('--t3mp-progress').trim(),
    left: node.getBoundingClientRect().left,
    trackWidth: node.getBoundingClientRect().width,
    before: {
      content: getComputedStyle(node, '::before').content,
      left: getComputedStyle(node, '::before').left,
      width: getComputedStyle(node, '::before').width,
      height: getComputedStyle(node, '::before').height,
    },
    after: {
      content: getComputedStyle(node, '::after').content,
      width: getComputedStyle(node, '::after').width,
      height: getComputedStyle(node, '::after').height,
    },
  }))
  assert.match(effortRail.progress, /%$/)
  assert.equal(effortRail.before.content, '""')
  assert.ok(Math.abs(Number.parseFloat(effortRail.before.left)) < 0.1)
  assert.ok(Math.abs(Number.parseFloat(effortRail.before.width) - effortRail.trackWidth) < 0.1)
   const firstExpected = effortTickCenters[0].selected ? effortRail.left + 6 : effortRail.left + 3
   const lastExpected = effortTickCenters.at(-1).selected ? effortRail.left + effortRail.trackWidth - 6 : effortRail.left + effortRail.trackWidth - 3
   assert.ok(Math.abs(effortTickCenters[0].center - firstExpected) < 0.1)
   assert.ok(Math.abs(effortTickCenters.at(-1).center - lastExpected) < 0.1)
  assert.equal(effortRail.before.height, '2px')
  assert.equal(effortRail.after.content, '""')
  assert.ok(Number.parseFloat(effortRail.after.width) >= 0)
  assert.equal(effortRail.after.height, '2px')
  const checkEffortAlignment = async (row = '.t3mp-effort') => {
    const offsets = await panel.locator(`${row} .t3mp-scale`).evaluate(scale => {
      const track = scale.querySelector('.t3mp-track')
      const box = track.getBoundingClientRect()
      const axis = box.top + box.height / 2
      const rails = ['::before', '::after'].map(part => {
        const style = getComputedStyle(track, part)
        return box.top + parseFloat(style.top) + parseFloat(style.height) / 2 - axis
      })
      return [...rails, ...Array.from(scale.querySelectorAll('.t3mp-thumb, .t3mp-tick'), dot => {
        const rect = dot.getBoundingClientRect()
        return rect.top + rect.height / 2 - axis
      })]
    })
    assert.ok(offsets.length >= 5 && offsets.every(offset => Math.abs(offset) < 0.1), JSON.stringify(offsets))
  }
  await checkEffortAlignment()
  // Sample the actual entrance animation halfway even on a slow test runner.
  await panel.locator('.t3mp-effort').evaluate(row => {
    const copy = row.cloneNode(true)
    copy.setAttribute('data-alignment-probe', '')
    copy.style.position = 'absolute'
    copy.style.width = `${row.offsetWidth}px`
    row.after(copy)
    for (const animation of copy.getAnimations({ subtree: true })) {
      if (animation.animationName !== 't3mp-level-in') continue
      animation.pause()
      animation.currentTime = animation.effect.getTiming().duration / 2
    }
  })
  await checkEffortAlignment('[data-alignment-probe]')
  await panel.locator('[data-alignment-probe]').evaluate(copy => copy.remove())
  assert.equal(await page.locator('.t3mp-root .t3mp-control-trigger').count(), 0)
  assert.ok(await panel.getByRole('switch', { name: 'Agent Teams' }).isVisible())
  const teamHelp = await team.evaluate(node => ({
    title: node.closest('[title]')?.title,
    description: document.getElementById(node.getAttribute('aria-describedby'))?.textContent,
  }))
  assert.match(teamHelp.title, /token/)
  assert.match(teamHelp.description, /token/)
  assert.ok(!await team.isChecked())
  const bounds = await panel.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 244)
  const listHeight = (await panel.locator('.t3mp-list').boundingBox()).height
  assert.ok(listHeight >= 56, `Model list is only ${listHeight}px high at 320x244`)
  const rows = page.locator('.t3mp-row')
  assert.equal(await rows.count(), await rows.locator('.t3mp-star').count())
  const copyColumns = await rows.locator('.t3mp-copy').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().x)))
  assert.ok(copyColumns.every(x => x === copyColumns[0]))
  await team.scrollIntoViewIfNeeded()
  const teamBounds = await team.boundingBox()
  assert.ok(teamBounds.y >= 0 && teamBounds.y + teamBounds.height <= 244)
  // Long press must not select the row even if the browser follows it with a click.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async id => { window.copied = id } } })
  })
  const held = panel.locator('[data-t3mp-row]').last()
  await held.scrollIntoViewIfNeeded()
  const touchEvent = { pointerType: 'touch', isPrimary: true, bubbles: true }
  await held.dispatchEvent('pointerdown', touchEvent)
  await page.waitForFunction(id => window.copied === id, `${provider}/${otherModel}`)
  await held.dispatchEvent('pointerup', touchEvent)
  await held.dispatchEvent('click', { detail: 1 })
  assert.equal(await page.evaluate(() => window.fixture.selectCalls.length), 0)
  assert.equal(await panel.locator('.t3mp-copy:visible').count(), 0)
  await trigger.click()
  await panel.waitFor({ state: 'hidden' })
  await waitValue(speed, 'Fast')
  await waitValue(windowSize, '500000 tokens')
  for (const [item, label] of [[effort, 'Reasoning effort'], [speed, 'Speed'], [windowSize, 'Context window']]) {
    await openControl(item)
    assert.equal(await item.slider.getAttribute('aria-label'), label)
    const box = await panel.boundingBox()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 244)
  }

  const closePicker = async () => {
    await page.mouse.click(3, 3) // Outside the popup's minimum viewport margin.
    await panel.waitFor({ state: 'hidden' })
  }
  const counts = () => page.evaluate(() => [window.fixture.sends.length, window.fixture.abandons.length])
  const send = () => page.evaluate(sessionId => window.fixture.send(sessionId), sessionA)
  const sendOutcome = () => page.evaluate(() => window.lastSend)
  const waitPosts = size => assert.equal(posts().length, size)

  await choose(effort, 'End')
  await choose(effort, 'Home')
  await choose(speed, 'End')
  await choose(windowSize, 'End')
  await waitValue(speed, 'Ultrafast')
  await waitValue(windowSize, '872000 tokens')
  waitPosts(0)
  const slow = deferred()
  delays.set(`POST ${key(sessionA)}`, slow)
  const firstPost = page.waitForRequest(request => request.method() === 'POST')
  await send()
  await panel.waitFor({ state: 'hidden' })
  await firstPost
  waitPosts(1)
  assert.deepEqual(posts()[0].changes, { reasoningEffort: 'low', speed: 'ultrafast', contextWindow: 872000 })
  assert.deepEqual(await counts(), [0, 0])
  slow.release()
  assert.equal((await sendOutcome()).ok, true)
  assert.deepEqual(await counts(), [1, 0])
  assert.equal(await page.locator('[data-t3mp-window], [data-t3mp-speed], .t3mp-speed-trigger, .t3mp-window-trigger').count(), 2)
  delays.delete(`POST ${key(sessionA)}`)

  await waitValue(speed, 'Ultrafast')
  await page.locator('.t3mp-speed-trigger').click()
  await speed.slider.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  waitPosts(1)
  await waitValue(speed, 'Ultrafast')
  denied.set(key(sessionA), 'Rejected by fixture')
  await choose(speed, 'Home')
  await choose(windowSize, 'Home')
  await send()
  assert.equal((await sendOutcome()).ok, false)
  assert.deepEqual(await counts(), [1, 1])
  assert.match(await page.locator('[data-notice="workspace.toast.content"]').textContent(), /Rejected by fixture/)
  await send()
  assert.equal((await sendOutcome()).ok, false)
  assert.deepEqual(await counts(), [1, 2])
  assert.match(await page.locator('[data-notice="workspace.toast.content"]').textContent(), /restore or discard unsaved settings/)
  await waitValue(speed, 'Ultrafast')
  await waitValue(windowSize, '872000 tokens')
  await openModel()
  assert.ok(await panel.locator('.t3mp-main').evaluate(element => element.scrollWidth <= element.clientWidth))
  await panel.getByRole('button', { name: 'Restore unsaved changes' }).click()
  await waitValue(speed, 'Standard')
  await waitValue(windowSize, '272000 tokens')
  await openModel()
  await panel.getByRole('button', { name: 'Discard unsaved changes' }).click()
  await waitValue(speed, 'Ultrafast')
  await waitValue(windowSize, '872000 tokens')
  await closePicker()
  waitPosts(2)
  denied.delete(key(sessionA))

  for (const [enableSpeed, enableWindow] of [[true,false], [false,true], [false,false], [true,true]]) {
    availability = { speed:enableSpeed, contextWindow:enableWindow }
    await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), sessionB + `${enableSpeed}-${enableWindow}`)
     await openModel(1 + Number(enableSpeed) + Number(enableWindow))
     assert.equal(await page.locator('.t3mp-control-row').count(), 1 + Number(enableSpeed) + Number(enableWindow))
     assert.equal(await page.locator('.t3mp-root .t3mp-speed-trigger, .t3mp-root .t3mp-window-trigger').count(), 0)
     await closePicker()
  }

  const flagSession = sessionB + '-flag-refresh'
  const heldRead = deferred()
  delays.set(`GET ${key(flagSession)}`, heldRead)
  const initialRead = page.waitForRequest(request => request.url().includes(flagSession))
  await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), flagSession)
  await initialRead
  availability = { speed: false, contextWindow: true }
  await page.evaluate(() => window.fixture.refresh())
  await page.evaluate(() => new Promise(requestAnimationFrame))
  delays.delete(`GET ${key(flagSession)}`)
  heldRead.release()
   await page.waitForFunction(() => !document.querySelector('.t3mp-root .t3mp-speed-trigger, .t3mp-root .t3mp-window-trigger'))
   assert.equal(gets(key(flagSession)).length, 1)
  availability = { speed: true, contextWindow: true }

  // Local sessions can be visible before the Host has promoted their Agent.
  const inactive = { status: 404, json: { ok: false, error: 'Session is not active' } }
  const controlsError = trigger.locator('[data-t3mp-controls-error]')
  const renderLocal = (id, running = false, openState = 'open') => page.evaluate(
    ([id, running, state]) => window.fixture.render(id, running, false, undefined, state), [id, running, openState],
  )
  const expectControls = async (speed, size) => {
    await openModel(1 + Number(availability.speed) + Number(availability.contextWindow))
    await page.locator('[data-t3mp-control="speed"]').waitFor()
    await page.locator('[data-t3mp-control="contextWindow"]').waitFor()
    const speedLabel = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' }[speed] ?? speed
    assert.equal(await page.locator('[data-t3mp-control="speed"]').getAttribute('aria-valuetext'), speedLabel)
    assert.equal(await page.locator('[data-t3mp-control="contextWindow"]').getAttribute('aria-valuetext'), `${size} tokens`)
    await closePicker()
  }
  const cold = 'local-cold'
  getOverride = address => address === key(cold) && gets(address).length === 1 ? inactive : undefined
  await renderLocal(cold)
  await expectControls('fast', 500000)
  assert.equal(gets(key(cold)).length, 2, 'a local inactive session recovers without opening the menu')
  assert.equal(await controlsError.count(), 0)
  assert.equal(await panel.count(), 0)

  // Hold just the two backoff delays so a switch always lands before the next read.
  await page.evaluate(() => {
    const { setTimeout, clearTimeout } = window
    const retries = window.fixture.retries = new Map()
    let id = 0
    window.setTimeout = (callback, ms, ...args) => {
      if (ms !== 250 && ms !== 750) return setTimeout(callback, ms, ...args)
      retries.set(--id, { ms, run: () => callback(...args) })
      return id
    }
    window.clearTimeout = id => { if (!retries.delete(id)) clearTimeout(id) }
    window.fixture.restoreTimers = () => Object.assign(window, { setTimeout, clearTimeout })
  })
  const waitRetry = () => page.waitForFunction(() => window.fixture.retries.size > 0)
  const retryCount = () => page.evaluate(() => window.fixture.retries.size)
  const unavailable = { status: 503, json: { ok: false, error: 'Fixture unavailable' } }
  const exhausted = 'local-exhausted'
  getOverride = () => inactive
  await renderLocal(exhausted)
  for (const ms of [250, 750]) {
    await waitRetry()
    assert.equal(await retryCount(), 1)
    assert.equal(await page.evaluate(() => {
      const [[id, retry]] = window.fixture.retries
      window.fixture.retries.delete(id)
      retry.run()
      return retry.ms
    }), ms)
  }
  await controlsError.waitFor()
  assert.equal(gets(key(exhausted)).length, 3)
  assert.equal(await retryCount(), 0)
  for (const attr of ['title', 'aria-label']) {
    const text = await trigger.getAttribute(attr)
    assert.match(text, /controls/i)
    assert.match(text, /unavailable|not loaded|could not load|failed|error/i)
  }
  // Opening the menu refreshes controls too. Let that read fail before retrying manually.
  getOverride = () => unavailable
  await trigger.click()
  const loadAlert = panel.getByRole('alert').filter({ hasText: 'Fixture unavailable' })
  await loadAlert.waitFor()
  getOverride = undefined
  await loadAlert.locator('.t3mp-retry').click()
  await expectControls('fast', 500000)
  assert.equal(await controlsError.count(), 0)
  assert.equal(await loadAlert.count(), 0)
  await waitValue(speed, 'Fast')
  await waitValue(windowSize, '500000 tokens')
  await closePicker()

  for (const change of ['session', 'model']) {
    const id = `local-switch-${change}`
    const nextId = change === 'session' ? `${id}-next` : id
    const nextModel = change === 'model' ? otherModel : model
    preferences.set(key(id), { speed: 'ultrafast', contextWindow: 872000 })
    await renderLocal(id)
    await expectControls('ultrafast', 872000)
    getOverride = address => address === key(id) ? inactive : undefined
    await page.evaluate(() => window.fixture.refresh())
    await waitRetry()
    await expectControls('ultrafast', 872000)
    const held = deferred()
    const next = key(nextId, nextModel)
    delays.set(`GET ${next}`, held)
    const read = page.waitForRequest(request => {
      const params = new URL(request.url()).searchParams
      return key(params.get('sessionId'), params.get('model')) === next
    })
    if (change === 'session') await renderLocal(nextId)
    else await page.evaluate(([id, model]) => window.fixture.update(id, { model }), [id, nextModel])
    await read
    assert.equal(await retryCount(), 0, `switching ${change} cancels the inactive retry`)
    assert.equal(await page.locator('[data-t3mp-speed], [data-t3mp-window], [data-t3mp-controls-error]').count(), 0)
    held.release()
    delays.delete(`GET ${next}`)
    await expectControls('fast', 500000)
     assert.ok(gets(key(id)).length >= 2)
    getOverride = undefined
  }
  await page.evaluate(() => { window.fixture.restoreTimers() })

  // None of these transitions changes the model or remounts the picker.
  const added = (id, available) => page.evaluate(async ([id, available]) => {
    window.fixture.added(id, available)
    await new Promise(requestAnimationFrame)
  }, [id, available])
  // Agent readiness can race the initial GET. Only a failed read needs a follow-up.
  for (const status of [200, 503]) {
    const id = `local-ready-during-${status}`
    const address = key(id)
    const held = deferred()
    delays.set(`GET ${address}`, held)
    getOverride = target => target === address && status === 503 && gets(target).length === 1 ? unavailable : undefined
    const read = page.waitForRequest(request => new URL(request.url()).searchParams.get('sessionId') === id)
    await renderLocal(id)
    await read
    await added(id, true)
    assert.equal(gets(address).length, 1, 'readiness must not start a parallel GET')
    delays.delete(`GET ${address}`)
    held.release()
    await expectControls('fast', 500000)
    assert.ok(gets(address).length >= (status === 200 ? 1 : 2), `readiness during HTTP ${status}`)
    assert.equal(await controlsError.count(), 0)
    getOverride = undefined
  }
  for (const event of ['open', 'running', 'added']) {
    const id = `local-ready-${event}`
    getOverride = () => unavailable
    await renderLocal(id, false, event === 'open' ? 'loading' : 'open')
    await controlsError.waitFor()
    assert.equal(gets(key(id)).length, 1)
    getOverride = undefined
    if (event === 'added') {
      await added('unrelated-session', true)
      await added(id, false)
      assert.equal(gets(key(id)).length, 1)
      await added(id, true)
    } else await renderLocal(id, event === 'running')
    await expectControls('fast', 500000)
    assert.equal(await controlsError.count(), 0)
    assert.equal(await panel.count(), 0)
    await added(id, true)
    assert.ok(gets(key(id)).length >= 2, `${event} restores missing controls only once`)
  }

  getOverride = () => unavailable
  await page.evaluate(() => window.fixture.refresh())
  await controlsError.waitFor()
  await expectControls('fast', 500000)
  getOverride = undefined

  batch = false
  await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), sessionB)
  await choose(speed, 'End')
  const legacyPost = page.waitForRequest(request => request.method() === 'POST')
  await closePicker()
  assert.deepEqual((await legacyPost).postDataJSON(), { sessionId: sessionB, provider, model, field: 'speed', value: 'ultrafast' })
  getOverride = () => ({ status: 404, json: {} })
  await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), sessionB + '-no-api')
  await openControl(effort)
  await page.waitForFunction(() => !document.querySelector('.t3mp-status'))
  assert.equal(await controlsError.count(), 0, 'a missing controls endpoint is not a session failure')
  assert.equal(await panel.getByRole('alert').filter({ hasText: /session controls/i }).count(), 0)
  await choose(effort, 'End')
  await closePicker()
  await page.waitForFunction(() => window.fixture.selectCalls.some(selection => selection.reasoningEffort === 'high'))
  getOverride = () => ({ status: 503, json: { ok: false, error: 'Capability lookup unavailable' } })
  await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), sessionB + '-lookup-error')
  await openControl(effort)
  await panel.getByText(/Capability lookup unavailable/).waitFor()
  assert.notEqual(await effort.slider.getAttribute('aria-disabled'), 'true')
  await choose(effort, 'Home')
  await closePicker()
  await page.waitForFunction(() => window.fixture.selectCalls.some(selection => selection.sessionId.endsWith('-lookup-error') && selection.reasoningEffort === 'low'))
  batch = true
  getOverride = undefined
  const legacyRunning = `${sessionB}-legacy-running`
  await page.evaluate(sessionId => window.fixture.render(sessionId, true), legacyRunning)
  const beforeLocked = posts().length
  for (const item of [effort, windowSize, speed]) {
    await openControl(item)
    await panel.getByRole('status').filter({ hasText: /Reopen the picker to retry.*session is idle/ }).waitFor()
    assert.equal(await item.slider.getAttribute('aria-disabled'), 'true')
    assert.equal(await panel.locator('.t3mp-level:enabled, .t3mp-model-default:enabled').count(), 0)
  }
  const lockedTrack = panel.locator('.t3mp-segmented .t3mp-scale').first()
  await lockedTrack.scrollIntoViewIfNeeded()
  const lockedBounds = await lockedTrack.boundingBox()
  await page.mouse.click(lockedBounds.x + 5, lockedBounds.y + 13)
  assert.equal(await speed.slider.getAttribute('aria-valuetext'), 'Fast')
  await closePicker()
  waitPosts(beforeLocked)

  runningEdits = true
  const notice = page.locator('[data-notice="workspace.toast.content"]')
  const submitControls = async () => {
    const request = page.waitForRequest(item => item.method() === 'POST')
    await closePicker()
    return (await request).postDataJSON()
  }
  if (false) {
  const liveSession = `${sessionB}-running-edits`
  const liveAddress = key(liveSession)
  const renderRunning = running => page.evaluate(([id, active]) => window.fixture.render(id, active), [liveSession, running])
  const notice = page.locator('[data-notice="workspace.toast.content"]')
  await notice.click() // Dismiss the earlier rejected-save fixture's toast.
  const waitWindow = async value => {
    await openModel()
    await page.waitForFunction(size => document.querySelector('[data-t3mp-control="contextWindow"]')?.getAttribute('aria-valuetext') === `${size} tokens`, value)
    await closePicker()
  }
  const submitControls = async () => {
    const request = page.waitForRequest(item => item.method() === 'POST')
    await closePicker()
    return (await request).postDataJSON()
  }
  // A draft survives the transition from idle to running. The trigger keeps the effective window.
  await renderRunning(false)
  await choose(speed, 'End')
  await renderRunning(true)
  await choose(effort, 'Home')
  await choose(windowSize, 'Home')
  const firstRunningWrite = await submitControls()
  assert.equal(firstRunningWrite.allowRunning, true)
  assert.deepEqual(firstRunningWrite.changes, { speed: 'ultrafast', reasoningEffort: 'low', contextWindow: 272000 })
  await waitValue(windowSize, '272000 tokens')
  assert.doesNotMatch(await trigger.getAttribute('aria-label'), /Context window 500000 tokens/)
  assert.equal(await page.locator('.t3mp-root .t3mp-window-trigger').count(), 0)
  await choose(windowSize, 'ArrowRight')
  const beforeEscape = posts().length
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(posts().length, beforeEscape)
  await waitValue(windowSize, '272000 tokens')
  await choose(windowSize, 'ArrowRight')
  assert.deepEqual((await submitControls()).changes, { contextWindow: 500000 })
  await waitValue(windowSize, '500000 tokens')
  assert.equal(preferences.get(liveAddress).pendingWindow, undefined)

  // After a known candidate settles, saving an open draft uses its new revision.
  await choose(windowSize, 'Home')
  await submitControls()
  await waitValue(windowSize, '272000 tokens')
  await choose(speed, 'Home')
  settleWindow(liveAddress)
  await waitWindow(272000)
  assert.deepEqual((await submitControls()).changes, { speed: 'standard' })
  await waitValue(speed, 'Standard')
  assert.equal(await page.locator('.t3mp-root .t3mp-speed-trigger').count(), 0)
  assert.equal(await notice.count(), 0)

  // Async rejection still uses the notification slot with the picker closed. Idle pauses polling.
  await choose(windowSize, 'End')
  await submitControls()
  await waitWindow(872000)
  await choose(windowSize, 'Home')
  await submitControls()
  settleWindow(liveAddress, 'over-budget')
  await renderRunning(false)
  await notice.filter({ hasText: /Kept 872000 tokens.*does not fit/ }).waitFor()
  assert.equal(await page.locator('[data-t3mp-window], [data-t3mp-speed]').count(), 0)
  await notice.click()
  const readsAtIdle = gets(liveAddress).length
  await page.waitForTimeout(1150)
  assert.equal(gets(liveAddress).length, readsAtIdle)
  await waitValue(windowSize, '872000 tokens')
  assert.equal(await notice.count(), 0)
  await closePicker()

  // A lost response can be verified as a candidate, or as a rejection with all other fields saved.
  await renderRunning(true)
  await choose(windowSize, 'Home')
  dropReceipt = () => {
    getOverride = () => {
      getOverride = undefined
      return { status: 503, json: { ok: false, error: 'Transient verification error' } }
    }
  }
  await page.evaluate(id => window.fixture.send(id), liveSession)
  assert.equal((await sendOutcome()).ok, true)
  assert.equal(await page.locator('[data-t3mp-window], [data-t3mp-speed]').count(), 0)
  await waitValue(windowSize, '272000 tokens')
  await choose(windowSize, 'ArrowRight')
  await choose(speed, 'End')
  dropReceipt = address => settleWindow(address, 'measurement-failed')
  await page.evaluate(id => window.fixture.send(id), liveSession)
  assert.equal((await sendOutcome()).ok, true)
  await notice.filter({ hasText: /Kept 872000 tokens.*could not measure/ }).waitFor()
  await notice.click()
  await waitValue(windowSize, '872000 tokens')
  await waitValue(speed, 'Ultrafast')
  assert.equal(await notice.count(), 0)

  // A direct rejection receipt is also a valid partial save, with a localized reason.
  windowOutcome = 'unavailable'
  await choose(windowSize, 'Home')
  await choose(effort, 'End')
  await submitControls()
  await notice.filter({ hasText: /Kept 872000 tokens.*cannot check/ }).waitFor()
  assert.equal(preferences.get(liveAddress).reasoningEffort, null)
  assert.equal(await page.locator('[data-t3mp-window], [data-t3mp-speed]').count(), 0)
  await notice.click()

  // Idle performs one final GET, even if the candidate will need a subsequent turn to settle.
  windowOutcome = undefined
  const openRead = page.waitForResponse(response => response.request().method() === 'GET')
  await openControl(windowSize)
  await (await openRead).finished()
  await choose(windowSize, 'Home')
  const savedCandidate = page.waitForResponse(response => response.request().method() === 'POST')
  await submitControls()
  assert.ok((await (await savedCandidate).json()).value.pendingWindow)
  const readsBeforeIdle = gets(liveAddress).length
  const idleRead = page.waitForResponse(response => response.request().method() === 'GET')
  await renderRunning(false)
  await idleRead
  assert.equal(gets(liveAddress).length, readsBeforeIdle + 1)
  await page.waitForTimeout(1150)
  assert.equal(gets(liveAddress).length, readsBeforeIdle + 1)
  settleWindow(liveAddress)
  await renderRunning(true)
  await waitWindow(272000)
  assert.equal(await notice.count(), 0)

  }
  await openModel()
  assert.equal(await page.locator('.t3mp-speed-trigger, .t3mp-window-trigger, [data-t3mp-speed], [data-t3mp-window]').count(), 2)
  await closePicker()

  // ── Optimistic model switch ────────────────────────────────────────────────
  // The composer trigger is the chat box's model label: it must show the newly
  // chosen model as soon as the row is clicked, before selectModel settles, and
  // no request may leave while the switch is still in flight. A failed or
  // timed-out switch rolls the label back and notifies, then sending recovers.
  const switchSession = `${sessionB}-optimistic-switch`
  const renderSwitch = running => page.evaluate(([id, active]) => window.fixture.render(id, active), [switchSession, running])
  const triggerLabel = () => page.locator('.t3mp-trigger .t3mp-trigger-label')
  const triggerModelId = value => `${value}:medium`
  const rowFor = name => panel.locator('[data-t3mp-row]').filter({ hasText: name })
  const sendSwitch = () => page.evaluate(id => window.fixture.send(id), switchSession)
  const sendOk = () => page.evaluate(() => window.lastSend.then(value => value.ok))
  const switchCounts = () => page.evaluate(() => [window.fixture.sends.length, window.fixture.abandons.length])
  const resetCounters = () => page.evaluate(() => {
    window.fixture.selects.length = 0; window.fixture.sends.length = 0; window.fixture.abandons.length = 0
  })
  const pendingSelect = () => page.evaluate(() => {
    const list = window.fixture.selects
    if (list.length === 0) return null
    const { promise, release, released, ...rest } = list[list.length - 1]
    return rest
  })
  const waitSelect = count => page.waitForFunction(n => window.fixture.selects.length >= n, count)
  const waitLabel = value => page.waitForFunction(text =>
    document.querySelector('.t3mp-trigger .t3mp-trigger-label')?.textContent === text, triggerModelId(value))
  const clearNotices = async () => { while (await notice.count()) await notice.first().click() }
  const pick = async name => {
    await openModel()
    await rowFor(name).first().click()
    assert.ok(await panel.isVisible())
    await closePicker()
  }
  try {
    const pickerSession = `${sessionB}-keep-picker-open`
    const targetAddress = key(pickerSession, otherModel)
    const slowControls = deferred()
    delays.set(`GET ${targetAddress}`, slowControls)
    await page.evaluate(id => window.fixture.render(id, false), pickerSession)
    await resetCounters()
    await page.evaluate(() => window.fixture.delaySelect(Infinity))
    await choose(speed, 'End')
    await openModel()
    const target = rowFor(otherModel).first()
    await queryBox.focus()
    await page.keyboard.press('ArrowDown')
    assert.equal(await target.evaluate(el => el.closest('.t3mp-row').classList.contains('t3mp-row-selected')), true)
    assert.equal(await pendingSelect(), null)
    await page.keyboard.press('Enter')
    await panel.waitFor({ state: 'hidden' })
    await waitSelect(1)
    assert.equal(preferences.has(key(pickerSession)), false)
    await page.evaluate(() => window.fixture.releaseSelect())
    await page.waitForFunction(() => !document.querySelector('.t3mp-trigger').disabled)
    slowControls.release()
    delays.delete(`GET ${targetAddress}`)
    await waitValue(speed, 'Fast')
    await waitValue(windowSize, '500000 tokens')
    await choose(speed, 'End')
    await choose(windowSize, 'End')
    await openModel()
    const savedTarget = page.waitForResponse(response => response.request().method() === 'POST')
    await target.click()
    assert.ok(await panel.isVisible())
    await closePicker()
    assert.ok((await savedTarget).ok())
    assert.equal(preferences.get(targetAddress).speed, 'ultrafast')
    assert.equal(preferences.get(targetAddress).contextWindow, 872000)
    assert.equal((await pendingSelect()).model, otherModel)
    assert.equal(await page.evaluate(() => window.fixture.selects.length), 1)

    await choose(speed, 'Home')
    await page.locator('#outside').focus()
    assert.ok(await panel.isVisible())
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.ok(await page.locator('#outside').evaluate(node => document.activeElement === node))
    await waitValue(speed, 'Ultrafast')
    await closePicker()
    assert.equal(preferences.get(targetAddress).speed, 'ultrafast')

    await pick(model)
    await waitSelect(2)
    await panel.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.fixture.releaseSelect())
     await renderSwitch(false)
    await triggerLabel().waitFor()
    assert.equal(await triggerLabel().textContent(), triggerModelId(model))
    await resetCounters()
    const targetReadsStart = gets(key(switchSession, otherModel)).length

    // 1) The label switches immediately while the switch is still in flight, and
    //    the confirmed model's controls are not re-fetched for the target.
    await page.evaluate(() => window.fixture.delaySelect(Infinity))
    await pick(otherModel)
    await page.waitForFunction(text => document.querySelector('.t3mp-trigger .t3mp-trigger-label')?.textContent === text, otherModel)
    await waitSelect(1)
    assert.deepEqual(await pendingSelect(), { sessionId: switchSession, provider, model: otherModel, reasoningEffort: 'medium' })
    assert.equal(gets(key(switchSession, otherModel)).length, targetReadsStart,
      'the picker must not load the target model controls before the switch confirms')

    // 2) No request is sent while the switch has not confirmed.
    await sendSwitch()
    await page.waitForTimeout(50)
    assert.deepEqual(await switchCounts(), [0, 0])

    // 3) Confirming the switch lets the queued request go, still showing the new model.
    await page.evaluate(() => window.fixture.releaseSelect())
    assert.equal(await sendOk(), true)
    assert.deepEqual(await switchCounts(), [1, 0])
    assert.equal(await triggerLabel().textContent(), triggerModelId(otherModel))

    // 4) A failing switch abandons the in-flight request, rolls the label back and
    //    notifies; a later request recovers instead of staying blocked forever.
    await clearNotices()
    await resetCounters()
    await page.evaluate(() => window.fixture.failSelect('switch rejected'))
    await pick(model)
    await page.waitForFunction(text => document.querySelector('.t3mp-trigger .t3mp-trigger-label')?.textContent === text, model)
    await waitSelect(1)
    await sendSwitch()
    await page.waitForTimeout(50)
    assert.deepEqual(await switchCounts(), [0, 0])
    await page.evaluate(() => window.fixture.releaseSelect())
    assert.equal(await sendOk(), false)
    assert.deepEqual(await switchCounts(), [0, 1])
    await notice.filter({ hasText: /switch rejected/ }).waitFor()
    assert.equal(await triggerLabel().textContent(), triggerModelId(otherModel))
    await page.evaluate(() => window.fixture.failSelect(undefined))
    await sendSwitch()
    assert.equal(await sendOk(), true)
    assert.equal((await switchCounts())[0], 1)

    // 5) A switch that times out rolls the label back and notifies, and sending
    //    recovers afterwards.
    await clearNotices()
    await resetCounters()
    await page.evaluate(() => { window.fixture.delaySelect(Infinity); window.fixture.setSelectTimeout(150) })
    await pick(model)
    await page.waitForFunction(text => document.querySelector('.t3mp-trigger .t3mp-trigger-label')?.textContent === text, model)
    await notice.filter({ hasText: /Request timed out/ }).waitFor()
    assert.equal(await triggerLabel().textContent(), triggerModelId(otherModel))
    await sendSwitch()
    assert.equal(await sendOk(), true)
    assert.equal((await switchCounts())[0], 1)
    await clearNotices()
  } finally {
    await page.evaluate(() => {
      window.fixture.failSelect(undefined)
      window.fixture.delaySelect(undefined)
      window.fixture.setSelectTimeout(10000)
    })
  }

  const remoteKey = key(remoteSession)
  const remotePosts = () => posts().filter(call => call.sessionId === remoteSession)
  const project = (providerId, modelId = model) => page.evaluate(
    ({ provider, model }) => window.fixture.project({ provider, model }), { provider: providerId, model: modelId },
  )
  const expectRemoteSpeed = async value => {
    await openModel()
    await page.waitForFunction(speed => document.querySelector('[data-t3mp-control="speed"]')?.getAttribute('aria-valuetext')
      === (speed === 'fast' ? 'Fast' : 'Ultrafast'), value)
    await closePicker()
  }
  await page.evaluate(sessionId => window.fixture.render(sessionId, false, true), remoteSession)
  await page.waitForFunction(name => document.querySelector('.t3mp-trigger-label')?.textContent === name, triggerModelId(model))
  assert.equal(gets(remoteKey).length, 0, 'a display-only Host default must not request controls')
  await project('zr~8765dcba~magpie')
  await page.waitForFunction(() => document.querySelector('.t3mp-trigger-label')?.textContent === 'Select model')
  await project('zr~1234abcd~')
  await project('zr~1234abc~magpie')
  assert.equal(gets(remoteKey).length, 0, 'wrong-Host and malformed provider ids must not request controls')

  getOverride = address => address === remoteKey && gets(remoteKey).length === 1
    ? { status: 404, json: { ok: false, error: 'Session is not active' } } : undefined
  await project(remoteProvider)
  await expectRemoteSpeed('fast')
  assert.equal(gets(remoteKey).length, 2, 'the closed trigger retries while the remote session is promoted')
  assert.equal(await panel.count(), 0)

  const pendingRemoteSave = deferred()
  delays.set(`POST ${remoteKey}`, pendingRemoteSave)
  const remoteRevision = String(revision)
  await choose(effort, 'Home')
  await choose(speed, 'End')
  await choose(windowSize, 'End')
  const wroteRemote = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === controlsPath)
  await page.evaluate(sessionId => window.fixture.send(sessionId), remoteSession)
  await panel.waitFor({ state: 'hidden' })
  await wroteRemote
  assert.deepEqual(remotePosts(), [{ method: 'POST', sessionId: remoteSession, provider: remoteProvider, model,
    changes: { speed: 'ultrafast', contextWindow: 872000 }, expectedRevision: remoteRevision, allowRunning: true }])
  const turnsBeforeReceipt = await counts()
  pendingRemoteSave.release()
  assert.equal((await sendOutcome()).ok, true)
  assert.equal((await counts())[0], turnsBeforeReceipt[0] + 1)
  await expectRemoteSpeed('ultrafast')
  assert.ok(await page.locator('[data-t3mp-window], [data-t3mp-speed]').count() >= 1)
  assert.match(await page.locator('.t3mp-trigger').getAttribute('aria-label'), /reasoning effort/i)
  assert.equal(await page.locator('.t3mp-effort-trigger').count(), 0)
  delays.delete(`POST ${remoteKey}`)

  getOverride = address => address === remoteKey ? { status: 503, json: { ok: false, error: { code: 'remote-offline' } } } : undefined
  await page.evaluate(() => window.fixture.relayReconnected())
  await trigger.click()
  await panel.getByRole('alert').filter({ hasText: 'remote-offline' }).waitFor()
  await closePicker()
  preferences.set(remoteKey, { ...preferences.get(remoteKey), speed: 'fast' })
  revision++
  getOverride = undefined
  await page.evaluate(() => window.fixture.relayReconnected())
  await expectRemoteSpeed('fast')

  denied.set(remoteKey, 'remote fixture rejects the write')
  await choose(speed, 'End')
  await page.evaluate(sessionId => window.fixture.send(sessionId), remoteSession)
  assert.equal((await sendOutcome()).ok, false)
  await notice.filter({ hasText: 'remote fixture rejects the write' }).waitFor()
  assert.equal(remotePosts().length, 2)
  assert.equal(remotePosts()[1].expectedRevision, String(revision))
  denied.delete(remoteKey)
  await openModel()
  await panel.getByRole('button', { name: 'Discard unsaved changes' }).click()
  await choose(speed, 'End')
  await project('zr~8765dcba~magpie')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(remotePosts().length, 2, 'changing the projected Host cancels the open controls draft')
  await project(remoteProvider)

  for (const error of [{ code: 'remote-unsupported' }, 'Session not found']) {
    getOverride = () => ({ status: 404, json: { ok: false, error } })
    await page.evaluate(() => window.fixture.reset())
    await openControl(effort)
    await page.waitForFunction(() => !document.querySelector('.t3mp-status'))
    assert.equal(await panel.getByRole('alert').count(), 0)
     assert.equal(await page.locator('.t3mp-root .t3mp-speed-trigger, .t3mp-root .t3mp-window-trigger').count(), 0)
    await closePicker()
  }
  getOverride = () => ({ status: 404, json: { ok: false, error: { code: 'session-not-shared' } } })
  await trigger.click()
  await panel.getByRole('alert').filter({ hasText: 'session-not-shared' }).waitFor()
  await closePicker()
  getOverride = () => ({ status: 200, json: { ok: true, value: {} } })
  await project(remoteProvider, otherModel)
  await trigger.click()
  await page.waitForFunction(() => !document.querySelector('.t3mp-status'))
  assert.equal(await panel.getByRole('slider').count(), 0, 'an unsupported model exposes no controls')
  assert.equal(await page.locator('.t3mp-effort-trigger, [data-t3mp-speed], [data-t3mp-window]').count(), 0)
  assert.equal(remotePosts().length, 2)

  await closePicker()

  // Exercise the labeled scales with the full catalog and the Chinese locale.
  // Codex GPT-6.3 Astra's pi-ai thinkingLevelMap ends at max. Ultra is a
  // separate Codex mode and must come from an explicit model catalog entry.
  const fullCatalog = ['Low', 'Medium', 'High', 'Extra high', 'Max']
  const previousEfforts = efforts
  efforts = ['low', 'medium', 'high', 'xhigh', 'max']
  getOverride = undefined
  await page.setViewportSize({ width: 500, height: 600 })
  await page.evaluate(levels => {
    window.fixture.setLocale('zh')
    window.fixture.setEfforts('labeled', levels)
    window.fixture.render('labeled')
  }, efforts.map((id, i) => ({ id, name: fullCatalog[i] })))
  await openModel()
  await assertCompactDockMenu('speed', ['标准', '快速', '极速'])
  await assertCompactDockMenu('contextWindow', ['272K', '500K', '872K'])
  await openModel()
  await page.waitForFunction(() => document.querySelector('.t3mp-panel')?.offsetWidth >= 400)
  const inlineRows = panel.locator('.t3mp-control-row')
  const inlineEffortScale = await inlineRows.nth(0).locator('.t3mp-scale').boundingBox()
  const inlineSpeedScale = await inlineRows.nth(1).locator('.t3mp-scale').boundingBox()
  const inlineWindowScale = await inlineRows.nth(2).locator('.t3mp-scale').boundingBox()
  assert.ok(inlineEffortScale && inlineSpeedScale && inlineWindowScale)
  assert.ok(Math.abs(inlineEffortScale.x - inlineSpeedScale.x) < 0.5)
  assert.ok(Math.abs(inlineSpeedScale.x - inlineWindowScale.x) < 0.5)
  assert.ok(Math.abs(inlineEffortScale.width - inlineSpeedScale.width) < 0.5)
  assert.ok(Math.abs(inlineSpeedScale.width - inlineWindowScale.width) < 0.5)
  // This fixture has no favorites service, so budget separately for its warning.
  const overflow = await panel.locator('.t3mp-main').evaluate(node => {
    const warning = node.querySelector('.t3mp-error')
    const extra = warning ? warning.offsetHeight + parseFloat(getComputedStyle(warning).marginBlockStart)
      + parseFloat(getComputedStyle(warning).marginBlockEnd) : 0
    return node.scrollHeight - node.clientHeight - extra
  })
  assert.ok(overflow <= 0, `Standard panel overflows by ${overflow}px without the favorites warning`)
  await waitValue(speed, '快速')
  await openControl(effort)
  const controlRowFor = field => panel.locator(`.t3mp-control-row:has([data-t3mp-control="${field}"])`)
  const row = controlRowFor('effort')
  const defaultButton = page.getByRole('button', { name: '模型默认' })
  assert.equal(await defaultButton.count(), 0)
  assert.doesNotMatch(await panel.innerText(), /\d+\s*档/)
  assert.equal(await row.locator('.t3mp-track').count(), 1)
  assert.match(await row.locator('.t3mp-control-heading').innerText(), /思考强度/)
  assert.ok(await row.locator('.t3mp-level-text').evaluateAll(nodes => nodes.every(node => {
    const style = getComputedStyle(node)
    return style.whiteSpace === 'nowrap' && node.getBoundingClientRect().height <= 16
  })))
  assert.equal(await panel.locator('.t3mp-footer').count(), 0)
  assert.doesNotMatch(await panel.innerText(), /共\s*\d+\s*个模型/u)
  const effortHeading = await row.locator('.t3mp-control-heading').boundingBox()
  const effortScale = await row.locator('.t3mp-scale').boundingBox()
  assert.ok(effortHeading && effortScale)
  assert.ok(Math.abs(effortHeading.y + effortHeading.height / 2 - (effortScale.y + effortScale.height / 2)) < 4)
  const segments = panel.locator('.t3mp-segmented')
  const checkSegments = async () => {
    const bars = []
    for (const item of [speed, windowSize]) {
       await openControl(item)
       const segment = controlRowFor(item.field)
       bars.push(await segment.evaluate(node => {
        const title = node.querySelector('.t3mp-control-heading').getBoundingClientRect()
        const bar = node.querySelector('.t3mp-levels').getBoundingClientRect()
        const selected = node.querySelector('.t3mp-level[aria-pressed="true"]')
        return {
          width: bar.width, height: bar.height,
          offset: title.y + title.height / 2 - bar.y - bar.height / 2,
          radius: parseFloat(getComputedStyle(selected).borderRadius),
        }
      }))
       assert.ok(await controlRowFor(item.field).evaluate(node => node.scrollWidth <= node.clientWidth))
    }
    assert.deepEqual(bars[0], bars[1])
    assert.equal(bars[0].height, 22)
    assert.equal(bars[0].offset, 0)
    assert.ok(bars[0].radius >= 11)
  }
  await checkSegments()
   const speedScale = await controlRowFor('speed').locator('.t3mp-scale').boundingBox()
  assert.ok(speedScale)
  const writesBefore = posts().length
  for (const [item, names] of [[effort, fullCatalog], [speed, ['标准', '快速', '极速']], [windowSize, ['272K', '500K', '872K']]]) {
    await openControl(item)
    const isEffort = item === effort
     const controlRow = controlRowFor(item.field)
     const levels = controlRow.locator('.t3mp-level')
     const selected = controlRow.locator('.t3mp-level[aria-pressed="true"]')
     const track = controlRow.locator(isEffort ? '.t3mp-track' : '.t3mp-scale')
    assert.deepEqual(await levels.allTextContents(), names)
     assert.equal((await track.boundingBox()).height, isEffort ? 26 : 22)
     await levels.last().scrollIntoViewIfNeeded()
     if (isEffort) {
       await controlRow.locator('[data-t3mp-control]').focus()
       await page.keyboard.press('End')
     } else {
       await levels.last().click({ force: true })
     }
     assert.equal(await selected.textContent(), names.at(-1))
     await controlRow.scrollIntoViewIfNeeded()
     if (isEffort) {
       const endBounds = await selected.locator('.t3mp-tick').boundingBox()
       const railBounds = await track.boundingBox()
       assert.ok(endBounds && railBounds && endBounds.x >= railBounds.x - 0.5
         && endBounds.x + endBounds.width <= railBounds.x + railBounds.width + 0.5, `right endpoint tick stays inside the effort rail: ${JSON.stringify({ endBounds, railBounds })}`)
     }
    const ticks = await controlRow.locator(isEffort ? '.t3mp-tick' : '.t3mp-level').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }))
     const { x, y } = ticks[0]
     const end = ticks.at(-1).x
     const gap = ticks[1].x - x
     if (isEffort) {
       const tickGaps = ticks.slice(1).map((tick, j) => tick.x - ticks[j].x)
       const nominalGap = tickGaps[1] ?? tickGaps[0]
       assert.ok(tickGaps.slice(1, -1).every(value => Math.abs(value - nominalGap) < 0.1), 'evenly spaced interior ticks')
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, { x: x + gap * 0.3, y }), 't3mp-track')
    }
    await page.mouse.move(x + gap * 0.3, y)
    await controlRow.locator('.t3mp-level[data-target]').first().waitFor()
    assert.equal(await controlRow.locator('.t3mp-level[data-target]').textContent(), names[0])
    assert.equal(await selected.textContent(), names.at(-1), 'hover leaves the value alone')
     await page.mouse.click(x + gap * 0.3, y)
     assert.equal(await selected.textContent(), names[0])
     if (isEffort) {
       const startBounds = await selected.locator('.t3mp-tick').boundingBox()
       const railBounds = await track.boundingBox()
       assert.ok(startBounds && railBounds && startBounds.x >= railBounds.x - 0.5
         && startBounds.x + startBounds.width <= railBounds.x + railBounds.width + 0.5, 'left endpoint tick stays inside the effort rail')
     }
     await page.touchscreen.tap(x + gap * 0.7, y - (isEffort ? 9 : 13))
     assert.equal(await selected.textContent(), names[1])
     const endpoint = await (isEffort ? controlRow.locator('.t3mp-tick').last() : levels.last()).boundingBox()
     const scaleBox = await controlRow.locator('.t3mp-scale').boundingBox()
     await page.mouse.click(Math.min(endpoint.x + endpoint.width / 2, scaleBox.x + scaleBox.width - 1), endpoint.y + endpoint.height / 2)
    assert.equal(await selected.textContent(), names.at(-1))
    await page.mouse.down()
    await page.mouse.move(x, y + 20, { steps: 5 })
    assert.equal(await selected.textContent(), names[0], 'drag preview follows the captured pointer')
    await page.mouse.up()
    assert.equal(await selected.textContent(), names[0])
    await page.keyboard.press('ArrowRight')
    assert.equal(await selected.textContent(), names[1])
  }
   await openControl(effort)
   assert.equal(await page.locator('.t3mp-model-default').count(), 0)
  await page.setViewportSize({ width: 320, height: 500 })
  await page.waitForFunction(() => document.querySelector('.t3mp-panel').offsetWidth <= 296)
  await checkEffortAlignment()
  assert.ok(await row.evaluate(node => node.scrollWidth <= node.clientWidth))
  await checkSegments()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  waitPosts(writesBefore)
  // With only two speeds, the button group still spans the same column.
  getOverride = address => {
    const value = readControls(address)
    value.speed.options = ['standard', 'fast']
    return { json: { ok: true, value } }
  }
  await page.evaluate(levels => {
    window.fixture.setEfforts('two-speeds', levels)
    window.fixture.render('two-speeds', false, false, null)
  }, efforts.map((id, i) => ({ id, name: fullCatalog[i] })))
  await waitValue(speed, '快速')
  assert.deepEqual(await controlRowFor('speed').locator('.t3mp-level').allTextContents(), ['标准', '快速'])
  await checkSegments()
  await page.setViewportSize({ width: 500, height: 600 })
  await checkSegments()
  await openControl(speed)
  assert.equal(await panel.locator('.t3mp-control-row').count(), 3)
  await controlRowFor('speed').getByRole('button', { name: '标准' }).click()
  await waitValue(speed, '标准')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  waitPosts(writesBefore)
  // Fixed Host values still identify the effective budget and tier on the trigger.
  getOverride = address => {
    const value = readControls(address)
    value.speed.options = [value.speed.value]
    value.contextWindow.options = [value.contextWindow.value]
    return { json: { ok: true, value } }
  }
  await renderLocal('fixed-controls', true)
   await openModel(1)
   assert.equal(await panel.locator('[data-t3mp-control="speed"], [data-t3mp-control="contextWindow"]').count(), 0)
   assert.equal(await page.locator('.t3mp-root .t3mp-speed-trigger, .t3mp-root .t3mp-window-trigger').count(), 0)
  assert.equal(await segments.count(), 0)
  assert.equal(await row.count(), 1)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  getOverride = address => {
    const value = readControls(address)
    value.contextWindow.options = [128000, 256000, 500000, 1000000]
    return { json: { ok: true, value } }
  }
  await page.setViewportSize({ width: 320, height: 500 })
  await renderLocal('four-windows', true)
  await waitValue(windowSize, '500000 tokens')
   const windows = controlRowFor('contextWindow').locator('.t3mp-level')
  assert.deepEqual(await windows.allTextContents(), ['128K', '256K', '500K', '1M'])
  assert.ok(await windows.evaluateAll(buttons => buttons.every(button => button.scrollWidth <= button.clientWidth)))
  await windows.last().click()
  await waitValue(windowSize, '1000000 tokens')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  waitPosts(writesBefore)
  await page.setViewportSize({ width: 500, height: 600 })
  getOverride = undefined
  efforts = previousEfforts
  await page.evaluate(() => window.fixture.setLocale('en'))

   // The same session can appear twice. Each composer gets isolated dock controls.
   const docked = 'docked-session'
   const main = page.locator('[data-composer="main"]')
   const side = page.locator('[data-composer="side"]')
   await page.evaluate(id => window.fixture.render(id, false, true, undefined, 'open', [
     { composerId: 'main', locked: false }, { composerId: 'side', locked: true },
    ]), docked)
   for (const composer of [main, side]) {
      const card = composer.locator('[data-composer-card]')
      await card.locator('.t3mp-trigger').waitFor()
      assert.equal(await card.locator('.t3mp-effort-trigger').count(), 0)
    }
    assert.equal(await page.locator('.t3mp-dock .t3mp-control-trigger').count(), 4)
    await assertCompactDockMenu('speed', ['Standard', 'Fast', 'Ultrafast'], main)
    await assertCompactDockMenu('contextWindow', ['272K', '500K', '872K'], main)
    await page.setViewportSize({ width: 500, height: 154 })
    await main.locator('.t3mp-speed-trigger').click()
    const scroller = panel.locator('.t3mp-main')
    await scroller.waitFor()
    assert.ok(await scroller.evaluate(node => node.scrollHeight > node.clientHeight))
    assert.equal(await scroller.locator('.t3mp-scale').evaluate(node => getComputedStyle(node).touchAction), 'pan-y')
    await scroller.getByRole('option').last().scrollIntoViewIfNeeded()
    assert.ok(await scroller.evaluate(node => node.scrollTop > 0))
    await closePicker()
    await page.setViewportSize({ width: 500, height: 600 })

  // Confirm directly from search. Only the current model writes the settings endpoint.
  const tabSession = 'effort-shortcut'
  await page.evaluate(id => window.fixture.render(id, false, true), tabSession)
  await side.waitFor({ state: 'detached' })
  await openModel()
  await queryBox.fill(model)
  await page.keyboard.press('Tab')
  await assertPreview('high', '100%')
  const write = page.waitForResponse(response => response.request().method() === 'POST', { timeout: 3000 })
  await page.keyboard.press('Enter')
  assert.ok((await write).ok())
  assert.equal(preferences.get(key(tabSession)).reasoningEffort, 'high')
  assert.deepEqual(posts().at(-1).changes, { reasoningEffort: 'high' })
  const countBeforeSwitch = posts().length
  await openModel()
  await queryBox.fill(otherModel)
  await page.keyboard.press('Shift+Tab')
  await assertPreview('low', '0%')
  await page.keyboard.press('Enter')
  await page.waitForFunction(id => window.fixture.selectCalls.at(-1)?.sessionId === id, tabSession, { timeout: 3000 })
  assert.deepEqual(await page.evaluate(() => window.fixture.selectCalls.at(-1)),
    { sessionId: tabSession, provider, model: otherModel, reasoningEffort: 'low' })
  assert.equal(posts().length, countBeforeSwitch)
  await closePicker()

  for (const [mode, action] of [['keyboard', 'Escape'], ['mouse', 'Escape'], ['keyboard', 'Enter'], ['mouse', 'outside']]) {
    const id = `preselect-${mode}-${action}`
    await renderLocal(id, false)
    await page.addStyleTag({ content: ':root { --dsw-alias-interactive-bg-hover: rgb(225, 225, 225) }' })
    await openModel()
    await page.mouse.move(0, 0)
    const checked = panel.locator('[data-t3mp-row][aria-pressed=true]')
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.t3mp-row-selected')).backgroundColor === 'rgb(225, 225, 225)')
    assert.ok(await checked.evaluate(node => node.closest('.t3mp-row').classList.contains('t3mp-row-selected')))
    const target = rowFor(otherModel).first()
    const before = posts().length
    if (mode === 'keyboard') {
      await queryBox.focus()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowDown')
    } else {
      await target.click()
      await checked.hover()
    }
    await panel.locator('.t3mp-row-selected').filter({ has: page.locator('[data-t3mp-row]', { hasText: otherModel }) }).waitFor()
    await panel.locator('.t3mp-settings:not([aria-busy])').waitFor()
    assert.equal(await checked.count(), 1)
    assert.equal(await target.getAttribute('aria-pressed'), 'false')
    await waitValue(speed, 'Fast')
    await choose(speed, 'End')
    await choose(windowSize, 'Home')
    await choose(effort, 'End')
    assert.equal(posts().length, before)
    assert.equal(await page.evaluate(id => window.fixture.selectCalls.some(x => x.sessionId === id), id), false)
    if (action === 'outside') await closePicker()
    else await page.keyboard.press(action)
    await panel.waitFor({ state: 'hidden' })
    if (action === 'Escape') {
      await openModel()
      assert.ok(await checked.evaluate(node => node.closest('.t3mp-row').classList.contains('t3mp-row-selected')))
      await waitValue(speed, 'Fast')
      await waitValue(windowSize, '500000 tokens')
      await closePicker()
      assert.equal(posts().length, before)
      assert.equal(await page.evaluate(id => window.fixture.selectCalls.some(x => x.sessionId === id), id), false)
      continue
    }
    await page.waitForFunction(id => window.fixture.selectCalls.at(-1)?.sessionId === id, id)
    assert.equal(posts().length, before, 'do not write until the target switch succeeds')
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/magpie-session-controls'))
    await page.evaluate(id => window.fixture.releaseSelect(id), id)
    assert.ok((await saved).ok())
    assert.equal(posts().length, before + 1)
    assert.equal(posts().at(-1).model, otherModel)
    assert.deepEqual(posts().at(-1).changes, { speed: 'ultrafast', contextWindow: 272000 })
    assert.deepEqual(await page.evaluate(id => window.fixture.selectCalls.filter(x => x.sessionId === id), id),
      [{ sessionId: id, provider, model: otherModel, reasoningEffort: 'high' }])
  }

  if (process.env.T3_TEST_MAGPIE_DIR) {
    const { apply } = await import(pathToFileURL(join(process.env.T3_TEST_MAGPIE_DIR, 'lib/index.js')))
    const dataDir = await mkdtemp(join(tmpdir(), 'picker-magpie-'))
    const disposers = []
    const id = 'local-integration'
    let current = { provider, model }
    const agent = {
      id, status: 'idle', session: { id, header: {} },
      model: { current: () => current, select: next => { current = next } },
      runMaintenance: job => job(new AbortController().signal),
    }
    const routes = new Map()
    const endpoint = '/api/magpie-session-controls'
    const register = route => {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    }
    const gateway = createServer((req, res) => {
      if (req.url !== '/v1/models') return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model, reasoning: true, supported_reasoning_levels: ['low', 'medium', 'high'] }] }))
    })
    const host = request => routes.get(endpoint).fetch(request)
    const read = () => host(new Request(`${origin}${endpoint}?${new URLSearchParams({ sessionId: id, provider, model })}`))
    const configured = {
      sessionControlRoutes: [{
        provider, model,
        speed: { options: ['standard', 'fast', 'ultrafast'], default: 'fast' },
        contextWindow: { options: [272000, 500000, 872000], default: 500000 },
      }],
    }
    const start = async config => {
      let adapter
      await apply({
        on() {},
        llm: {
          registerAdapter: (_, value) => { adapter = value },
          listModels: async provider => adapter.listModels(provider),
          resolveCallConfig: async input => input,
        },
        get: key => key === 'agents' ? { get: key => key === id ? agent : undefined } : undefined,
        effect: setup => disposers.push(setup()),
        inject: (deps, setup) => {
          if (deps.includes('connection')) disposers.push(setup({ connection: { fetch: { register } } }))
        },
        logger: { info() {}, warn() {}, error() {} },
      }, { providerId: provider, dataDir, baseUrl: `http://127.0.0.1:${gateway.address().port}/v1`, apiKey: 'fixture', ...config })
      const deadline = performance.now() + 4000
      // After a restart, a disk cache can list the model before the live
      // directory confirms the revision used for an in-run edit.
      while (!adapter.listModels(provider).some(entry => entry.id === model) || !(await (await read()).json()).value?.runningEdits) {
        assert.ok(performance.now() < deadline, 'Magpie did not confirm the live model and its editing capability')
        await delay(10)
      }
    }
    const stop = async () => {
      for (const dispose of disposers.splice(0).reverse()) if (typeof dispose === 'function') await dispose()
    }
    try {
      gateway.listen(0, '127.0.0.1')
      await once(gateway, 'listening')
      await start(configured)
      const writes = []
      const revisions = []
      await page.route(`${mount}api/magpie-session-controls*`, async route => {
        const req = route.request()
        const response = await host(new Request(req.url().replace(mount, `${origin}/`), {
          method: req.method(), headers: req.headers(), body: req.postDataBuffer(),
        }))
        const json = await response.json()
        if (req.method() === 'POST') {
          writes.push(response.status)
          revisions.push(req.postDataJSON().expectedRevision)
        }
        if (!response.ok && response.status !== 409) console.error('Unexpected Magpie response', response.status, json.error)
        await route.fulfill({ status: response.status, json })
      })
      await page.evaluate(id => window.fixture.render(id), id)
      await waitValue(speed, 'Fast')
      // Submit through the same pointer paths used by the labeled controls.
      await panel.getByRole('button', { name: 'Ultrafast' }).click()
      await openControl(windowSize)
      await panel.getByRole('button', { name: '872000 tokens' }).click()
      await openControl(effort)
      await panel.locator('.t3mp-track').first().click({ position: { x: 5, y: 13 } })
      await page.evaluate(id => window.fixture.send(id), id)
      assert.equal((await sendOutcome()).ok, true)
      assert.deepEqual(writes, [200])
      assert.equal(current.reasoningEffort, 'low')
      await stop()
      await start(configured)
      const saved = (await (await read()).json()).value
      assert.equal(saved.speed.value, 'ultrafast')
      assert.equal(saved.contextWindow.value, 872000)
      await page.evaluate(() => window.fixture.reset())
      await waitValue(speed, 'Ultrafast')
      await choose(speed, 'Home')
      // A second editor changes the same session before the first submits.
      const other = await host(new Request(`${origin}${endpoint}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: id, provider, model, changes: { speed: 'fast' }, expectedRevision: saved.revision }),
      }))
      assert.equal(other.status, 200)
      const before = await counts()
      await page.evaluate(id => window.fixture.send(id), id)
      assert.equal((await sendOutcome()).ok, false)
      assert.deepEqual(writes, [200, 409])
      assert.equal(revisions[1], saved.revision, 'both editors started from the same post-reload revision')
      assert.deepEqual(await counts(), [before[0], before[1] + 1])
      assert.equal((await (await read()).json()).value.speed.value, 'fast')
      // Removing the model list must keep a catalogued effort editable during
      // the same run, even when this session has persisted optional settings.
      await stop()
      agent.status = 'running'
      await start({})
      const unlisted = (await (await read()).json()).value
      assert.equal(unlisted.runningEdits, true)
      assert.equal(unlisted.speed, undefined)
      assert.equal(unlisted.contextWindow, undefined)
      await page.evaluate(id => { window.fixture.reset(); window.fixture.render(id, true, true) }, id)
      await waitValue(effort, 'low')
        assert.equal(await page.locator('.t3mp-root .t3mp-speed-trigger, .t3mp-root .t3mp-window-trigger').count(), 0)
      assert.equal(await panel.getByRole('slider').count(), 1)
      await panel.getByRole('button', { name: 'high', exact: true }).click()
      const receipt = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname.endsWith(endpoint))
      const change = await submitControls()
      assert.deepEqual(change, { sessionId: id, provider, model, allowRunning: true,
        expectedRevision: unlisted.revision, changes: { reasoningEffort: 'high' } })
      assert.equal((await receipt).status(), 200)
       await page.waitForFunction(() => document.querySelector('.t3mp-effort-trigger')?.getAttribute('aria-label')?.includes('high'))
      assert.equal(current.reasoningEffort, 'high')
      assert.deepEqual(writes, [200, 409, 200])
    } finally {
      await stop()
      await new Promise(resolve => gateway.close(resolve))
      await rm(dataDir, { recursive: true, force: true })
    }
  }
  assert.deepEqual(pageErrors, [])
  const integration = process.env.T3_TEST_MAGPIE_DIR ? ', Magpie Host save/reload/conflict' : ''
  console.log(`T3 browser regression passed (${calls.length - posts().length} reads, ${posts().length} writes${integration})`)
} finally {
  await browser.close()
}
