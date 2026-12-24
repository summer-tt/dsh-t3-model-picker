/**
 * Check the picker's keyboard chords against the real component.
 *
 * Loads `client.js` into a jsdom page, mounts the component React hands the
 * composer, and dispatches real `KeyboardEvent`s at the window. Nothing inside
 * the plugin is mocked. Only the host surfaces it needs are stubbed: the slot
 * registry, the locale, the model directory and the remote catalog. The props
 * come from the seat's own `inject()`, so the component sees what the composer
 * gives it.
 *
 * The last section (`checkRemoteControlsDisplayCache`) drives the Zen Remote
 * seat the same way: the fake fetch answers the model-controls GET, and the
 * Host's forwarded history-authorization events (`api-session/history-owner`,
 * `history-route`, `history-unshared`) are delivered to the listeners the
 * plugin registered, in the order the real Host sends them.
 *
 * Install the development dependencies before running this script:
 *
 *   npm install
 *   node scripts/verify-shortcuts.mjs
 *   node scripts/verify-shortcuts.mjs --baseline-remote-trigger
 *
 * Exits 0 when every check passes, 1 otherwise.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const CLIENT = new URL('../client.js', import.meta.url)

let failures = 0
let checks = 0

function check(name, ok, detail = '') {
  checks += 1
  if (ok) {
    console.log(`  ok   ${name}`)
    return
  }
  failures += 1
  console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
}

function load(moduleName) {
  try {
    return require(moduleName)
  } catch {
    console.error(`${moduleName} is missing. Run: npm install`)
    process.exit(2)
  }
}

const { JSDOM } = load('jsdom')

/** A subscribable store in the shape the component's `useSnapshot` expects. */
function createStore(snapshot, extra = {}) {
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setSnapshot(next) {
      snapshot = next
      for (const listener of listeners) listener()
    },
    ...extra,
  }
}

const GROUPS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    models: [
      {
        id: 'deepseek-reasoner',
        name: 'DeepSeek Reasoner',
        reasoning: {
          defaultEffort: 'medium',
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'medium', name: 'Medium' },
            { id: 'high', name: 'High' },
          ],
        },
      },
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ],
  },
  { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
  { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'account-model', name: 'Account model' }] },
  { id: 'magpie', name: 'Magpie', models: [{ id: 'gateway-model', name: 'Gateway model' }] },
  { id: 'openai-codex', name: 'Codex Subscription', models: [{ id: 'codex-model', name: 'Codex model' }] },
  { id: 'custom', name: 'Custom Provider', models: [{ id: 'custom-model', name: 'Custom model' }] },
]

const CURRENT = { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'medium' }
const displayModelId = value => {
  const match = GROUPS.flatMap(group => group.models.map(item => ({ provider: group.id, model: item })))
    .find(({ model }) => model.name === value)
  return match === undefined ? value : `${match.provider}/${match.model.id}`
}

/** Boot a page, load the real client half, and hand back what a check needs. */
async function boot({ platform, handleHostRequest, handleControlsRequest, connection = false, clientSource, addresses = new Map(), selectChild, directoryFor }) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true })
  // jsdom does no layout, so the two measurements the component asks for come
  // back empty. Stand in for a laid-out node.
  window.Element.prototype.getClientRects = function getClientRects() { return [{ width: 40, height: 28 }] }
  window.Element.prototype.scrollIntoView = function scrollIntoView() {}

  for (const name of [
    'window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element',
    'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Event', 'CustomEvent',
    'KeyboardEvent', 'MouseEvent', 'NodeFilter', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'CSS',
  ]) {
    if (window[name] !== undefined) {
      Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true })
    }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  const React = load('react')
  const ReactDOM = load('react-dom/client')
  const { act } = React
  const h = React.createElement

  let dictionary = null
  const disposers = []
  let catalogReads = 0
  const catalog = { ok: true, value: { routableProviders: ['deepseek', 'openai'] } }
  let seat = null
  let draftPicker
  let composerScope
  const dockComponents = {}
  const openers = new Map()
  const sends = []
  const directoryCalls = []
  const hostRequests = []
  // Every listener the plugin registers, by event name, in registration order.
  // `ctx.on` and `ctx.remote.$on` share this map exactly as Cordis's event bus
  // would deliver both through the same listener chain.
  const handlers = new Map()
  const listen = (name, listener) => {
    const list = handlers.get(name) ?? []
    list.push(listener)
    handlers.set(name, list)
  }
  const emit = (name, ...args) => act(async () => {
    for (const listener of handlers.get(name) ?? []) await listener(...args)
  })
  let teamError
  const team = createStore({ enabled: false })
  const teamCalls = []
  const previousFetch = globalThis.fetch
  const apiCalls = []
  globalThis.fetch = async (url, request) => {
    if (String(url).endsWith('/_dsh/zen-remote/new-conversation')) return Response.json({ ok: true, value: {} })
    apiCalls.push({ url: String(url), method: request.method })
    if (String(url) === '/_dsh/zen-remote/client/session-host') {
      const body = JSON.parse(request.body)
      hostRequests.push(body)
      return handleHostRequest(body, request.signal)
    }
    return handleControlsRequest?.(url, request) ?? new Response('Not found', { status: 404 })
  }
  const bindings = new Map()
  // The published Connection generation. The real gateway publishes `{ id }`
  // once the browser Client is admitted; history authorization events only
  // count while a generation is published, which `acceptDisplayAuthority` checks.
  const connectionGeneration = createStore(undefined)
  const ctx = {
    effect(fn) { disposers.push(fn()) },
    on(name, listener) { listen(name, listener) },
    provide(name, service) { if (name === 't3ModelPicker') draftPicker = service.DraftPicker },
    inject(keys, setup) {
      // With `connection: true`, `inject(['connection'])` receives a scope
      // whose `connection.generation` is the published source, as the real
      // gateway publishes `{ id }` once the browser Client is admitted.
      // Without it the plugin sees a profile that has no Connection service,
      // which is how the local Session checks run (the binding is unconditional).
      const scope = connection && keys.includes('connection')
        ? { ...ctx, connection: { generation: connectionGeneration } }
        : ctx
      setup(scope)
    },
    locale: {
      ...createStore({ active: 'en' }),
      register(_ns, dicts) { dictionary = dicts.en },
      bind() { return t },
    },
    remote: {
      $on(name, listener) { listen(name, listener) },
      models: { catalog: () => { catalogReads++; return Promise.resolve(catalog) } },
      subagents: { selectModelByUser: selectChild },
      agentTeams: {
        async setEnabled(sessionId, enabled) {
          teamCalls.push({ sessionId, enabled })
          if (teamError !== undefined) return { ok: false, error: { message: teamError } }
          team.setSnapshot({ enabled })
          return { ok: true }
        },
      },
    },
    slots: {
      inject(_name, loadSeat) { return loadSeat() },
      register(options, component) {
        if (options.name === 'conversation.input.model') seat = { component, inject: options.inject }
        if (options.name === 'conversation.hero.draftComposer') composerScope = component
        if (options.name === 'conversation.composer.dock') {
          dockComponents[options.id.endsWith('.speed') ? 'speed' : 'contextWindow'] = component
        }
        return () => {}
      },
    },
    modelDirectories: {
      registerPickerOpener({ sessionId, composerId }, open) {
        const key = `${sessionId}:${composerId}`
        openers.set(key, open)
        return () => { openers.delete(key) }
      },
      directoryFor: (sessionId) => {
        directoryCalls.push(sessionId)
        if (directoryFor) return directoryFor(sessionId)
        const store = createStore(
          { status: 'ready', groups: GROUPS, current: CURRENT, failures: [], error: null },
          { load: () => Promise.resolve(), select: () => Promise.resolve({ ok: true }) },
        )
        return { store, load: store.load, select: store.select }
      },
    },
    sessions: {
      subagentAddress: id => addresses.get(id),
      binding(sessionId) {
        return bindingFor(sessionId)
      },
    },
  }

  /** One concrete Session binding, as `sessions.binding()` hands it to a composer. */
  function bindingFor(sessionId) {
    if (!bindings.has(sessionId)) bindings.set(sessionId, {
      sessionId,
      session: {
        beginSubmission: () => ({ requestId: 'fixture', abandon() {} }),
        async prompt() { sends.push(sessionId); return { ok: true } },
      },
    })
    return bindings.get(sessionId)
  }

  const loaded = []
  window.__ModuleLoader__ = { load: (definition) => { loaded.push(definition) } }
  new Function(clientSource ?? readFileSync(CLIENT, 'utf8'))()

  const definition = loaded.find(entry => entry.id === 'dsh-t3-model-picker')
  if (definition === undefined) throw new Error('client.js did not register its module')
  // Render the plugin's dialog content through a stub of the host primitives.
  const primitives = {
    Button: ({ variant, ...props }) => h('button', { type: 'button', ...props }),
    Modal: ({ open, title, tone, className, onClose, closeLabel, footer, children }) => open
      ? require('react-dom').createPortal(h('section', {
        role: 'dialog', 'aria-modal': true, 'aria-label': title, className, 'data-tone': tone,
        'data-invoker': window.document.activeElement?.className,
      }, h('button', { onClick: onClose }, closeLabel), children, footer), window.document.body)
      : null,
  }
  definition.factory(name => {
    // The 3fe2447 snapshot predates the /client export.
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client'
      || (clientSource !== undefined && name === '@deepseek-ai/dsh-client-ui-primitives')) return primitives
    return require(name)
  }).apply(ctx)

  const t = (key, params) => String(dictionary[key] ?? key).replace(
    /\{(\w+)\}/gu,
    (_, name) => String(params?.[name] ?? ''),
  )

  const container = window.document.createElement('div')
  window.document.body.appendChild(container)
  const root = ReactDOM.createRoot(container)

  const seats = new Map()
  const render = async (count, overrides = {}) => {
    const sessionId = overrides.sessionId ?? 'session-1'
    if (!seats.has(sessionId)) seats.set(sessionId, seat.inject(sessionId))
    await act(async () => {
        root.render(h('div', null, ...Array.from({ length: count }, (_, index) => h(
          composerScope,
          { key: `${sessionId}:scope:${index}` },
          h('div', { 'data-test-composer': `${sessionId}:${index}` },
            h(seat.component, {
              ...seats.get(sessionId), t, key: `${sessionId}:${index}`, sessionId,
              useSession: selector => selector({ subagent: null }),
              useSessions: selector => selector({ byId: {} }),
              useProjection: name => {
                const mode = React.useSyncExternalStore(team.subscribe, team.getSnapshot)
                return name === 'agentTeam' ? mode : { lastUsed: CURRENT }
              },
              ...overrides,
            }),
            h(dockComponents.speed, { key: 'speed' }),
            h(dockComponents.contextWindow, { key: 'contextWindow' }),
          ),
        ))))
    })
  }

  /** Dispatch a real keydown, flushed through React, and hand back the event. */
  const press = async (init, from) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    await act(async () => { (from ?? window).dispatchEvent(event) })
    return event
  }

  const click = async (node) => { await act(async () => { node.click() }) }
  const controlTrigger = field => field === 'effort' ? null
    : window.document.querySelector(`[data-t3mp-composer-control="${field}"]`)
  const showMenu = async field => {
    const trigger = field === 'models' || field === 'effort'
      ? window.document.querySelector('.t3mp-trigger')
      : controlTrigger(field) ?? window.document.querySelector('.t3mp-trigger')
    if (!trigger) throw new Error(`No ${field} trigger`)
    if (trigger.getAttribute('aria-expanded') !== 'true') await click(trigger)
  }
  const closeMenu = () => click(window.document.querySelector('.t3mp-root button[aria-expanded="true"]'))
  const clickOutside = () => act(async () => {
    window.document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
  })
  const search = () => window.document.querySelector('.t3mp-search-input')
  const typeSearch = query => act(() => {
    const input = search()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, query)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })

  return {
    window, React, act, render, press, click, search, typeSearch, t, team, teamCalls, apiCalls, openers, directoryCalls, hostRequests, sends,
    controlTrigger, showMenu, closeMenu, clickOutside,
    handlers, emit, connectionGeneration, catalogReads: () => catalogReads,
    // Hand the Session a fresh binding object, as a re-bound composer does.
    rebind: async (sessionId) => {
      bindings.delete(sessionId)
      await act(async () => {})
    },
    submit(sessionId) {
      const { session } = ctx.sessions.binding(sessionId)
      const { requestId } = session.beginSubmission()
      return session.prompt([{ type: 'text', text: 'test' }], 'queue', undefined, requestId)
    },
    reset: async () => { await emit('connection/reset') },
    // Advance the published Connection generation the way a reconnect does:
    // `undefined` withdraws it, a number publishes a fresh `{ id }`.
    connect: async (id) => { await act(async () => { connectionGeneration.setSnapshot(id === undefined ? undefined : { id }) }) },
     renderDraft: async (props) => { await act(async () => { root.render(h(draftPicker, props)) }) },
    failTeam: (message) => { teamError = message },
    panels: () => window.document.querySelectorAll('.t3mp-panel').length,
    triggers: () => window.document.querySelectorAll('.t3mp-trigger'),
    expanded: () => window.document.querySelectorAll('.t3mp-trigger[aria-expanded="true"]').length,
    unmount: async () => { await act(async () => { root.unmount() }) },
    dispose: () => {
      globalThis.fetch = previousFetch
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    },
  }
}

const MAC = { metaKey: true, shiftKey: true, code: 'KeyM', key: 'M' }
const OTHER = { ctrlKey: true, shiftKey: true, code: 'KeyM', key: 'M' }

function hasLeadingIcon(row, logo) {
  const icon = row.querySelector(`svg[data-t3mp-logo="${logo}"]`)
  const name = row.querySelector('.t3mp-row-name')
  return icon && name && (icon.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

function changeSlider(app, input, index) {
  return app.act(async () => {
    Object.getOwnPropertyDescriptor(app.window.HTMLInputElement.prototype, 'value').set.call(input, String(index))
    input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  })
}

async function main() {
  await checkModelList()

  console.log('\nmacOS, Cmd+Shift:')
  let boundControls
  const boundChanges = []
  const mac = await boot({
    platform: 'MacIntel',
    handleControlsRequest(url, request) {
      if (url.pathname !== '/api/magpie-session-controls' || boundControls === undefined) return
      if (request.method === 'POST') {
        const change = JSON.parse(request.body)
        boundChanges.push(change)
        boundControls = {
          ...boundControls,
          revision: '2',
          reasoningEffort: change.changes.reasoningEffort,
          speed: { ...boundControls.speed, value: change.changes.speed },
          contextWindow: { ...boundControls.contextWindow, value: change.changes.contextWindow },
        }
      }
      return Response.json({ ok: true, value: boundControls })
    },
  })
  await mac.render(1)

  check('the card starts closed', mac.panels() === 0)
  const triggerEffort = () => mac.controlTrigger('effort')
  check('the closed composer exposes model and effort inline', mac.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent === 'deepseek-reasoner:medium')

  const directory = createStore({ status: 'ready', groups: GROUPS, current: CURRENT, failures: [], error: null })
  await mac.render(1, { directory })
  const renderSelection = (current) => mac.act(() => {
    directory.setSnapshot({ ...directory.getSnapshot(), current })
  })
  await renderSelection({ ...CURRENT, reasoningEffort: 'high' })
  check('the visible effort updates with the session selection', mac.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent === 'deepseek-reasoner:high')
  await renderSelection({ provider: CURRENT.provider, model: CURRENT.model })
  check('the visible effort falls back to the model default', mac.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent === 'deepseek-reasoner:medium')
  await renderSelection({ provider: 'deepseek', model: 'deepseek-chat' })
  check('the trigger omits effort for a model without a reasoning ladder', mac.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent === 'deepseek-chat')
  for (const [provider, model, logo] of [
    ['magpie', 'gateway-model', 'magpie'],
    ['openai-codex', 'codex-model', 'codex'],
    ['deepseek-account', 'account-model', 'deepseek'],
    ['custom', 'custom-model', 'generic'],
  ]) {
    await renderSelection({ provider, model })
    check(`the composer shows the ${logo} icon for ${provider}`, mac.triggers()[0].querySelector(
      `svg.t3mp-trigger-glyph[data-t3mp-logo="${logo}"] > path`,
    ) !== null)
  }
  await mac.render(1)

  const opened = await mac.press(MAC)
  check('Cmd+Shift+M opens the card', mac.panels() === 1, `panels=${mac.panels()}`)
  check('the chord is consumed, not passed on to the host', opened.defaultPrevented)
  for (const [provider, logo] of [
    ['deepseek-account', 'deepseek'], ['magpie', 'magpie'],
    ['openai-codex', 'codex'], ['custom', 'generic'],
  ]) {
    const tile = mac.window.document.querySelector(`[data-t3mp-rail="${provider}"]`)
    check(`the rail shows the ${logo} icon for ${provider}`, tile?.getAttribute('aria-label')
      && tile.querySelector(`svg[data-t3mp-logo="${logo}"] > path`) && tile.textContent === '')
  }
  const catalogRows = [...mac.window.document.querySelectorAll('.t3mp-row')]
  // Returning to CURRENT leaves the previous custom model in the second recent slot.
  const logos = ['deepseek', 'generic', 'deepseek', 'openai', 'deepseek', 'magpie', 'codex']
  const names = ['DeepSeek Reasoner', 'Custom model', 'DeepSeek Chat', 'GPT-5', 'Account model', 'Gateway model', 'Codex model']
  check('the unfiltered list starts with the full catalog, original names and leading provider icons',
    catalogRows.length === names.length && catalogRows.every((row, index) => hasLeadingIcon(row, logos[index])
      && row.querySelector('.t3mp-row-name').textContent === names[index]),
    catalogRows.map(row => row.querySelector('.t3mp-row-name').textContent).join(', '))
  check('favorites no longer occupy a separate pane', mac.window.document.querySelector('[data-t3mp-rail="favorites"]') === null)
  check('the search field takes focus on open', mac.search() !== null
    && mac.window.document.activeElement === mac.search())
  await mac.typeSearch('seek chat')
  const results = [...mac.window.document.querySelectorAll('.t3mp-row-name')].map(row => row.textContent)
  check('multi-word search still filters models', results.length === 1 && results[0] === 'DeepSeek Chat')
  await mac.typeSearch('model')
  const searchRows = [...mac.window.document.querySelectorAll('.t3mp-row')]
  const expectedLogos = ['codex', 'generic', 'deepseek', 'magpie']
  check('ranked search results share one list with leading provider icons and matching jump shortcuts',
    searchRows.length === expectedLogos.length
    && searchRows.every((row, index) => row.parentElement === searchRows[0].parentElement
      && hasLeadingIcon(row, expectedLogos[index])
      && row.querySelector('.t3mp-kbd')?.textContent === `⌘${index + 1}`),
    searchRows.map(row => `${row.querySelector('.t3mp-row-name')?.textContent}/${row.querySelector('[data-t3mp-logo]')?.getAttribute('data-t3mp-logo')}/${row.querySelector('kbd')?.textContent}`).join(', '))

  // The same chord typed into the composer editor, not into the card.
  const editor = mac.window.document.createElement('textarea')
  mac.window.document.body.appendChild(editor)
  await mac.press(MAC, editor)
  check('Cmd+Shift+M closes the card again', mac.panels() === 0, `panels=${mac.panels()}`)

  // The bare Cmd+M text binding is not the chord, so it must survive.
  const bare = await mac.press({ metaKey: true, code: 'KeyM', key: 'm' }, editor)
  check('a bare Cmd+M is left to the text field', bare.defaultPrevented === false)
  check('a bare Cmd+M leaves the card closed', mac.panels() === 0, `panels=${mac.panels()}`)

  await mac.press({ code: 'KeyM', key: 'm' })
  check('a bare M does nothing', mac.panels() === 0)

  await mac.press({ metaKey: true, code: 'KeyM', key: 'm' })
  check('Cmd+M without Shift does nothing', mac.panels() === 0)

  await mac.press({ ...MAC, altKey: true })
  check('Cmd+Alt+Shift+M does nothing', mac.panels() === 0)

  await mac.press({ ...MAC, repeat: true })
  check('a held chord does not flicker the card open', mac.panels() === 0)

  await mac.press(OTHER)
  check('Ctrl+Shift+M does nothing on macOS', mac.panels() === 0)

  await mac.press({ metaKey: true, shiftKey: true, code: 'KeyN', key: 'N' })
  check('Cmd+Shift+N does nothing', mac.panels() === 0)

  // Exercise the trigger click path as well as the document-wide chord.
  await mac.click(mac.triggers()[0])
  check('clicking the trigger opens the card', mac.panels() === 1, `panels=${mac.panels()}`)
  await mac.click(mac.triggers()[0])
  check('clicking the trigger again closes it', mac.panels() === 0, `panels=${mac.panels()}`)

  await mac.press(MAC)
  check('the model list renders the shared effort row', mac.window.document.querySelector('[data-t3mp-control="effort"]') !== null)
  await mac.showMenu('effort')
  const effortRange = mac.window.document.querySelector('[data-t3mp-control="effort"]')
  check('a Host without session controls still offers native effort', effortRange?.type === 'range'
    && effortRange.getAttribute('aria-valuetext') === 'Medium' && effortRange.tabIndex === 0)
  check('the missing endpoint hides the optional controls without an error', mac.window.document.querySelectorAll('[data-t3mp-control]').length === 1
     && !mac.controlTrigger('speed') && !mac.controlTrigger('contextWindow')
    && mac.window.document.querySelector('.t3mp-panel [role="alert"]') === null)
  check('opening fetches the exact active session model', mac.apiCalls.some(call => call.method === 'GET'
    && new URL(call.url).searchParams.get('sessionId') === 'session-1'
    && new URL(call.url).searchParams.get('provider') === CURRENT.provider
    && new URL(call.url).searchParams.get('model') === CURRENT.model))
  await mac.act(() => { effortRange.focus() })
  await mac.press(MAC, effortRange)
  check('the chord closes the card from the effort slider', mac.panels() === 0, `panels=${mac.panels()}`)

  await mac.press(MAC)
  await mac.press({ key: 'Escape' }, mac.search())
  check('Escape still closes the card', mac.panels() === 0, `panels=${mac.panels()}`)

  // Two seats mounted, as two live sessions would: one keystroke, one card.
  await mac.render(2)
  const firstSeat = mac.triggers()[0]
  await mac.act(() => { firstSeat.focus() })
  await mac.press(MAC, firstSeat)
  check('two mounted seats open exactly one card', mac.panels() === 1, `panels=${mac.panels()}`)
  check('the chord prefers the focused seat', firstSeat.getAttribute('aria-expanded') === 'true')
  check('exactly one seat reports itself open', mac.expanded() === 1, `expanded=${mac.expanded()}`)
  await mac.press(MAC)
  check('the chord closes it again', mac.panels() === 0, `panels=${mac.panels()}`)

  await mac.render(1, { locked: true })
  await mac.press(MAC)
  check('a locked seat ignores the chord', mac.panels() === 0, `panels=${mac.panels()}`)
  check('a locked seat shows a disabled trigger', mac.triggers()[0]?.disabled === true)

  await mac.render(1, { available: false })
  await mac.press(MAC)
  check('an unavailable seat ignores the chord', mac.panels() === 0, `panels=${mac.panels()}`)

  await mac.render(1)
  check('the trigger tooltip advertises ⌘⇧M on macOS', mac.triggers()[0].title.endsWith('⌘⇧M'), mac.triggers()[0].title)

  await renderSelection({ provider: 'deepseek', model: 'deepseek-chat' })
  await mac.render(1, { directory })
  await mac.press(MAC)
  const teamSwitch = () => mac.window.document.querySelector('.t3mp-team-switch')
  check('a model without effort still offers Team in a root session', teamSwitch()?.checked === false
    && !mac.controlTrigger('effort') && mac.window.document.querySelector('[data-t3mp-control="effort"]') === null)
  await mac.click(teamSwitch())
  check('enabling targets the current session', mac.teamCalls[0]?.sessionId === 'session-1'
    && mac.teamCalls[0]?.enabled === true)
  check('the switch shows the saved Team projection', teamSwitch()?.checked === true)
  await mac.press(MAC)
  await mac.press(MAC)
  check('reopening the menu shows Team already enabled', teamSwitch()?.checked === true)

  mac.window.confirm = () => { throw new Error('Browser confirmation must not be used') }
  const dialog = () => mac.window.document.querySelector('.t3mp-disable-dialog')
  const action = (label) => [...dialog().querySelectorAll('button')].find(button => button.textContent === label)
  await mac.click(teamSwitch())
  check('disabling opens the application warning dialog after closing the picker', mac.panels() === 0
    && dialog()?.dataset.tone === 'warning' && dialog()?.dataset.invoker === 't3mp-trigger')
  check('the dialog asks the host to focus Cancel first', action('Cancel')?.hasAttribute('data-modal-autofocus'))
  await mac.press(MAC)
  check('the model shortcut does not reopen the picker over the confirmation', mac.panels() === 0 && dialog() !== null)
  await mac.click(action('Cancel'))
  check('cancelling leaves Team enabled', dialog() === null
    && mac.teamCalls.length === 1 && mac.team.getSnapshot().enabled)

  await mac.press(MAC)
  await mac.click(teamSwitch())
  mac.failTeam('Team write refused')
  await mac.click(action('Disable'))
  check('a failed confirmation stays open with an error and can be retried', mac.team.getSnapshot().enabled
    && dialog()?.querySelector('[role="alert"]')?.textContent.includes('Team write refused')
    && action('Disable')?.disabled === false)
  mac.failTeam(undefined)
  await mac.click(action('Disable'))
  check('confirming disable saves the change for the same session and closes the dialog', dialog() === null
    && mac.teamCalls[2]?.sessionId === 'session-1' && mac.teamCalls[2]?.enabled === false
    && !mac.team.getSnapshot().enabled)

  await mac.press(MAC)
  mac.failTeam('Team write refused')
  await mac.click(teamSwitch())
  check('failed writes report the error without changing the saved mode', teamSwitch()?.checked === false
    && mac.window.document.querySelector('.t3mp-toast')?.textContent.includes('Team write refused'))
  await mac.render(1, { directory, useSessions: selector => selector({ byId: { 'session-1': { origin: 'subagent' } } }) })
  check('listed subagents do not expose the Team switch', teamSwitch() === null)

  boundControls = {
    batch: true, revision: '1', reasoningEffort: 'medium', efforts: ['low', 'medium', 'high'],
    speed: { options: ['standard', 'fast', 'ultrafast'], value: 'fast' },
    contextWindow: { options: [272000, 500000], value: 500000 },
  }
  await mac.render(1, { sessionId: 'session-with-controls' })
  await mac.press(MAC)
  const boundSlider = field => mac.window.document.querySelector(`[data-t3mp-control="${field}"]`)
  const boundInput = async (field, index) => {
    await mac.showMenu(field)
    await changeSlider(mac, boundSlider(field), index)
  }
  const tab = await mac.press({ key: 'Tab' }, mac.search())
  check('Tab previews higher effort on the slider only', tab.defaultPrevented
    && !mac.window.document.querySelector('.t3mp-row-active .t3mp-badge')
    && boundSlider('effort')?.getAttribute('aria-valuetext') === 'High' && boundChanges.length === 0)
  await mac.showMenu('models')
  const backTab = await mac.press({ key: 'Tab', shiftKey: true }, mac.search())
  check('reverse Tab lowers the preview and leaves dock controls available', backTab.defaultPrevented
    && !mac.window.document.querySelector('.t3mp-row-active .t3mp-badge')
    && boundSlider('effort')?.getAttribute('aria-valuetext') === 'Medium'
    && mac.controlTrigger('speed') && mac.controlTrigger('contextWindow'))
  await mac.showMenu('speed')
  check('the model picker displays confirmed speed and context window',
    boundSlider('speed')?.getAttribute('aria-valuetext') === 'Fast'
    && boundSlider('contextWindow') === null
    && boundSlider('effort') === null && mac.panels() === 1
    && mac.controlTrigger('contextWindow') && mac.controlTrigger('speed'))
  await boundInput('speed', 2)
  await mac.press({ key: 'Escape' }, boundSlider('speed'))
  check('Escape closes the model picker and returns focus to the speed dock trigger', !mac.panels()
    && mac.window.document.activeElement === mac.controlTrigger('speed'))
  await mac.showMenu('speed')
  check('Escape still discards bound edits', boundChanges.length === 0
    && boundSlider('speed')?.getAttribute('aria-valuetext') === 'Fast')
  await boundInput('speed', 2)
  await boundInput('contextWindow', 0)
  await boundInput('effort', 0)
  check('bound edits stay local while the card is open', boundChanges.length === 0)
  await mac.press(MAC)
  check('toggling the picker by keyboard cancels all edits', !mac.panels() && !boundChanges.length)
  await mac.showMenu('models')
  await boundInput('speed', 2)
  await boundInput('contextWindow', 0)
  await boundInput('effort', 0)
  await mac.press({ key: 'Enter', code: 'Enter' }, boundSlider('effort'))
  const [saved] = boundChanges
  check('Enter saves one revisioned batch for the exact bound session', boundChanges.length === 1
    && saved?.sessionId === 'session-with-controls' && saved.provider === CURRENT.provider && saved.model === CURRENT.model
    && saved.expectedRevision === '1' && saved.changes.reasoningEffort === 'low'
    && saved.changes.speed === 'ultrafast' && saved.changes.contextWindow === 272000)
    check('bound model label updates after confirmation', mac.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent.endsWith(':low'))

  await mac.unmount()
  await mac.press(MAC)
  check('an unmounted seat releases the chord', mac.panels() === 0, `panels=${mac.panels()}`)
  mac.dispose()

  console.log('\nWindows and Linux, Ctrl+Shift:')
  const pc = await boot({ platform: 'Win32' })
  await pc.render(1)
  check('the tooltip advertises Ctrl+Shift+M off macOS', pc.triggers()[0].title.endsWith('Ctrl+Shift+M'), pc.triggers()[0].title)
  await pc.press(MAC)
  check('Cmd+Shift+M does nothing off macOS', pc.panels() === 0, `panels=${pc.panels()}`)
  await pc.press(OTHER)
  check('Ctrl+Shift+M opens the card', pc.panels() === 1, `panels=${pc.panels()}`)
  await pc.press(OTHER)
  check('Ctrl+Shift+M closes the card', pc.panels() === 0, `panels=${pc.panels()}`)

  // A layout where M is not the letter m, such as Dvorak or a non-Latin one.
  await pc.press({ ctrlKey: true, shiftKey: true, code: 'KeyM', key: 'ь' })
  check('the chord follows the physical key, not the layout', pc.panels() === 1, `panels=${pc.panels()}`)

  await pc.closeMenu()
  const visit = async (sessionId, composerId) => {
    await pc.render(1, { sessionId, composerId })
    await pc.showMenu('models')
    return pc.window.document.querySelector('[data-t3mp-rail][aria-pressed="true"]')?.dataset.t3mpRail
  }
  await visit('first', 'main')
  await pc.click(pc.window.document.querySelector('[data-t3mp-rail="openai"]'))
  await pc.closeMenu()
  check('another composer on the same session starts unfiltered', await visit('first', 'side') === '')
  await pc.closeMenu()
  check('another session using the same composer starts unfiltered', await visit('second', 'main') === '')
  await pc.closeMenu()
  check('returning to the same session and composer restores only its own filter', await visit('first', 'main') === 'openai'
    && pc.window.document.querySelectorAll('.t3mp-row').length === 1 && pc.window.document.querySelector('.t3mp-row-name').textContent === 'GPT-5')

  await pc.unmount()
  pc.dispose()

  await checkSessionRouting()
  await checkRunningEfforts()
  await checkHostScopedPickers()
  await checkRemoteControlsDisplayCache()
  await checkRemoteTriggerPresentation()
}

/** Exercise the shared picker without reaching into its storage or sort helpers. */
async function checkModelList() {
  console.log('\nModel list, provider filters and raw IDs:')
  const app = await boot({ platform: 'Win32' })
  const { document, navigator } = app.window
  const copied = []
  Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) { copied.push(value) } } })
  const groups = [
    { id: 'magpie', name: 'Magpie', models: [
      { id: 'codex/sol:2026', name: 'Codex/Sol', contextWindow: 500000 },
      { id: 'shared', name: 'Gateway' },
      { id: 'm-3', name: 'Nova' },
      { id: 'm-4', name: 'Astra' },
    ] },
    { id: 'openai-codex', name: 'Codex', models: [
      { id: 'sol-native', name: 'Codex/Sol', contextWindow: 1000000 },
      { id: 'shared', name: 'Native' },
      { id: 'o-3', name: 'Reader' },
      { id: 'o-4', name: 'Mini' },
    ] },
    GROUPS[0],
  ]
  const catalog = { groups, failures: [], default: CURRENT, routableProviders: groups.map(group => group.id) }
  const selections = []
  const stars = []
  const props = {
    hostId: '1234abcd', catalog, selection: null,
    favorites: [{ provider: 'openai-codex', model: 'o-3' }, { provider: 'magpie', model: 'm-3' }],
    setFavorite: intent => stars.push(intent), onSelect: selection => selections.push(selection),
  }
  const rows = () => [...document.querySelectorAll('.t3mp-row')]
  const name = row => row.querySelector('.t3mp-row-name').textContent
  const named = label => rows().find(row => name(row) === label)
  const order = () => rows().map(name).join(', ')
  const rail = id => document.querySelector(`[data-t3mp-rail="${id}"]`)
  const providers = () => [...document.querySelectorAll('[data-t3mp-rail]')]
    .map(node => node.dataset.t3mpRail).filter(Boolean)
  const toggle = () => app.click(app.triggers()[0])
  const copy = { key: 'c', code: 'KeyC', altKey: true }
  const initial = 'DeepSeek Reasoner, Nova, Reader, Codex/Sol, Gateway, Astra, Codex/Sol, Native, Mini, DeepSeek Chat'
  const starred = 'DeepSeek Reasoner, Nova, Native, Reader, Codex/Sol, Gateway, Astra, Codex/Sol, Mini, DeepSeek Chat'
  try {
    await app.renderDraft({ ...props, favorites: [] })
    await toggle()
    check('before favorites arrive the current model leads the full catalog',
      order() === 'DeepSeek Reasoner, Codex/Sol, Gateway, Nova, Astra, Codex/Sol, Native, Reader, Mini, DeepSeek Chat')
    await app.renderDraft(props)
    check('the current model precedes favorites and other models in catalog order, including repeated names and IDs',
      order() === initial && rows()[0].querySelector('[data-t3mp-row]')?.getAttribute('aria-pressed') === 'true'
      && rail('')?.getAttribute('aria-pressed') === 'true' && providers().join() === catalog.routableProviders.join(), order())
    check('the first nine visible models have matching Ctrl+number shortcuts', rows().length === 10
      && rows().every((row, index) => row.querySelector('.t3mp-kbd')?.textContent === (index < 9 ? `Ctrl+${index + 1}` : undefined)))
    const panel = document.querySelector('.t3mp-panel')
    await app.press({ key: 'Control', ctrlKey: true }, app.search())
    check('holding Ctrl reveals the shortcut labels', panel.dataset.showKeys === 'true')
    await app.act(() => app.window.dispatchEvent(new app.window.KeyboardEvent('keyup', { key: 'Control' })))
    check('releasing Ctrl hides the shortcut labels', !panel.hasAttribute('data-show-keys'))
    const originalProviders = providers()
    await app.click(rail('deepseek'))
    check('filtering changes the list immediately without moving the provider buttons',
      order() === 'DeepSeek Reasoner, DeepSeek Chat' && providers().join() === originalProviders.join()
      && rail('deepseek').getAttribute('aria-pressed') === 'true' && selections.length === 0)
    await app.typeSearch('2026')
    check('a raw ID outside the current provider is searchable without changing its display name',
      order() === 'Codex/Sol' && hasLeadingIcon(rows()[0], 'magpie'))
    await app.typeSearch('sol')
    const matches = rows()
    const idOf = row => hasLeadingIcon(row, 'magpie') ? 'magpie/codex/sol:2026' : 'openai-codex/sol-native'
    check('identical names from different providers retain distinct icons and copy actions',
      order() === 'Codex/Sol, Codex/Sol' && matches.some(row => hasLeadingIcon(row, 'magpie'))
      && matches.some(row => hasLeadingIcon(row, 'codex')) && matches.every(row =>
        row.querySelector('button.t3mp-copy')?.getAttribute('aria-label')?.includes(idOf(row))
        && row.querySelector('.t3mp-capacity')?.textContent === (hasLeadingIcon(row, 'magpie') ? '500K' : '1M')))
    for (const row of matches) await app.click(row.querySelector('.t3mp-copy'))
    check('copy clicks write complete provider/model IDs without selecting, favoriting or closing',
      copied.length === 2 && matches.every((row, index) => copied[index] === idOf(row))
      && !selections.length && !stars.length && app.panels() === 1 && app.search().value === 'sol', JSON.stringify(copied))
    await app.press({ key: 'ArrowDown' }, app.search())
    const event = await app.press(copy, app.search())
    check('Alt+C copies the keyboard highlight, leaving the selection and search alone',
      event.defaultPrevented && copied.length === 3 && copied.at(-1) === idOf(matches[1])
      && !selections.length && !stars.length && app.search().value === 'sol')
    for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }]) {
      const ignored = await app.press({ ...copy, ...extra }, app.search())
      check(`Alt+C ignores ${Object.keys(extra)[0]}`, !ignored.defaultPrevented && copied.length === 3)
    }
    await app.typeSearch('no-such-id')
    await app.press(copy, app.search())
    check('an empty result cannot copy an old highlight or the selected model', !rows().length && copied.length === 3)
    await app.click(document.querySelector(`[aria-label="${app.t('search.clear')}"]`))
    check('clearing search restores the filter, including leading icons and shortcut numbering',
      order() === 'DeepSeek Reasoner, DeepSeek Chat' && app.search().value === '' && document.activeElement === app.search()
      && rows().every((row, index) => hasLeadingIcon(row, 'deepseek')
        && row.querySelector('.t3mp-kbd')?.textContent === `Ctrl+${index + 1}`))
    await toggle()
    await app.press(copy)
    check('a closed picker does not copy anything', copied.length === 3)
    await toggle()
    check('reopening restores the last filter and moves its button to the front', providers()[0] === 'deepseek'
      && rail('deepseek').getAttribute('aria-pressed') === 'true' && order() === 'DeepSeek Reasoner, DeepSeek Chat')
    await app.click(rail('deepseek'))
    check('pressing the active provider returns to all sources', order() === initial, order())
    await app.press({ key: 'ArrowRight', altKey: true }, app.search())
    check('Alt+Right wraps from all providers to the first routable button',
      order() === 'DeepSeek Reasoner, DeepSeek Chat' && rail('deepseek').getAttribute('aria-pressed') === 'true')
    await app.press({ key: 'ArrowLeft', altKey: true }, app.search())
    check('Alt+Left restores the full list without selecting anything', order() === initial && !selections.length)
    await app.click(named('Native').querySelector('.t3mp-star'))
    check('a star addresses the exact provider even if another model shares the same ID', stars.length === 1
      && stars[0].provider === 'openai-codex' && stars[0].model === 'shared' && stars[0].favorite && !selections.length)
    props.favorites = [...props.favorites, { provider: 'openai-codex', model: 'shared' }]
    await app.renderDraft(props)
    check('a confirmed star changes in place without moving rows during this visit', order() === initial
      && named('Native').querySelector('.t3mp-star').getAttribute('aria-pressed') === 'true'
      && named('Gateway').querySelector('.t3mp-star').getAttribute('aria-pressed') === 'false')
    await toggle()
    await toggle()
    check('reopening applies the changed favorite order', order() === starred, order())
    const jump = await app.press({ ctrlKey: true, key: '9', code: 'Digit9' }, app.search())
    check('Ctrl+9 only previews the ninth visible model', jump.defaultPrevented && !selections.length && app.panels() === 1)
    await app.press({ key: 'Escape', code: 'Escape' }, app.search())
    check('Escape cancels a numeric shortcut', !selections.length && !app.panels())
    await toggle()
    await app.press({ ctrlKey: true, key: '9', code: 'Digit9' }, app.search())
    await app.press({ key: 'Enter', code: 'Enter' }, app.search())
    check('Enter confirms the ninth model', selections.length === 1
      && selections[0].provider === 'openai-codex' && selections[0].model === 'o-4' && !app.panels())
    await toggle()
    for (const label of ['Native', 'Gateway']) {
      await app.renderDraft({ ...props, selection: selections.at(-1) })
      await app.click(named(label).querySelector('[data-t3mp-row]'))
      await toggle()
      await toggle()
    }
    const selected = { ...props, selection: selections.at(-1) }
    await app.renderDraft(selected)
    check('only two recent selections lead the list, with no duplicate favorites or merged cross-provider IDs',
      order() === 'Gateway, Native, Nova, Reader, Codex/Sol, Astra, Codex/Sol, Mini, DeepSeek Reasoner, DeepSeek Chat'
      && rows().every((row, index) => !!row.querySelector('.t3mp-clock') === (index < 2)), order())
    await app.click(rail('openai-codex'))
    await toggle()
    await app.renderDraft({ ...props, hostId: '8765dcba' })
    await toggle()
    check('another Host inherits neither recent choices nor a provider filter', order() === starred, order())
    await app.renderDraft({ ...selected, catalog: null })
    await toggle()
    await app.renderDraft(selected)
    check('the original Host recovers its filter even if the catalog loads after opening',
      rail('openai-codex').getAttribute('aria-pressed') === 'true' && rows().length === 4 && rows().every(row => hasLeadingIcon(row, 'codex')))
    await toggle()
    const restricted = { ...catalog, routableProviders: ['magpie', 'deepseek'] }
    await app.renderDraft({ ...selected, catalog: restricted })
    await toggle()
    check('an unroutable remembered provider falls back to all sources', rail('')?.getAttribute('aria-pressed') === 'true'
      && rows().length === 10 && rows().some(row => hasLeadingIcon(row, 'deepseek')) && rail('openai-codex')?.disabled
      && named('Native').querySelector('[data-t3mp-row]').disabled)
    await toggle()
    await app.renderDraft(selected)
    await toggle()
    await app.click(rail(''))
    await app.click(rail('openai-codex'))
    check('the restored provider can be selected again', rail('openai-codex').getAttribute('aria-pressed') === 'true')
    await toggle()
    await app.renderDraft({ ...selected, catalog: { ...restricted, groups: [groups[0], groups[2]] } })
    await toggle()
    check('a missing remembered provider falls back to all remaining sources', !rail('openai-codex') && rail('')?.getAttribute('aria-pressed') === 'true' && rows().length === 6
      && rows().some(row => hasLeadingIcon(row, 'magpie')) && rows().some(row => hasLeadingIcon(row, 'deepseek')))
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard denied') }
    let fallback
    document.execCommand = command => {
      const field = document.querySelector('textarea')
      fallback = field?.value.slice(field.selectionStart, field.selectionEnd)
      return command === 'copy'
    }
    await app.click(named('Codex/Sol').querySelector('.t3mp-copy'))
    check('a denied clipboard falls back to the complete provider/model ID, removes the temporary field and restores focus',
      fallback === 'magpie/codex/sol:2026' && !document.querySelector('textarea') && document.activeElement === app.search())
    document.execCommand = () => false
    await app.click(named('Codex/Sol').querySelector('.t3mp-copy'))
    check('copy failure reports an error without changing the chosen model or closing',
      document.querySelector('.t3mp-panel')?.textContent.includes(app.t('model.copyFailed'))
      && !document.querySelector('textarea') && selections.length === 3 && app.panels() === 1)
  } finally {
    await app.unmount()
    app.dispose()
  }
}

async function checkSessionRouting() {
  const remoteId = 'zr~1234abcd~child'
  const addresses = new Map(['child', 'one-shot', 'unknown', remoteId].map(id => [id, {
    mode: id.endsWith('child') ? 'continuable' : id, childSessionId: id, parentSessionId: 'root',
  }]))
  const defaultModel = { ...CURRENT }
  const directories = new Map()
  const localCalls = []
  const childCalls = []
  const controlWrites = []
  let forgedReceipt = false
  let controlsError
  let native = false
  let runningEdits = true
  const directoryFor = id => {
    if (!directories.has(id)) {
      const store = createStore({ status: 'ready', groups: GROUPS, current: defaultModel, failures: [], error: null })
      directories.set(id, { store, load: async () => {}, async select(selection) {
        localCalls.push({ id, selection })
        store.setSnapshot({ ...store.getSnapshot(), current: selection })
        return { ok: true }
      } })
    }
    return directories.get(id)
  }
  const app = await boot({
    platform: 'Win32', addresses, directoryFor,
    selectChild: async (request, signal) => {
      childCalls.push({ request, signal })
      if (forgedReceipt) return { ok: true, value: { selected: { ...request, provider: 'zr~8765dcba~deepseek' } } }
      return { ok: true, value: { selected: request } }
    },
    handleControlsRequest(url, request) {
      if (request.method === 'POST') controlWrites.push(JSON.parse(request.body))
      if (controlsError) return Response.json({ ok: false, error: controlsError.error }, { status: controlsError.status })
      if (native) return Response.json({ ok: true, value: {} })
      return Response.json({ ok: true, value: {
        batch: true, runningEdits, revision: '1', reasoningEffort: 'medium', efforts: ['low', 'medium', 'high'],
        speed: { options: ['standard', 'fast'], value: 'fast' },
      } })
    },
    handleHostRequest: request => Response.json({ ok: true, value: request.operation === 'modelCatalog'
      ? { groups: [GROUPS[0]], failures: [], default: CURRENT, routableProviders: ['deepseek'] }
      : { favorites: [] } }),
  })
  const query = selector => app.window.document.querySelector(selector)
  const row = name => [...app.window.document.querySelectorAll('.t3mp-row')].find(node =>
    node.querySelector('.t3mp-row-name')?.textContent === name)
  const pick = async name => {
    await app.click(row(name).querySelector('[data-t3mp-row]'))
    await app.clickOutside()
    await app.showMenu('models')
  }
  const open = async (sessionId, props = {}) => {
    await app.render(1, { sessionId, composerId: 'composer', ...props })
    await app.act(async () => {
      check(`the ${sessionId} picker opens through its /model registration`, app.openers.get(`${sessionId}:composer`)?.())
    })
  }
  try {
    const other = directoryFor('B')
    await open('A')
    const reads = app.catalogReads()
    check('the new models catalog supplies local availability', reads > 0)
    await app.emit('llm/models-updated')
    check('model refresh invalidates availability', app.catalogReads() > reads)
    const team = query('.t3mp-team-switch')
    const description = app.window.document.getElementById(team.getAttribute('aria-describedby'))
    check('the Team switch explains the cost to mouse and screen reader users without toggling it',
      team.closest('[title]')?.title.includes('token') && description?.textContent.includes('token') && app.teamCalls.length === 0)
    await pick('DeepSeek Chat')
    check('switching A leaves B and the global default alone', localCalls.length === 1 && localCalls[0].id === 'A'
      && directoryFor('A').store.getSnapshot().current.model === 'deepseek-chat'
      && other.store.getSnapshot().current.model === CURRENT.model && defaultModel.model === CURRENT.model)
    const runningChild = { useSession: selector => selector({ running: true }), guard: { register: () => undefined } }
    await open('child', runningChild)
    check('continuable children can select but cannot edit root team settings', !query('.t3mp-team'))
    const effort = () => query('[data-t3mp-control="effort"]')
    await app.showMenu('effort')
    await changeSlider(app, effort(), 0)
    await app.clickOutside()
    check('local child effort uses the child directory even on a batch-capable provider',
      localCalls.at(-1)?.id === 'child' && localCalls.at(-1).selection.reasoningEffort === 'low'
       && query('.t3mp-trigger-label')?.textContent.endsWith(':low') && controlWrites.length === 0)
    await app.showMenu('models')
    await pick('DeepSeek Chat')
    check('the local child selects on its own directory', localCalls.at(-1)?.id === 'child')
    for (const id of ['one-shot', 'unknown']) {
      await app.render(1, { sessionId: id, composerId: 'composer' })
      check(`${id} children have no trigger or opener`, app.triggers().length === 0 && !app.openers.has(`${id}:composer`))
    }
    const projection = { next: { ...CURRENT, provider: 'zr~1234abcd~deepseek' } }
    await open(remoteId, { ...runningChild, useProjection: () => projection })
    await app.showMenu('effort')
    await changeSlider(app, effort(), 0)
    await app.clickOutside()
    check('remote child effort uses selectModelByUser with no Magpie selection write',
      childCalls[0]?.request.reasoningEffort === 'low' && controlWrites.length === 0
       && query('.t3mp-trigger-label')?.textContent.endsWith(':low'))
    forgedReceipt = true
    await app.showMenu('models')
    await pick('DeepSeek Chat')
    check('a receipt from another Host cannot change a child selection',
       query('.t3mp-trigger-label').textContent === 'deepseek-reasoner:low')
    check('an unconfirmed remote selection never enters recent models', row('DeepSeek Reasoner').querySelector('.t3mp-clock')
      && !row('DeepSeek Chat').querySelector('.t3mp-clock'))
    forgedReceipt = false
    await pick('DeepSeek Chat')
    const rpc = childCalls.at(-1)
    check('remote children route their virtual id and virtual provider through the subagent RPC',
       childCalls.length === 3 && query('.t3mp-trigger-label').textContent === 'deepseek-chat'
      && rpc?.request.childSessionId === remoteId && rpc.request.provider === 'zr~1234abcd~deepseek'
      && rpc.request.model === 'deepseek-chat' && rpc.signal instanceof AbortSignal
      && !app.hostRequests.some(request => request.operation.startsWith('select')))
    check('local and remote child switches do not affect other Sessions', localCalls.length === 3
      && other.store.getSnapshot().current === defaultModel && defaultModel.model === CURRENT.model)

    // Only the subagent selection RPC can restore an idle, nonresident child.
    const inactive = { status: 404, error: 'Session is not active' }
    const coldId = 'cold-child'
    addresses.set(coldId, { mode: 'continuable', childSessionId: coldId, parentSessionId: 'root' })
    controlsError = inactive
    await open(coldId, runningChild)
    await app.showMenu('effort')
    await changeSlider(app, effort(), 0)
    check('an inactive running child cannot change effort', effort()?.getAttribute('aria-disabled') === 'true' && localCalls.length === 3)
    await app.render(1, { sessionId: coldId, composerId: 'composer' })
    await changeSlider(app, effort(), 0)
    await app.clickOutside()
    await app.showMenu('models')
    check('an idle inactive child changes effort through its own directory', localCalls.length === 4
      && localCalls.at(-1).id === coldId && localCalls.at(-1).selection.reasoningEffort === 'low' && !controlWrites.length)
    const localCount = localCalls.length
    for (const [status, error] of [[403, 'Forbidden'], [404, 'Not found'], [503, 'Unavailable']]) {
      controlsError = { status, error }
      await app.emit('llm/models-updated')
      await changeSlider(app, effort(), 2)
      check(`an idle child cannot reuse the inactive response after ${status}`, effort()?.getAttribute('aria-disabled') === 'true'
        && localCalls.length === localCount && !controlWrites.length)
    }
    controlsError = { status: 404, error: 'Session not found' }
    await open(remoteId, { useProjection: () => projection })
    await app.showMenu('effort')
    await changeSlider(app, effort(), 2)
    check('a missing remote session cannot be restored as an inactive child', effort()?.getAttribute('aria-disabled') === 'true'
      && childCalls.length === 3 && !controlWrites.length)
    controlsError = inactive
    await app.emit('llm/models-updated')
    await changeSlider(app, effort(), 2)
    await app.clickOutside()
    await app.showMenu('models')
    check('a remote idle inactive child uses the subagent RPC', childCalls.length === 4
      && childCalls.at(-1).request.childSessionId === remoteId && childCalls.at(-1).request.reasoningEffort === 'high'
      && !controlWrites.length)

    controlsError = undefined
    for (const [id, props] of [[coldId, runningChild], [remoteId, { ...runningChild, useProjection: () => projection }]]) {
      native = false
      runningEdits = undefined
      await open(id, props)
      await app.showMenu('effort')
      const before = localCalls.length + childCalls.length
      for (const permission of [undefined, false, true, false]) {
        runningEdits = permission
        await app.emit('llm/models-updated')
        if (permission) {
          check(`${id} explicit batch permission enables the child RPC without a prompt guard`, effort() && effort().getAttribute('aria-disabled') !== 'true')
        } else {
          await changeSlider(app, effort(), id === coldId ? 2 : 0)
          check(`${id} batch with runningEdits=${permission} blocks the child RPC`, effort()?.getAttribute('aria-disabled') === 'true'
            && localCalls.length + childCalls.length === before && !controlWrites.length)
        }
      }
      native = true
      await app.emit('llm/models-updated')
      await changeSlider(app, effort(), id === coldId ? 2 : 0)
      await app.clickOutside()
      await app.showMenu('models')
      check(`${id} native route still permits child selection`, localCalls.length + childCalls.length === before + 1 && !controlWrites.length)
    }
  } finally {
    await app.unmount()
    app.dispose()
  }
}

async function checkRunningEfforts() {
  console.log('\nRunning session reasoning controls:')
  const local = []
  const writes = []
  let reply = () => Response.json({ ok: true, value: {} })
  const groups = [GROUPS[0]]
  const remoteId = 'zr~1234abcd~native'
  const projection = { next: { ...CURRENT, provider: 'zr~1234abcd~deepseek' } }
  const running = { useSession: selector => selector({ running: true, openState: 'open' }) }
  const remote = { ...running, sessionId: remoteId, useProjection: () => projection }
  const directory = createStore({ status: 'ready', groups, current: CURRENT, failures: [], error: null })
  const app = await boot({
    platform: 'Win32', connection: true,
    directoryFor: id => ({
      store: directory, load: async () => {},
      async select(selection) {
        local.push({ id, selection })
        directory.setSnapshot({ ...directory.getSnapshot(), current: selection })
        return { ok: true }
      },
    }),
    handleControlsRequest(url, request) {
      if (request.method === 'POST') writes.push(JSON.parse(request.body))
      return reply(request)
    },
    handleHostRequest(request) {
      const value = request.operation === 'modelCatalog'
        ? { groups, failures: [], default: CURRENT, routableProviders: ['deepseek'] }
        : request.operation === 'getFavorites' ? { favorites: [] } : { selected: request }
      return Response.json({ ok: true, value })
    },
  })
  const query = selector => app.window.document.querySelector(selector)
  const effort = () => query('[data-t3mp-control="effort"]')
  const disabled = () => effort()?.getAttribute('aria-disabled') === 'true'
  const remoteCalls = () => app.hostRequests.filter(request => request.operation.startsWith('select'))
  const open = async props => {
    await app.render(1, props)
    await app.showMenu(app.controlTrigger('effort') ? 'effort' : 'models')
  }
  const close = app.closeMenu
  const view = value => { reply = () => Response.json({ ok: true, value }) }
  const batch = { batch: true, revision: '1', reasoningEffort: 'medium' }
  try {
    await app.connect(1)
    await open(running)
    await changeSlider(app, effort(), 0)
    check('native local effort stays a draft until close', local.length === 0 && !disabled())
    await close()
    check('native local effort uses the current directory during a run', local.length === 1
      && local[0].id === 'session-1' && local[0].selection.provider === 'deepseek'
      && local[0].selection.reasoningEffort === 'low' && !writes.length)
    reply = () => new Response('Missing endpoint', { status: 404 })
    await open({ ...running, sessionId: 'no-extension' })
    await changeSlider(app, effort(), 2)
    await close()
    check('a native-only host needs no Magpie controls endpoint', local.length === 2
      && local[1].id === 'no-extension' && local[1].selection.reasoningEffort === 'high')
    view({})
    await open(remote)
    await changeSlider(app, effort(), 0)
    await app.clickOutside()
    await app.showMenu('models')
    const [selected] = remoteCalls()
    check('running Zen effort uses the original provider and remote session-local RPC', selected?.operation === 'selectSessionModel'
      && selected.provider === 'deepseek' && selected.model === CURRENT.model && selected.reasoningEffort === 'low'
      && selected.sessionId === remoteId && local.length === 2 && !writes.length)
    for (const [status, code] of [[403, 'not-shared'], [503, 'remote-offline'], [404, 'session-not-shared']]) {
      reply = () => Response.json({ ok: false, error: { code } }, { status })
      await app.emit('llm/models-updated')
      await changeSlider(app, effort(), 2)
      check(`remote ${code} cannot fall back to a native write`, disabled() && remoteCalls().length === 1
        && query('.t3mp-panel [role="alert"]') !== null)
    }
    await close()
    view({})
    await open(running)
    await changeSlider(app, effort(), 0)
    view(batch)
    await app.emit('llm/models-updated')
    check('a newly claimed batch route locks the old native draft', disabled())
    await close()
    view({ ...batch, runningEdits: true })
    await open({ ...running, sessionId: 'revoked' })
    await changeSlider(app, effort(), 0)
    check('a running effort-only batch accepts a draft', !disabled() && effort()?.getAttribute('aria-valuetext') === 'Low')
     check('an unsaved draft does not add a save or cancel hint row', !/Close to save/.test(query('.t3mp-status')?.textContent ?? ''))
    view({ ...batch, runningEdits: false })
    await app.emit('llm/models-updated')
    check('withdrawing runningEdits disables a previously open batch', disabled() && /idle/.test(query('.t3mp-warning[role="status"]')?.textContent))
    let result
    await app.act(async () => { result = await app.submit('revoked') })
    check('revoked edits block a prompt instead of silently sending with the previous effort', !result.ok && !app.sends.length)
    await open({ ...running, sessionId: 'revoked' })
    const buttons = query('.t3mp-unsaved')?.querySelectorAll('button')
    check('revoked draft can be discarded but cannot be reapplied', buttons?.length === 2 && buttons[0].disabled && !buttons[1].disabled)
    await app.click(buttons[1])
    await app.act(async () => { result = await app.submit('revoked') })
    check('discarding allows a send with the confirmed effort', result.ok && app.sends.length === 1 && !writes.length)
    for (const [id, read] of [
      ['stale', () => Response.json({ ok: true, value: batch })],
      ['legacy', () => Response.json({ ok: true, value: { efforts: ['low', 'medium', 'high'] } })],
      ['denied', () => Response.json({ ok: false, error: 'Forbidden' }, { status: 403 })],
      ['offline', () => Response.json({ ok: false, error: 'Unavailable' }, { status: 503 })],
      ['inactive', () => Response.json({ ok: false, error: 'Session is not active' }, { status: 404 })],
    ]) {
      reply = read
      await open({ ...running, sessionId: id })
      await changeSlider(app, effort(), 0)
      check(`local ${id} controls stay locked with an explanation`, disabled()
        && !!query('.t3mp-warning[role="status"], .t3mp-status[role="status"], .t3mp-panel [role="alert"]'))
      await close()
    }
    for (const efforts of [[], ['unsupported']]) {
      view({ ...batch, runningEdits: true, efforts })
      await open({ ...running, sessionId: `no-effort-${efforts.length}` })
      check('no compatible effort hides both the slider and the reset action', !effort() && !query('.t3mp-model-default')
        && !query('.t3mp-trigger-effort'))
      await close()
    }
    view({})
    for (const [id, models] of [['removed-model', []], ['removed-effort', [
      { ...groups[0].models[0], reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ]]]) {
      // Starting a run can leave both edit permissions and the binding intact.
      // Closing the draft must nevertheless revalidate its original target.
      await open({ sessionId: id })
      await changeSlider(app, effort(), 0)
      await app.render(1, { ...running, sessionId: id })
      await app.act(() => directory.setSnapshot({ ...directory.getSnapshot(), groups: [{ ...groups[0], models }] }))
      // The active menu can lose its trigger when the underlying model disappears.
      await app.clickOutside()
      check(`native draft not applied after ${id}`, app.panels() === 0 && local.length === 2)
      await app.act(() => directory.setSnapshot({ ...directory.getSnapshot(), groups }))
      await open({ ...running, sessionId: id })
      check(`draft can be restored after the ${id} returns`, query('.t3mp-unsaved button')?.disabled === false)
      await close()
    }
    await open({ ...running, sessionId: 'disconnected' })
    await changeSlider(app, effort(), 0)
    await app.connect(undefined)
    if (app.panels()) await close()
    check('denials, inactive sessions, stale drafts and disconnection sent no selections or control updates',
      local.length === 2 && remoteCalls().length === 1 && !writes.length)

    await app.connect(2)
    for (const sessionId of ['still-running', 'finished']) {
      const selections = local.length
      const sends = app.sends.length
      const props = { ...running, sessionId }
      await app.act(() => directory.setSnapshot({ ...directory.getSnapshot(), current: CURRENT }))
      await open(props)
      await changeSlider(app, effort(), 0)
      let finish
      reply = () => new Promise(resolve => { finish = resolve })
      await app.emit('llm/models-updated')
      check(`${sessionId} refresh disables the edited effort`, disabled() && typeof finish === 'function')
      if (sessionId === 'finished') {
        props.useSession = selector => selector({ running: false, openState: 'open' })
        await app.render(1, props)
      }
      await close()
      check(`${sessionId} close during a refresh does not select the draft`, local.length === selections && !writes.length)
      reply = () => Response.json({ ok: false, error: 'Forbidden' }, { status: 403 })
      await app.act(async () => { finish(reply()) })
      check(`${sessionId} still receives the denial after close`, !!query('[data-t3mp-controls-error]'))
      await app.act(async () => { result = await app.submit(sessionId) })
      check(`${sessionId} failed draft blocks submission`, !result.ok && app.sends.length === sends && local.length === selections)
      await open(props)
      const restore = () => query('.t3mp-unsaved button')
      check(`${sessionId} denied draft survives but cannot be restored`, restore()?.disabled === true)
      view({})
      await app.emit('llm/models-updated')
      check(`${sessionId} fresh confirmation enables explicit restore`, restore()?.disabled === false)
      if (restore()) await app.click(restore())
      await app.act(async () => { result = await app.submit(sessionId) })
      check(`${sessionId} restored draft applies once and releases the submission`, result.ok && app.sends.length === sends + 1
        && local.length === selections + 1 && local.at(-1).selection.reasoningEffort === 'low' && !writes.length)
    }

    // A second client changes effort on the same model, first with this
    // picker closed, then while a local effort draft is open.
    const sessionId = 'another-editor'
    let reads = 0
    let host = { ...batch, runningEdits: true }
    reply = request => {
      if (request.method === 'POST') return Response.json({ ok: false, error: 'Conflict' }, { status: 409 })
      reads++
      return Response.json({ ok: true, value: host })
    }
    const project = reasoningEffort => app.act(() => directory.setSnapshot({ ...directory.getSnapshot(), current: { ...CURRENT, reasoningEffort } }))
    await project('medium')
    await app.render(1, { ...running, sessionId })
    const label = () => query('.t3mp-trigger')?.getAttribute('aria-label')
    const initialReads = reads
    host = { ...host, revision: '2', reasoningEffort: 'high' }
    await project('high')
     check('a closed local picker refreshes the same model after an external effort change', label()?.includes('High') && reads === initialReads + 1)
    await project('high')
    check('repeating the same projection does not cause another read', reads === initialReads + 1)
    await open({ ...running, sessionId })
    await changeSlider(app, effort(), 0)
    host = { ...host, revision: '3', reasoningEffort: 'medium' }
    await project('medium')
     check('an external change updates the trigger without replacing an open draft', label()?.includes('Medium') && effort()?.getAttribute('aria-valuetext') === 'Low')
    const beforeSend = app.sends.length
    await app.act(async () => { result = await app.submit(sessionId) })
    check('the draft retains its original revision and a conflict blocks sending', !result.ok && app.sends.length === beforeSend
      && writes.length === 1 && writes[0].expectedRevision === '2' && writes[0].changes.reasoningEffort === 'low')
    await open({ ...running, sessionId })
     check('the conflicting draft is recoverable and the trigger keeps the confirmed effort', label()?.includes('Medium')
      && query('.t3mp-unsaved button')?.disabled === false)
  } finally {
    await app.unmount()
    app.dispose()
  }
}

async function checkHostScopedPickers() {
  console.log('\nSession Host and draft picker:')
  const hostId = '1234abcd'
  const sessionId = `zr~${hostId}~session-remote`
  const composerId = 'composer-1'
  const first = { provider: 'deepseek', model: CURRENT.model, reasoningEffort: 'medium' }
  const next = { provider: 'deepseek', model: 'deepseek-chat' }
  const remoteGroups = [{ ...GROUPS[0], name: 'Remote DeepSeek' }]
  const catalog = { groups: remoteGroups, failures: [], default: { ...first, reasoningEffort: 'high' }, routableProviders: ['deepseek'] }
  const localGroups = [...GROUPS, { id: `zr~${hostId}~deepseek`, name: 'Virtual group', models: GROUPS[0].models }]
  let favorites = [first]
  let offline = false
  let blockSelect
  let activeSelect
  const app = await boot({
    platform: 'Win32',
    async handleHostRequest(request, signal) {
      if (offline) return Response.json({ ok: false, error: { code: 'remote-offline' } }, { status: 503 })
      if (request.operation === 'modelCatalog') return Response.json({ ok: true, value: catalog })
      if (request.operation === 'getFavorites') return Response.json({ ok: true, value: { favorites } })
      if (request.operation === 'setFavorite') {
        favorites = request.favorite ? [request] : []
        return Response.json({ ok: true, value: { favorites } })
      }
      activeSelect = signal
      if (blockSelect) await blockSelect.promise
      return Response.json({ ok: true, value: { selected: request } })
    },
  })
  const query = selector => app.window.document.querySelector(selector)
  const row = model => [...app.window.document.querySelectorAll('.t3mp-row')].find(node =>
    node.querySelector('.t3mp-row-name')?.textContent === model)
  const pick = async model => {
    await app.click(row(model).querySelector('[data-t3mp-row]'))
    await app.clickOutside()
    await app.showMenu('models')
  }
  const trigger = () => displayModelId(app.triggers()[0].querySelector('.t3mp-trigger-label')?.textContent)
  const projection = createStore({ next: null, lastUsed: null })
  const props = {
    sessionId, composerId,
    useProjection: () => app.React.useSyncExternalStore(projection.subscribe, projection.getSnapshot),
  }
  const openerKey = `${sessionId}:${composerId}`
  const open = () => app.act(async () => {
    check('the Session /model callback accepts the visible composer', app.openers.get(openerKey)?.())
  })

  try {
    await app.render(1, { directory: createStore({ status: 'ready', groups: localGroups, current: CURRENT, failures: [], error: null }) })
    await app.click(app.triggers()[0])
    check('the local picker filters the virtual group while keeping the local default',
       query('[data-t3mp-rail^="zr~"]') === null && trigger() === 'deepseek-reasoner:medium')
    const beforeRemote = app.apiCalls.length
    await app.render(1, props)
    check('a blank remote Session shows its own catalog default, including its explicit effort',
       trigger() === 'deepseek-reasoner:high')
    await open()
    check('the remote list has only the original provider and target favorites',
      query('[data-t3mp-rail="deepseek"]')?.getAttribute('aria-label') === 'deepseek' && query('[data-t3mp-rail="openai"]') === null
        && row('DeepSeek Reasoner')?.querySelector('.t3mp-star')?.getAttribute('aria-pressed') === 'true'
        && row('DeepSeek Chat')?.querySelector('.t3mp-star')?.getAttribute('aria-pressed') === 'false')
    const favoriteProvider = row('DeepSeek Reasoner')?.querySelector('.t3mp-row-provider')
    check('the favorite shows its provider as an accessible icon before the model name',
      favoriteProvider?.getAttribute('title') === 'deepseek' && favoriteProvider.getAttribute('aria-label') === 'deepseek'
      && hasLeadingIcon(row('DeepSeek Reasoner'), 'deepseek') && favoriteProvider.textContent === '')
    await open()
    check('calling /model twice keeps the card open and focuses search', app.panels() === 1
      && app.window.document.activeElement === app.search())
    await app.click(row('DeepSeek Reasoner').querySelector('.t3mp-star'))
    const matches = (operation, fields) => app.hostRequests.some(request => request.operation === operation
      && request.sessionId === sessionId && Object.entries(fields).every(([key, value]) => request[key] === value))
    check('star toggles use the remote Session and original provider', matches('setFavorite', {
      provider: first.provider, model: first.model, favorite: false,
    }))
    await app.click(query('[data-t3mp-rail="deepseek"]'))
    blockSelect = Promise.withResolvers()
    await pick('DeepSeek Chat')
    check('model selection uses the remote Session and original provider', matches('selectSessionModel', next))
    let send
    await app.act(async () => { send = app.submit(sessionId) })
    check('a prompt waits for remote model selection before sending', app.sends.length === 0)
    await app.act(async () => { blockSelect.resolve(); await send })
    blockSelect = undefined
    check('a confirmed selection releases the prompt and updates the trigger', app.sends[0] === sessionId
       && trigger() === 'deepseek-chat')
    await open()
    await app.act(() => projection.setSnapshot({ next: { ...first, provider: `zr~${hostId}~deepseek`, reasoningEffort: 'high' } }))
      check('same-Host projected selection decodes without changing the projection', trigger() === 'deepseek-reasoner:high'
      && projection.getSnapshot().next.provider === `zr~${hostId}~deepseek`)
    blockSelect = Promise.withResolvers()
    await app.showMenu('effort')
    const effort = query('[data-t3mp-control="effort"]')
    await app.act(async () => {
      effort.focus()
      Object.getOwnPropertyDescriptor(app.window.HTMLInputElement.prototype, 'value').set.call(effort, '0')
      effort.dispatchEvent(new app.window.Event('input', { bubbles: true }))
    })
    check('remote effort waits for confirmation', app.window.document.activeElement === effort
      && !matches('selectSessionModel', { provider: first.provider, model: first.model, reasoningEffort: 'low' }))
    await app.clickOutside()
    check('remote effort confirms on outside click', !app.panels()
      && matches('selectSessionModel', { provider: first.provider, model: first.model, reasoningEffort: 'low' }))
    await app.act(() => { blockSelect.resolve() })
    blockSelect = undefined
    await app.showMenu('models')
    await app.act(() => projection.setSnapshot({ next: { ...first, provider: 'zr~8765dcba~deepseek' } }))
    check('another Host’s projected provider is ignored', trigger() === 'Select model')
    check('a remote Session never uses the local directory or Magpie API',
      app.directoryCalls.every(id => id !== sessionId) && !app.apiCalls.slice(beforeRemote).some(call => call.url.includes('magpie-session-controls')))

    blockSelect = Promise.withResolvers()
    await app.showMenu('models')
    await pick('DeepSeek Chat')
    await app.act(async () => { send = app.submit(sessionId) })
    offline = true
    await app.reset()
    check('a connection reset aborts the outstanding remote selection', activeSelect?.aborted === true)
    check('a prompt waiting on an interrupted selection never reaches the remote Session',
      (await send).ok === false && app.sends.length === 1)
    await open()
    await app.act(() => { blockSelect.resolve() })
    check('an offline Host shows errors without loading catalog or favorites from this Host',
      query('.t3mp-panel')?.textContent.includes('remote-offline') && query('[data-t3mp-rail="deepseek"]') === null
        && trigger() !== 'deepseek-chat')

    const openerRef = { current: null }
    const choices = []
    const stars = []
    const draft = { hostId, catalog: { ...catalog, default: first }, selection: null, openerRef, onSelect: value => choices.push(value),
      favorites: [], setFavorite: value => stars.push(value) }
    const boundCalls = () => app.apiCalls.filter(call => !call.url.includes('zen-remote/new-conversation')).length
    const beforeDraft = boundCalls()
    await app.renderDraft({ ...draft, catalog: null })
    await app.act(async () => { openerRef.current() })
    await app.renderDraft(draft)
    check('a fresh draft opened before loading defaults to all providers when the catalog arrives',
      query('[data-t3mp-rail=""]')?.getAttribute('aria-pressed') === 'true'
      && query('[data-t3mp-rail="deepseek"]')?.getAttribute('aria-pressed') === 'false')
    check('DraftPicker opens the same panel and displays its Host default',
      trigger() === 'deepseek-reasoner:medium' && row('DeepSeek Chat') !== undefined)
    await app.click(row('DeepSeek Chat').querySelector('.t3mp-star'))
    check('DraftPicker forwards a scoped favorite intent', stars[0]?.provider === 'deepseek'
      && stars[0]?.model === next.model && stars[0]?.favorite === true)
    await pick('DeepSeek Chat')
    check('DraftPicker returns the raw model choice and keeps the shared card open',
      choices[0]?.provider === 'deepseek' && choices[0]?.model === next.model && app.panels() === 1
        && boundCalls() === beforeDraft)
    await app.renderDraft({ ...draft, selection: { ...first, reasoningEffort: 'high' } })
    await app.act(async () => { openerRef.current() })
    await pick('DeepSeek Reasoner')
    check('reselecting the draft model preserves its edited reasoning effort', choices.at(-1)?.reasoningEffort === 'high')

    const slider = field => query(`[data-t3mp-control="${field}"]`)
    const sliderValue = field => slider(field)?.getAttribute('aria-valuetext')
    const controlEdits = []
    const beforeControls = [boundCalls(), app.directoryCalls.length, app.sends.length]
    const withControls = {
      ...draft,
      modelControls: {
        speed: { options: ['standard', 'fast', 'ultrafast'], value: 'fast' },
        contextWindow: { options: [272000, 500000], value: 500000 },
        efforts: ['low', 'medium'],
      },
      onSelectModelControl: (...args) => controlEdits.push(args),
    }
    const setSlider = async (field, index) => {
      await app.showMenu(field)
      await changeSlider(app, slider(field), index)
    }
    const readDraftControls = async () => {
      const values = {}
      for (const field of ['effort', 'speed', 'contextWindow']) {
        await app.showMenu(field)
        values[field] = sliderValue(field)
      }
      return values
    }
    await app.act(async () => { openerRef.current() })
    await app.showMenu('effort')
    check('older Zen still shows draft effort without speed or context window',
      sliderValue('effort') === 'High' && !app.controlTrigger('speed') && !app.controlTrigger('contextWindow'))
    await app.renderDraft(withControls)
    const effortLevels = slider('effort')?.max
    const defaults = await readDraftControls()
    check('the draft default uses the shared model-picker sliders without composer docks',
      defaults.effort === 'Medium' && effortLevels === '1' && defaults.speed === 'Fast' && defaults.contextWindow === '500000 tokens'
      && !app.controlTrigger('speed') && !app.controlTrigger('contextWindow'))
    await setSlider('speed', 2)
    await setSlider('contextWindow', 0)
    await setSlider('effort', 0)
    check('draft controls wait for confirmation', app.panels() === 1 && !controlEdits.length)
    await app.clickOutside()
    check('draft controls confirm together', app.panels() === 0
      && JSON.stringify(controlEdits) === JSON.stringify([['speed', 'ultrafast'], ['contextWindow', 272000]])
      && choices.at(-1)?.reasoningEffort === 'low' && choices.at(-1)?.model === first.model)
    await app.renderDraft({ ...withControls, selection: choices.at(-1),
      modelControlSelection: { speed: 'ultrafast', contextWindow: 272000 } })
    const staged = await readDraftControls()
    check('controlled values refresh the shared sliders while the draft has no composer dock triggers',
      staged.speed === 'Ultrafast' && staged.contextWindow === '272000 tokens'
      && staged.effort === 'Low' && !app.controlTrigger('speed') && !app.controlTrigger('contextWindow'))
    await app.press({ key: 'Escape', code: 'Escape' }, slider('contextWindow'))
    check('Escape restores focus to the model trigger', !app.panels()
      && app.window.document.activeElement === app.triggers()[0])
    await app.act(async () => { openerRef.current() })
    const reopened = await readDraftControls()
    check('Escape closes the draft card and reopening preserves parent-staged controls',
      app.panels() === 1 && reopened.speed === 'Ultrafast' && reopened.contextWindow === '272000 tokens'
      && controlEdits.length === 2)
    await app.renderDraft({ ...withControls, modelControlSelection: { speed: 'retired', contextWindow: 999 },
      onSelectModelControl: undefined })
    for (const [field, expected] of [['speed', 'Fast'], ['contextWindow', '500000 tokens']]) {
      await app.showMenu(field)
      check(`invalid staged ${field} falls back to its default and stays read-only without callbacks`,
        sliderValue(field) === expected && slider(field)?.getAttribute('aria-disabled') === 'true')
    }
    await setSlider('speed', 2)
    const noDefault = {
      ...catalog,
      groups: remoteGroups.map(group => ({ ...group, models: group.models.map(model => model.id === first.model
        ? { ...model, reasoning: { efforts: model.reasoning.efforts } } : model) })),
    }
    await app.renderDraft({ ...withControls, catalog: noDefault, selection: { ...first, reasoningEffort: 'low' } })
    await setSlider('effort', 0)
    check('draft effort uses one of the six slider levels without a model-default button',
      choices.at(-1)?.model === first.model && choices.at(-1)?.reasoningEffort === 'low'
      && query('.t3mp-model-default') === null)
    await app.renderDraft({ ...withControls, modelControls: {
      speed: { options: ['fast'], value: 'fast' }, contextWindow: { options: [500000], value: 500000 },
    } })
    for (const [field, value] of [['speed', 'Fast'], ['contextWindow', '500000 tokens']]) {
      await app.showMenu(field)
      check(`fixed draft ${field} has no redundant one-option control`, slider(field) === null)
    }
    await app.renderDraft({ ...withControls, modelControlSelection: { speed: 'standard' } })
    check('standard speed is visible in the model picker without a composer trigger', !app.controlTrigger('speed')
      && slider('speed')?.getAttribute('aria-valuetext') === 'Standard')
    await app.showMenu('effort')
    check('fixed draft settings do not hide effort options', !!slider('effort'))
    await app.renderDraft({ ...draft, modelControls: { efforts: [] } })
    check('an empty draft effort allowlist hides both the row and the trigger effort',
      slider('effort') === null && !app.controlTrigger('effort'))
    await app.showMenu('models')
    await pick('DeepSeek Chat')
    await app.renderDraft({ ...draft, selection: choices.at(-1), modelControls: { efforts: [] },
      modelControlSelection: { speed: 'ultrafast', contextWindow: 272000 } })
    await app.act(async () => { openerRef.current() })
    check('the unsupported draft model has no slider rows or trigger indicators',
      trigger() === 'deepseek-chat' && query('[data-t3mp-control]') === null
      && query('.t3mp-control-trigger, [data-t3mp-speed], [data-t3mp-window], .t3mp-trigger-effort') === null)
    check('draft edits and model changes make no bound API, directory, or prompt calls',
      controlEdits.length === 2 && [boundCalls(), app.directoryCalls.length, app.sends.length]
        .every((count, index) => count === beforeControls[index]))
    await app.renderDraft({ ...draft, hostId: '8765dcba', catalog: null })
    check('changing Host discards the previously open draft card', app.panels() === 0 && trigger() === 'Loading models…')
    await app.unmount()
    check('closing the draft panel releases both opener handles', openerRef.current === null && app.openers.size === 0)
  } finally {
    app.dispose()
  }
}

/**
 * Remote controls display cache (Zen Remote Sessions).
 *
 * The seat keeps the latest confirmed `contextWindow` and `speed` per remote
 * Session in page memory, keyed by the owner epoch and route epoch the Host
 * announced. The trigger restores those values at once, before the projection
 * and catalog reload. The live binding GET still owns every capability,
 * revision and write; the cache never renders a slider row and never writes.
 *
 * Authority arrives the way the real Host delivers it: the gateway publishes
 * Connection generation `{ id }`, then the event stream forwards
 * `api-session/history-owner`, `history-route` and `history-unshared` to
 * the listeners the plugin registered on `ctx.remote.$on`.
 */
async function checkRemoteControlsDisplayCache() {
  console.log('\nRemote controls display cache:')
  const hostId = '1234abcd'
  const sessionA = `zr~${hostId}~session-a`
  const sessionB = `zr~${hostId}~session-b`
  const remoteProvider = `zr~${hostId}~deepseek`
  const reasoner = { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'medium' }
  const chat = { provider: 'deepseek', model: 'deepseek-chat' }
  const catalog = { groups: [{ ...GROUPS[0], name: 'Remote DeepSeek' }], failures: [], default: reasoner, routableProviders: ['deepseek'] }
  const controlsPath = '_dsh/zen-remote/model-controls'
  const SPEED = { options: ['standard', 'fast', 'ultrafast'] }
  const WINDOW = { options: [272000, 500000] }
  /** Build one valid batch controls document; an omitted field is `undefined`. */
  const doc = (speed, contextWindow, revision = '1') => ({
    batch: true, revision, reasoningEffort: 'medium', efforts: ['low', 'medium', 'high'],
    ...(speed === undefined ? {} : { speed: { ...SPEED, value: speed } }),
    ...(contextWindow === undefined ? {} : { contextWindow: { ...WINDOW, value: contextWindow } }),
  })
  /** The backend's confirmed controls, per remote Session and model (the
   *  address a GET names). Reasoner and chat on one Session answer differently. */
  const addressKey = ({ sessionId, model }) => `${sessionId}\u0000${model}`
  const server = new Map([
    [addressKey({ sessionId: sessionA, model: reasoner.model }), doc('fast', 500000)],
    [addressKey({ sessionId: sessionA, model: chat.model }), doc('ultrafast', 272000, '7')],
    [addressKey({ sessionId: sessionB, model: chat.model }), doc('ultrafast', 272000, '7')],
  ])
  /** The next GET stays pending until the test releases it. */
  let heldRead
  /** The next GET answers with this HTTP failure instead of a document. */
  let failure
  const reads = []
  const writes = []
  const app = await boot({
    platform: 'Win32',
    connection: true,
    async handleHostRequest(request) {
      return Response.json({ ok: true, value: request.operation === 'modelCatalog' ? catalog : { favorites: [] } })
    },
    async handleControlsRequest(url, request) {
      if (!new URL(url, 'http://localhost/').pathname.endsWith(controlsPath)) return new Response('Not found', { status: 404 })
      if (request.method !== 'GET') {
        writes.push(JSON.parse(request.body))
        return Response.json({ ok: false, error: 'fixture refuses writes' }, { status: 500 })
      }
      const address = Object.fromEntries(new URL(url, 'http://localhost/').searchParams)
      reads.push(address)
      if (failure !== undefined) {
        const reply = failure
        failure = undefined
        return Response.json(reply.body, { status: reply.status })
      }
      if (heldRead !== undefined) await heldRead.promise
      return Response.json({ ok: true, value: server.get(addressKey(address)) })
    },
  })
  const query = selector => app.window.document.querySelector(selector)
  const trigger = () => app.triggers()[0]
  const controlText = field => query(field === 'speed' ? '.t3mp-speed-trigger' : '.t3mp-window-trigger')?.textContent ?? null
  const windowValue = value => value === null ? null
    : value.endsWith('M') ? String(Number.parseInt(value, 10) * 1000000)
      : value.endsWith('K') ? String(Number.parseInt(value, 10) * 1000) : value
  const shown = () => ({
    label: trigger()?.querySelector('.t3mp-trigger-label')?.textContent,
    window: windowValue(controlText('contextWindow')),
    speed: controlText('speed')?.toLowerCase() ?? null,
  })
  const readsFor = sessionId => reads.filter(read => read.sessionId === sessionId).length
  const sliders = async () => {
    await app.showMenu('models')
    const values = []
    for (const node of app.window.document.querySelectorAll('[data-t3mp-control]')) {
      values.push(`${node.dataset.t3mpControl}=${node.getAttribute('aria-valuetext')}${node.getAttribute('aria-disabled') === 'true' ? ' (disabled)' : ''}`)
    }
    return values
  }
  /** Let every pending fetch, promise and effect settle before asserting. */
  const settle = async () => {
    for (let index = 0; index < 6; index++) await app.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  const owner = ownerEpoch => app.emit('api-session/history-owner', { ownerEpoch, supportsHistoryWindowStart: true })
  const route = (routeEpoch, available = true) => app.emit('api-session/history-route', { serverId: hostId, routeEpoch, available })
  const refresh = async () => { await app.emit('llm/adapters-updated'); await settle() }
  /** Publish a new confirmed document for one address, then refresh the picker. */
  const serve = (sessionId, model, document) => { server.set(addressKey({ sessionId, model }), document); return refresh() }
  const projections = new Map()
  const storeFor = (sessionId) => {
    if (!projections.has(sessionId)) projections.set(sessionId, createStore(undefined))
    return projections.get(sessionId)
  }
  /** Publish the Session's model projection; `undefined` is "history not loaded yet". */
  const project = async (sessionId, selection) => {
    const next = selection === undefined ? undefined : { next: { ...selection, provider: remoteProvider }, lastUsed: null }
    await app.act(async () => { storeFor(sessionId).setSnapshot(next) })
    await settle()
  }
  const mount = async (sessionId) => {
    const projection = storeFor(sessionId)
    await app.render(1, {
      sessionId, composerId: `composer-${sessionId}`,
      useProjection: name => (name === 'agentTeam' ? { enabled: false }
        : app.React.useSyncExternalStore(projection.subscribe, projection.getSnapshot)),
    })
    await settle()
  }
  const open = async () => { await app.click(trigger()); await settle() }
  const close = async () => { await app.closeMenu(); await settle() }
  const isShown = label => {
    const state = shown()
    const expected = displayModelId(label).split('/').at(-1)
    const actual = state.label?.replace(/:(?:low|medium|high|max|standard|fast|ultrafast)$/u, '')
    return actual === expected
  }
  const detail = () => JSON.stringify(shown())

  try {
    await app.connect(1)
    await owner('peer-1')

    // ---- Cold open --------------------------------------------------------
    await mount(sessionA)
    check('a cold open with no projection shows no model and reads nothing', isShown('Select model', null, null) && reads.length === 0)
    await open()
    check('a cold open without a route grant renders no control rows and no error',
      app.panels() === 1 && query('.t3mp-control-trigger, [data-t3mp-control]') === null && query('.t3mp-panel [role="alert"]') === null)
    await close()
    check('opening cold did not read or write', reads.length === 0 && writes.length === 0)

    // ---- Projection + route -> one live read ----------------------------
    await route('epoch-1')
    await project(sessionA, reasoner)
    check('the projection names the model and the binding reads its controls once',
      isShown('DeepSeek Reasoner', '500000', 'fast') && readsFor(sessionA) === 1
      && reads[0].provider === remoteProvider && reads[0].model === reasoner.model)
    check('the read is the same-origin bridge GET and nothing is persisted',
      app.apiCalls.at(-1).method === 'GET' && app.apiCalls.at(-1).url.includes(controlsPath)
      && app.window.localStorage.length === 0 && app.window.sessionStorage.length === 0)
    await open()
    check('a bound picker shows the live slider rows', JSON.stringify(await sliders()) === JSON.stringify([
      'effort=Medium', 'speed=Fast', 'contextWindow=500000 tokens',
    ]))
    await close()

    // ---- Trigger-only fallback (projection undefined) --------------------
    // Opening the bound picker issued its warm refresh; dropping the
    // projection afterwards must not add a read.
    const readsBeforeUnload = readsFor(sessionA)
    await project(sessionA, undefined)
    check('without a projection the trigger restores the last confirmed model and values',
      isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    for (const field of ['speed', 'contextWindow']) {
      check(`the composer has no visible ${field} trigger`, app.controlTrigger(field) === null)
    }
    check('the fallback reads nothing', readsFor(sessionA) === readsBeforeUnload)
    await open()
    check('the fallback renders no rows, no loading status, no error and writes nothing',
      app.panels() === 1 && query('[data-t3mp-control]') === null && query('.t3mp-status') === null
      && query('.t3mp-panel [role="alert"]') === null && writes.length === 0)
    await close()

    // ---- A -> B -> A with a changed binding ------------------------------
    await mount(sessionB)
    await project(sessionB, chat)
    check('Session B reads its own controls', isShown('DeepSeek Chat', '272000', 'ultrafast') && readsFor(sessionB) === 1, detail())
    const readsA = readsFor(sessionA)
    const readsB = readsFor(sessionB)
    await app.rebind(sessionA)
    await project(sessionA, undefined)
    await mount(sessionA)
    check('A restores its own values at once under a new binding, without a read',
      isShown('DeepSeek Reasoner', '500000', 'fast') && readsFor(sessionA) === readsA && readsFor(sessionB) === readsB, detail())
    check('the restored trigger carries no slider rows while closed', app.panels() === 0)
    await project(sessionA, reasoner)
    check('the background GET runs once the actual model is known again', readsFor(sessionA) === readsA + 1
      && isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    // ---- The cache follows fresh confirmed answers ----------------------
    await serve(sessionA, reasoner.model, doc('ultrafast', 272000, '2'))
    check('a changed confirmed value updates the trigger', isShown('DeepSeek Reasoner', '272000', 'ultrafast'))
    await project(sessionA, undefined)
    check('the fallback keeps the latest confirmed value', isShown('DeepSeek Reasoner', '272000', 'ultrafast'))

    await project(sessionA, reasoner)
    await serve(sessionA, reasoner.model, doc(undefined, 272000, '3'))
    check('a fresh answer without speed drops speed from the trigger', isShown('DeepSeek Reasoner', '272000', null), detail())
    await project(sessionA, undefined)
    check('the fallback clears the missing field per field', isShown('DeepSeek Reasoner', '272000', null), detail())

    await project(sessionA, reasoner)
    await serve(sessionA, reasoner.model, doc(undefined, undefined, '4'))
    check('an answer without window or speed clears both', isShown('DeepSeek Reasoner', null, null), detail())
    await project(sessionA, undefined)
    check('the empty answer also deletes the fallback model entry', isShown('Select model', null, null), detail())

    // ---- Late reads cannot repopulate an old session or model ----------
    await project(sessionA, reasoner)
    await serve(sessionA, reasoner.model, doc('fast', 500000, '5'))
    await project(sessionA, undefined)
    check('the refilled cache restores again', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    // Hold the read for chat and drop the projection again: the fallback must
    // still name reasoner, and chat's pending answer must not relabel it.
    heldRead = Promise.withResolvers()
    await project(sessionA, chat)
    check('a fresh mismatch shows the new model without the old model\'s cached values',
      isShown('DeepSeek Chat', null, null), detail())
    server.set(addressKey({ sessionId: sessionA, model: chat.model }), doc('ultrafast', 272000, '6'))
    heldRead.resolve()
    heldRead = undefined
    await settle()
    check('the held read lands on chat once answered', isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())
    await project(sessionA, undefined)
    check('the fallback now names chat with chat\'s confirmed values', isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())
    // A read for reasoner is in flight when the projection moves to chat; its
    // late answer must neither relabel the trigger nor overwrite chat's entry.
    await project(sessionA, reasoner)
    check('reasoner reads its own live values', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    heldRead = Promise.withResolvers()
    const readsBeforeLate = readsFor(sessionA)
    await app.emit('llm/adapters-updated')
    await settle()
    server.set(addressKey({ sessionId: sessionA, model: reasoner.model }), doc('standard', 272000, '9'))
    await project(sessionA, chat)
    check('the projection moves to chat while reasoner\'s read is pending', isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())
    heldRead.resolve()
    heldRead = undefined
    await settle()
    check('a late read for the previous model cannot relabel the trigger or its cache',
      readsFor(sessionA) === readsBeforeLate + 2 && isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())

    // ---- Route and owner announcements ----------------------------------
    // Reset reasoner's confirmed document so the grant checks below read
    // explicit values rather than whatever the late-read sequence left.
    server.set(addressKey({ sessionId: sessionA, model: reasoner.model }), doc('fast', 500000, '10'))
    await project(sessionA, undefined)
    const beforeRepeat = reads.length
    await route('epoch-1')
    await owner('peer-1')
    await settle()
    check('repeating the same route and owner keeps the cache and reads nothing',
      isShown('DeepSeek Chat', '272000', 'ultrafast') && reads.length === beforeRepeat)
    await owner('peer-2')
    check('a new owner epoch clears every retained value', isShown('Select model', null, null), detail())
    await owner('peer-1')
    await route('epoch-1')
    await project(sessionA, reasoner)
    await project(sessionA, undefined)
    check('a re-announced owner and route refill through the live read', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    // Withdrawal: with the projection undefined there is no entry and so no
    // GET; with it active the binding still reads, but the display stays bare.
    let readsAtEvent = readsFor(sessionA)
    await route('epoch-1', false)
    check('withdrawing the route clears the retained values without a read', isShown('Select model', null, null)
      && readsFor(sessionA) === readsAtEvent, detail())
    await project(sessionA, reasoner)
    check('after a withdrawal the projection still triggers one operational read whose labels stay hidden',
      readsFor(sessionA) === readsAtEvent + 1 && isShown('DeepSeek Reasoner', null, null), detail())
    await open()
    const withdrawn = await sliders()
    check('the withdrawn picker shows live rows from that read but no error', JSON.stringify(withdrawn) === JSON.stringify([
      'effort=Medium', 'speed=Fast', 'contextWindow=500000 tokens',
    ]) && query('.t3mp-panel [role="alert"]') === null, JSON.stringify(withdrawn))
    await close()
    await project(sessionA, undefined)
    check('no cache was retained from a read under a withdrawn route', isShown('Select model', null, null), detail())

    // A new epoch is a fresh grant: the next read refills the cache.
    await route('epoch-2')
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, reasoner)
    check('a replacement epoch is a new grant and reads again', readsFor(sessionA) === readsAtEvent + 1
      && isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await project(sessionA, undefined)
    check('the new grant retains the confirmed values', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await route('epoch-2', false)
    await route('epoch-3')
    await settle()
    check('a replaced route clears the retained values', isShown('Select model', null, null), detail())
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, reasoner)
    check('epoch-3 reads and shows again', readsFor(sessionA) === readsAtEvent + 1
      && isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await project(sessionA, undefined)
    check('epoch-3 retains the fallback', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    await app.emit('api-session/history-rewound', { serverId: hostId, routeEpoch: 'epoch-3', sessionId: sessionA })
    check('a rewind preserves speed and window', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    // history-unshared fences only the current route epoch.
    await app.emit('api-session/history-unshared', { serverId: hostId, routeEpoch: 'stale', sessionId: sessionA })
    check('an invalidation with a stale route epoch is ignored', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await app.emit('api-session/history-unshared', { serverId: hostId, routeEpoch: 'epoch-3', sessionId: sessionB })
    check('an invalidation withdraws the whole Host route for the display cache', isShown('Select model', null, null), detail())
    await app.emit('api-session/history-unshared', { serverId: hostId, routeEpoch: 'epoch-3', sessionId: sessionA })
    check('an invalidation on the current route clears this Session', isShown('Select model', null, null), detail())
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, chat)
    check('after an invalidation the GET runs but the labels stay hidden until a new route',
      readsFor(sessionA) === readsAtEvent + 1 && isShown('DeepSeek Chat', null, null), detail())
    await route('epoch-4')
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, reasoner)
    check('a new route after the invalidation reads and shows again', readsFor(sessionA) === readsAtEvent + 1
      && isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    // ---- Authorization loss --------------------------------------------
    await project(sessionA, undefined)
    check('present before the rejection', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await app.emit('connection/authentication-rejected', { generation: 1 })
    check('an authentication rejection clears the retained values', isShown('Select model', null, null), detail())
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, reasoner)
    check('after a rejection the GET still runs but its labels stay hidden', readsFor(sessionA) === readsAtEvent + 1
      && isShown('DeepSeek Reasoner', null, null), detail())
    await owner('peer-9')
    await route('epoch-9')
    await project(sessionA, undefined)
    check('a rejected generation ignores later owner and route announcements', isShown('Select model', null, null), detail())

    await app.connect(undefined)
    await app.connect(2)
    await owner('peer-3')
    await route('epoch-4')
    await project(sessionA, reasoner)
    await project(sessionA, undefined)
    check('a new generation with a fresh owner and route restores the cache', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await app.emit('connection/history-authorization-ended', { generation: 2 })
    check('history authorization ending clears the retained values', isShown('Select model', null, null), detail())
    await owner('peer-5')
    await route('epoch-5')
    await project(sessionA, reasoner)
    check('an ended generation refuses new owner and route grants', isShown('DeepSeek Reasoner', null, null), detail())

    // ---- Removal and authorization-type read failures ------------------
    // A reconnect publishes generation 3, on which grants are accepted again.
    await app.connect(undefined)
    await app.connect(3)
    await owner('peer-4')
    await route('epoch-6')
    await project(sessionA, reasoner)
    await project(sessionA, undefined)
    check('the next generation with a fresh owner and route refills the cache', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await app.emit('api-session/removed', sessionA)
    check('removing the Session forgets its entry', isShown('Select model', null, null), detail())
    readsAtEvent = readsFor(sessionA)
    await project(sessionA, reasoner)
    check('after removal the read runs under the still-valid grant and refills', readsFor(sessionA) === readsAtEvent + 1
      && isShown('DeepSeek Reasoner', '500000', 'fast'), detail())

    // A Host-route failure on the read withdraws the route's display.
    await project(sessionA, reasoner)
    failure = { status: 403, body: { ok: false, error: { code: 'remote-binding-changed' } } }
    await refresh()
    check('a binding-changed read hides the display labels', shown().window === null && shown().speed === null, detail())
    await project(sessionA, undefined)
    check('a binding-changed read clears the Host route grant', isShown('Select model', null, null), detail())
    // A Session-scoped denial forgets only this Session and keeps the route.
    await route('epoch-7')
    await project(sessionA, reasoner)
    await project(sessionA, undefined)
    check('refilled under epoch-7', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await project(sessionA, reasoner)
    failure = { status: 409, body: { ok: false, error: { code: 'session-not-shared' } } }
    await refresh()
    check('a not-shared read hides this Session\'s labels', shown().window === null && shown().speed === null, detail())
    await project(sessionA, undefined)
    check('a not-shared read forgets only this Session', isShown('Select model', null, null), detail())
    await project(sessionA, reasoner)
    await refresh()
    check('a later successful read under the same grant shows the live labels again',
      isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await project(sessionA, undefined)
    check('and refills the retained entry', isShown('DeepSeek Reasoner', '500000', 'fast'), detail())
    await project(sessionA, reasoner)
    failure = { status: 403, body: { ok: false, error: 'not-shared' } }
    await refresh()
    check('a Host 403 with a plain not-shared error hides this Session\'s labels', shown().window === null, detail())
    await project(sessionA, undefined)
    check('and forgets this Session', isShown('Select model', null, null), detail())

    // ---- A legacy Host without history routes ---------------------------
    // No `api-session/history-route` ever arrives: live labels come from the
    // GET alone, a temporary offline answer hides them, and the next
    // successful GET restores them.
    await app.connect(undefined)
    await app.connect(4)
    await mount(sessionB)
    await project(sessionB, chat)
    check('without any route grant the plain GET still shows the live labels', isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())
    failure = { status: 503, body: { ok: false, error: { code: 'remote-offline' } } }
    await refresh()
    check('a temporary offline answer hides the labels', isShown('DeepSeek Chat', null, null), detail())
    await refresh()
    check('the next successful GET restores them without a history-route', isShown('DeepSeek Chat', '272000', 'ultrafast'), detail())
    await project(sessionB, undefined)
    check('a legacy Host retains nothing as a fallback grant', isShown('Select model', null, null), detail())

    // ---- The cache never enables a write -------------------------------
    check('the display cache never wrote controls', writes.length === 0)
    check('the cache stayed in page memory', app.window.localStorage.length === 0 && app.window.sessionStorage.length === 0)
    check('every read addressed its own Session and the Host provider',
      reads.every(read => (read.sessionId === sessionA || read.sessionId === sessionB) && read.provider === remoteProvider))
    await app.unmount()
  } finally {
    app.dispose()
  }
}

/** Exercise the same controlled remount against the working client or 3fe2447. */
async function checkRemoteTriggerPresentation(clientSource) {
  const baseline = clientSource !== undefined
  console.log(`\nRemote trigger presentation (${baseline ? '3fe2447' : 'working client'}):`)
  const hostId = '1234abcd'
  const sessionA = `zr~${hostId}~a`
  const sessionB = `zr~${hostId}~b`
  const provider = `zr~${hostId}~deepseek`
  const other = { provider: 'deepseek', model: 'deepseek-chat' }
  const catalog = { groups: [GROUPS[0]], failures: [], default: CURRENT, routableProviders: ['deepseek'] }
  const catalogs = []
  const controls = []
  const replies = []
  const reply = (requests, address) => {
    const gate = Promise.withResolvers()
    const request = { ...address, ...gate }
    requests.push(request)
    replies.push(request)
    return gate.promise
  }
  const app = await boot({
    platform: 'Win32', connection: true, clientSource,
    handleHostRequest({ operation, sessionId }) {
      if (operation === 'modelCatalog') return reply(catalogs, { sessionId })
      if (operation === 'getFavorites') return Response.json({ ok: true, value: { favorites: [] } })
      throw new Error(`Unexpected Host operation: ${operation}`)
    },
    handleControlsRequest(url, request) {
      const address = new URL(url, 'http://localhost/')
      if (request.method !== 'GET' || address.pathname !== '/_dsh/zen-remote/model-controls') {
        throw new Error(`Unexpected controls request: ${request.method} ${address.pathname}`)
      }
      return reply(controls, Object.fromEntries(address.searchParams))
    },
  })
  const projections = new Map([sessionA, sessionB].map(sessionId => [sessionId, createStore(undefined)]))
  const project = (sessionId, selection) => app.act(() => {
    projections.get(sessionId).setSnapshot(selection === undefined ? undefined : {
      next: { ...selection, provider }, lastUsed: null,
    })
  })
  const mount = sessionId => {
    const store = projections.get(sessionId)
    return app.render(1, {
      sessionId, composerId: `composer-${sessionId}`,
      useProjection: name => name === 'agentTeam' ? { enabled: false }
        : app.React.useSyncExternalStore(store.subscribe, store.getSnapshot),
    })
  }
  const answer = (request, value) => app.act(async () => {
    request.resolve(Response.json({ ok: true, value }))
  })
  const answerCatalog = sessionId => {
    const request = catalogs.at(-1)
    if (request?.sessionId !== sessionId) throw new Error(`Missing catalog request for ${sessionId}`)
    return answer(request, catalog)
  }
  const answerControls = (sessionId, { model, reasoningEffort }, window, speed, request = controls.at(-1)) => {
    if (request?.sessionId !== sessionId || request?.model !== model || request?.provider !== provider) {
      throw new Error(`Missing controls GET for ${sessionId}/${model}`)
    }
    return answer(request, {
      batch: true, revision: '1', reasoningEffort: reasoningEffort ?? null, efforts: ['low', 'medium', 'high'],
      contextWindow: { options: [272000, 500000], value: window },
      speed: { options: ['standard', 'fast', 'ultrafast'], value: speed },
    })
  }
  const controlText = field => app.window.document.querySelector(field === 'speed' ? '.t3mp-speed-trigger' : '.t3mp-window-trigger')?.textContent ?? null
  const windowValue = value => value === null ? null
    : value.endsWith('M') ? String(Number.parseInt(value, 10) * 1000000)
      : value.endsWith('K') ? String(Number.parseInt(value, 10) * 1000) : value
  const nodes = new WeakMap()
  let lastId = 0
  const id = node => {
    if (!nodes.has(node)) nodes.set(node, ++lastId)
    return nodes.get(node)
  }
  // jsdom has no pixel layout. Record the model and control buttons and their
  // child identities, including the badges and labels that contribute width.
  const frame = (stage) => {
    const node = app.triggers()[0]
    const children = [...node.children]
    const buttons = ['effort', 'speed', 'contextWindow'].map(app.controlTrigger).filter(Boolean)
    const presentation = {
      text: node.textContent, aria: node.getAttribute('aria-label'), title: node.title,
      children: children.map(child => [child.getAttribute('class'), child.textContent,
        ...['data-t3mp-logo', 'data-t3mp-window', 'data-t3mp-speed'].map(name => child.getAttribute(name))]),
      buttons: buttons.map(button => [button.className, button.textContent, button.getAttribute('aria-label'), button.title]),
      effort: null,
      speed: controlText('speed')?.toLowerCase() ?? null,
      window: windowValue(controlText('contextWindow')),
    }
    const snapshot = { ...presentation, button: id(node), childIds: children.map(id),
      controlIds: buttons.map(button => [id(button), ...Array.from(button.children, id)]) }
    console.log(`       ${stage}: ${JSON.stringify(snapshot)}`)
    return { snapshot, presentation }
  }
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  const stripEffortSuffix = value => typeof value === 'string'
    ? value.replace(/:(?:low|medium|high|max|standard|fast|ultrafast)$/u, '') : value
  const stablePresentation = presentation => ({
    ...presentation,
    text: stripEffortSuffix(presentation.text),
    title: presentation.title?.replace(/:(?:low|medium|high|max|standard|fast|ultrafast)(?= ·)/u, ''),
    children: presentation.children.map((child, index) => index === 1 ? [child[0], stripEffortSuffix(child[1]), ...child.slice(2)] : child),
    buttons: [], effort: null, speed: null, window: null,
  })
  const stableSnapshot = snapshot => ({
    ...stablePresentation(snapshot),
    controlIds: [],
  })
  const equalVisit = (settled, initial, ...updates) => updates.every(frame => same(stableSnapshot(frame.snapshot), stableSnapshot(initial.snapshot)))
    && same(stablePresentation(initial.presentation), stablePresentation(settled.presentation))
  const shows = ({ snapshot }, model, effort, window, speed) => {
    const expected = displayModelId(model).split('/').at(-1)
    const actual = snapshot.text.replace(/:(?:low|medium|high|max|standard|fast|ultrafast)$/u, '')
    const effortOk = effort === undefined || snapshot.text.endsWith(`:${String(effort).toLowerCase()}`)
    return actual === expected && effortOk
      && (window === undefined || snapshot.window === null || snapshot.window === windowValue(String(window)))
      && (speed === undefined || snapshot.speed === null || snapshot.speed === String(speed).toLowerCase())
  }
  // A batch GET can confirm a different effort than the selection projection.
  const projectedA = { ...CURRENT, reasoningEffort: 'low' }
  try {
    await app.connect(1)
    await app.emit('api-session/history-owner', { ownerEpoch: 'peer', supportsHistoryWindowStart: true })
    await app.emit('api-session/history-route', { serverId: hostId, routeEpoch: 'route', available: true })

    await mount(sessionA)
    const cold = frame('A cold, all responses held')
    check('cold A has no cached model, effort or controls and made no controls GET',
      shows(cold, 'Loading models…') && cold.snapshot.aria === 'Loading models…' && controls.length === 0)
    await answerCatalog(sessionA)
    frame('A cold, catalog only')
    await project(sessionA, projectedA)
    frame('A cold, catalog and projection')
    await answerControls(sessionA, CURRENT, 500000, 'fast')
    const settledA = frame('A primed, all responses')
      check('catalog, projection and live controls keep the composer trigger compact', shows(settledA, 'DeepSeek Reasoner', 'Medium')
       && settledA.snapshot.aria === 'Select model, current deepseek-reasoner, reasoning effort Medium · deepseek')

    await mount(sessionB)
    const coldB = frame('B cold, A primed')
    check('B cannot inherit A’s model, effort or controls', shows(coldB, cold.snapshot.text)
      && coldB.snapshot.aria === cold.snapshot.aria && coldB.snapshot.button !== settledA.snapshot.button)
    await project(sessionB, other)
    const projectedB = frame('B cold, projection first')
    check('B without a catalog shows only its own raw model ID', shows(projectedB, 'deepseek/deepseek-chat'))
    await answerCatalog(sessionB)
    await answerControls(sessionB, other, 272000, 'ultrafast')
    const settledB = frame('B primed, all responses')
     check('B has its own confirmed model and controls', shows(settledB, 'DeepSeek Chat', undefined, '272K', 'ultrafast'))

    await project(sessionA, undefined)
    await app.rebind(sessionA)
    const readsBeforeReturn = controls.length
    await mount(sessionA)
    const initial = frame('A return, all responses held')
    check('returning A mounts a new trigger and the cached display issues no GET on its own',
      initial.snapshot.button !== settledA.snapshot.button && initial.snapshot.button !== settledB.snapshot.button
      && controls.length === readsBeforeReturn)
    await project(sessionA, projectedA)
    const projected = frame('A return, matching projection first')
    await answerControls(sessionA, CURRENT, 500000, 'fast')
    const controlled = frame('A return, equal controls second')
    await answerCatalog(sessionA)
    const catalogued = frame('A return, equal catalog last')
    const returnFrames = [initial, projected, controlled, catalogued]
    check('button identity is stable within the mounted return visit',
      returnFrames.every(frame => frame.snapshot.button === initial.snapshot.button))
    if (baseline) {
      check('3fe2447 reproduces raw provider/model 500K before Catalog adds the name and Medium',
        initial.snapshot.text === 'deepseek/deepseek-reasoner500K'
        && initial.snapshot.aria === 'Select model, current deepseek/deepseek-reasoner · Context window 500000 tokens · Speed Fast'
        && same(initial.snapshot, projected.snapshot) && same(initial.snapshot, controlled.snapshot)
        && same(catalogued.presentation, settledA.presentation))
      check('the baseline inserts an effort child without replacing the trigger or its other children',
        catalogued.snapshot.children[2][0] === 't3mp-trigger-effort'
        && !initial.snapshot.childIds.includes(catalogued.snapshot.childIds[2])
        && same(initial.snapshot.childIds, catalogued.snapshot.childIds.filter((_, index) => index !== 2)))
      return
    }
    check('equal return preserves visible text, aria-label, title, child structure and child identity at every stage',
      equalVisit(settledA, initial, projected, controlled, catalogued))

    // Reverse the catalog/controls order on another warm visit. Keep A's
    // binding read pending across a real model change and answer it last.
    await project(sessionA, undefined)
    await mount(sessionB)
    const warmB = frame('B return, catalog and controls held')
    await answerCatalog(sessionB)
    const cataloguedB = frame('B return, catalog first')
    await answerControls(sessionB, other, 272000, 'ultrafast')
    const controlledB = frame('B return, controls last')
    check('returning B restores B’s own stable presentation', equalVisit(settledB, warmB, cataloguedB, controlledB))
    await app.rebind(sessionA)
    await mount(sessionA)
    const beforeCatalog = frame('A return again, all responses held')
    await answerCatalog(sessionA)
    const beforeProjection = frame('A return again, equal catalog first')
    await project(sessionA, projectedA)
    const beforeControls = frame('A return again, matching projection second')
    check('catalog arriving first preserves the same trigger throughout a warm visit',
      equalVisit(settledA, beforeCatalog, beforeProjection, beforeControls))
    const staleControls = controls.at(-1)
    const high = { ...CURRENT, reasoningEffort: 'high' }
    await project(sessionA, high)
    const changedEffort = frame('A effort changes to High, controls held')
    check('an explicit effort change replaces Medium and retains same-model indicators',
       shows(changedEffort, 'DeepSeek Reasoner', 'High', '500K', 'fast') && changedEffort.snapshot.aria.includes('reasoning effort High')
      && changedEffort.snapshot.button === beforeControls.snapshot.button
      && same(changedEffort.snapshot.controlIds, beforeControls.snapshot.controlIds)
      && same(changedEffort.snapshot.childIds, beforeControls.snapshot.childIds))
    await project(sessionA, other)
    const changedModel = frame('A model changes to Chat, both reads held')
    check('a real model change immediately drops the previous model’s effort and controls',
       shows(changedModel, 'DeepSeek Chat') && changedModel.snapshot.aria === 'Select model, current deepseek-chat · deepseek'
      && changedModel.snapshot.button === beforeCatalog.snapshot.button)
    await answerControls(sessionA, other, 272000, 'ultrafast')
    const afterModelControls = frame('A new model’s controls arrive first')
    await answerControls(sessionA, CURRENT, 500000, 'fast', staleControls)
    const afterStaleControls = frame('A previous model’s controls arrive last')
    check('the late controls answer for the old model cannot change any part of the new trigger',
       shows(afterModelControls, 'DeepSeek Chat', undefined, '272K', 'ultrafast') && same(afterStaleControls.snapshot, afterModelControls.snapshot))

    // Revoke authorization while warm, with a same-address GET already in flight.
    await project(sessionA, undefined)
    await mount(sessionB)
    await app.rebind(sessionA)
    await mount(sessionA)
    const beforeRevocation = frame('A before authorization rejection')
    await project(sessionA, other)
    await app.emit('connection/authentication-rejected', { generation: 1 })
    const rejected = frame('A authorization rejected, projection still present')
    await answerControls(sessionA, other, 272000, 'ultrafast')
    const rejectedAfterControls = frame('A authorization rejected, delayed controls arrive')
    check('authorization rejection removes retained presentation and fences the pending GET',
       shows(beforeRevocation, 'DeepSeek Chat', undefined, '272K', 'ultrafast') && shows(rejected, 'deepseek/deepseek-chat')
      && rejected.snapshot.aria === 'Select model, current deepseek-chat'
      && same(rejectedAfterControls.snapshot, rejected.snapshot))
    await project(sessionA, undefined)
    await mount(sessionB)
    await project(sessionB, undefined)
    const afterRejectionB = frame('B after connection-wide rejection, all responses held')
    check('the rejected generation cannot restore another Session’s retained presentation',
      shows(afterRejectionB, 'Loading models…') && afterRejectionB.snapshot.aria === 'Loading models…')
    check('the presentation fixture only reads catalog, favorites and controls and never submits',
      app.hostRequests.every(({ operation }) => operation === 'modelCatalog' || operation === 'getFavorites')
      && app.apiCalls.every(({ url, method }) => !url.includes('/model-controls') || method === 'GET') && app.sends.length === 0)
  } finally {
    await app.unmount()
    for (const request of replies) request.resolve(new Response('Fixture finished', { status: 503 }))
    app.dispose()
  }
}

if (process.argv.includes('--baseline-remote-trigger')) {
  const source = execFileSync('git', ['show', '3fe2447:client.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
  })
  await checkRemoteTriggerPresentation(source)
} else {
  await main()
}
console.log(`\n${checks - failures} of ${checks} checks passed`)
process.exitCode = failures === 0 ? 0 : 1
