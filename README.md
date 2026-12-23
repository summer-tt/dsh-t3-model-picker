# dsh-t3-model-picker

A model picker for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) composer,
ported from [T3 Code](https://github.com/pingdotgg/t3code)'s model selector.

![Earlier picker build showing the provider rail, search, favorites and jump shortcuts](assets/demo.gif)

Open the picker with `Cmd`/`Ctrl`+`Shift`+`M`, search across every provider,
star what you use, and reach the first nine rows with
`Cmd`/`Ctrl`+`1`…`9`.

## Credit

The selector this plugin implements is T3 Code's `ProviderModelPicker`. The
provider rail, borderless search field, favorites, tiered search ranking, and
`Cmd`+`1`…`9` jump chords come from T3 Code. The port uses DeepSeek Harness's
model directory. T3 Code is
[open source under MIT](https://github.com/pingdotgg/t3code/blob/main/LICENSE).

## Features

- **Provider filter.** Pick a logo next to the search field. The grid button
  or a second click on the active logo shows all providers. The picker remembers
  the filter for this composer and moves the last provider to the front on
  the next open. A missing or unavailable provider falls back to all sources.
  Use `Alt`+`Left`/`Right` in the search field to cycle through providers.
- **Model order.** Up to two recently used models come first, followed by
  favorites and the rest of the catalog. The clock marks recent selections.
  Each row starts with the provider logo and shows the original model name.
  The check mark identifies the current selection. The window size appears
  when the Host supplies one.
- **Copy model ID.** Hover a row and click its copy button, long-press the
  model on touchscreens, or press `Alt`+`C` for the highlighted row.
  This copies the exact model ID without changing
  the selection or adding a provider prefix.
- **Search.** The field takes focus when the picker opens. Matching uses tiered
  scoring over the model name, ID, description, provider ID and the
  provider name, including subsequence matching for queries of three characters
  or more, with a small boost for favorites. Search covers every provider.
  Clearing the field restores the previous filter.
- **Favorites.** Hover the row and click the star. Stars are saved in `t3-model-picker.favorites` in the DSH Web profile. Browsers connected to that profile share the list. Each entry stores the model and provider IDs and the remote server ID, with `null` for the local Host.
- **Browser favorites import.** Reload the upgraded DSH page from the browser and address where you saved favorites. T3 merges them into the profile when the plugin loads, then clears the browser copy after DSH confirms it. Legacy favorites were shared by all DSH pages on the same browser origin. If several deployments share an origin, open the intended destination first.
- **Jump shortcuts.** `Cmd`+`1`…`9` on macOS, `Ctrl`+`1`…`9` elsewhere, select
  the first nine rows of the visible list. Hold `Cmd` or `Ctrl` to reveal the
  shortcuts. The listener is live only while the model list is open.
- **Toggle shortcut.** `Cmd`+`Shift`+`M` on macOS, `Ctrl`+`Shift`+`M`
  elsewhere, opens the card when it is closed and closes it when it is open,
  from anywhere in the window including the composer editor. The trigger's
  tooltip carries the chord. On a locked session the chord is inert, as the
  trigger is. The shift leaves the bare `Cmd`+`M` text binding alone.
- **Unavailable models.** Providers the host does not report as routable are
  marked on their rows, in the provider button's tooltip, and on the trigger.
- **Reasoning effort.** Click the effort level beside the model name to open its slider.
- **Session speed and context window.** The session's Magpie Connect host sets the options and defaults for each provider and model in `sessionControlRoutes`. It can offer either control independently. The speed selector next to the throughput reading requests Standard, Fast or Ultrafast. The window selector beside context usage sets the local token budget. Fixed values are read-only. In composers without a statistics row the controls appear next to the model.
- **Composable session settings.** The model menu and composer dock edit one shared draft. The model menu keeps its catalog open after a model switch and shows the available reasoning effort, speed and context-window controls together. Reasoning effort uses a six-level slider when available. Speed and context window use aligned segmented controls, while their composer dock menus remain compact.
- **Preview reasoning effort.** With focus in search or on a model row, press `Tab` to raise the highlighted model's effort or `Shift`+`Tab` to lower it. You can do this on the first search result without pressing an arrow key. Press `Enter` to confirm or `Esc` to discard the preview. When no further level is available in that direction, Tab moves focus normally.
- **Restoring local sessions.** If the agent is still starting, the picker retries twice. It also checks for missing settings when the session opens, the agent becomes available, or a run starts. If a refresh fails, the button keeps the last confirmed speed and context window for that session and model. A warning on the button means the settings could not be loaded. Open the picker and select **Retry** to check again.
- **Choosing a value.** Click or tap a label, a segmented button, or the reasoning track. The track selects the nearest level. Drag across any control to preview a choice and release to select it. Use the arrow keys to step through the options on a focused control. When available, **Model default** resets reasoning effort.
- **Save on close.** Select the checked model again, click outside, or toggle the picker to close it and save the edited controls together on a compatible Host. Escape closes the picker and discards the current control edits. The composer waits for confirmation before sending. If the Host withdraws editing permission or a save fails, DSH keeps the message draft and shows a notification. Reopen the picker to restore available changes or discard them before sending.
- **Immediate model switch.** Picking another model keeps the picker open and immediately updates the composer's model button. The picker saves edits for the previous model before switching and loads the new model's controls after confirmation. The composer waits for the switch before sending. A failed or timed-out switch restores the previous model, keeps the message draft, and uses the native DSH notification.
- **Edits during a run.** You can change reasoning effort for a native provider in a local or Zen Remote session. For Magpie models the host confirms which controls can change during a run. A model with reasoning levels can offer effort alone, even with no speed or context window configuration. Changes apply on the next model step. The current request and its retries keep their original settings. If editing is unavailable, the menu explains why.
- **Reducing the window.** The composer shows the effective window while the context buttons keep your choice. If the host cannot apply a smaller window, DSH shows a notification with the retained window and keeps the other saved edits.
- **Agent teamwork.** The picker footer shows a root session's saved Team
  setting when the host exposes Agent Teams. Hover the switch to read
  how the shared task board affects token usage. The switch is available
  regardless of the model's effort levels. Disabling Team after a request opens
  a confirmation using the host's in-app warning dialog.

## Install

Install T3 `1.1.0+14.0` from Git in the Web or Desktop profile. For Magpie models, pair it with Magpie Connect `0.9.4+4.4` on the session Host to edit reasoning effort during a run. Native providers can use this feature without Magpie Connect.

In `1.1.0+14.0`, `1.1.0` identifies the upstream base and `+14.0` identifies the fork revision. Pin the full release tag and verify the resolved commit in the lockfile. `pnpm pack` can strip the revision from the package version.

Use `desktop` in place of `web` for the Desktop profile.

```sh
dsh plugin --profile web add 'git+https://github.com/summer-tt/dsh-t3-model-picker.git#1.1.0+5.0'
```

This release uses the same package name as upstream and replaces its copy in
that profile. Removing the bundle restores the shipped model selector.

## Screenshots from an earlier build

| Picker open on Favorites | Grouped search results | Favorites after starring |
|---|---|---|
| ![Favorites pane](assets/picker-open.png) | ![Search grouped by provider](assets/search-grouped.png) | ![Favorites list](assets/favorites.png) |

## How it works

The composer's `conversation.input.model` seat is a `single` slot. Two
occupants can coexist there at different priorities, and the lowest live
priority renders, so this plugin registers at `-1` and the shipped
`ModelSelect` at its default `0` stops rendering.

Both read the *same* per-session model directory (`ctx.modelDirectories`), which
is also what the `/model` command popup uses. The matching RC2 fork uses
`remote.models.catalog()` for availability, `session.selectSessionModel` for
ordinary sessions and `subagents.selectModelByUser` for continuable children.
Choosing a model leaves other sessions and the global default unchanged.
Zen Remote keeps its Host-specific catalog and favorites. A remote child uses
the subagent RPC with its own virtual session ID and a provider on the same Host.
On continuable children, effort changes also use the subagent RPC. It can
restore an idle child for a selection when the Host reports that the session
is inactive. During a run, a Magpie batch must explicitly allow edits even
when the subagent RPC saves the effort. Magpie still handles speed and context
window changes for supported models.

Local native effort changes save when the picker closes. Zen Remote sends
native effort changes through the session Host as soon as you choose a level.
Magpie batches use the Host revision and require `runningEdits: true` during a
run. A failed or denied controls lookup during a run leaves the settings
read-only. Closing during a permission refresh keeps a local native effort
edit unsaved, even if the run has just ended. Reopen the picker to restore
the change after confirmation or discard it before sending.

When another client changes the current model's effort, the local composer
refreshes its button even while the picker is closed. An open Magpie draft
keeps its original revision so a conflicting change cannot silently overwrite
the other client's edit. Models with no available reasoning levels have no effort slider
or **Model default** button.

| File | Role |
|---|---|
| `package.json` | Bundle manifest: `dsh.bundle.patch` plus the `dsh.client` web half |
| `cordis.patch.yml` | One `insert` row mounting the bundle |
| `index.js` | Host half: the favorites read and single-entry set route, and the Zen Remote bridge declaration |
| `client.js` | Client half: the picker, its styles, favorites and shortcuts |

### Favorites Host route

The Host half serves two exact routes: `/api/t3-model-picker/favorites` for
`GET` and `/api/t3-model-picker/favorites/set` for `POST`. DSH's `/api`
registry applies its Host/Origin checks, the signed browser or API credential,
and its owner-only gate before either route runs, so only this Host's
authenticated owner can reach them.

- `GET` returns `{ ok: true, value: { favorites: [{ provider, model }] } }`:
  this Host's own favorites, with the provider and model IDs as stored. Entries
  kept for another Host (`serverId` set), the legacy import receipts, and every
  other profile field stay off the wire.
- `POST` takes `{ provider, model, favorite }` on the `/set` route and sets
  exactly that one favorite: `favorite: true` adds it unless present,
  `favorite: false` removes it unless absent. Every other row is kept as it is,
  including other Hosts' records and the legacy import receipts. The answer is
  the authoritative list re-read after the write, in the same envelope as `GET`.

A provider + model holds at most one row on a Host. `GET` answers each address
once, and `favorite: true` folds a duplicate that reached the document (two
browsers starring one model between two revisions) down to one row. A row
without a `serverId` key — Schemastery leaves the key out when it is missing
instead of writing the `null` default — is this Host's own, exactly like an
explicit `null`.

A refusal is `{ ok: false, error: { code } }` with no other detail. The body
must be `application/json` and at most 4 KiB; `provider` and `model` are
strings of 1–256 characters without control characters, `favorite` is a
boolean, and no other field is accepted (`bad-request`, `body-too-large`,
`unsupported-media-type`). The write carries the settings revision it read;
when a concurrent writer moved it, the route re-reads and merges again, up to
three times, before answering `settings/conflict`. A profile whose favorites
entry is missing answers `favorites-unavailable`; one that does not apply
changes live answers `favorites-readonly`.

The read and the write are separate routes because DSH picks one body mode per
route. The read is buffered, which costs nothing because a `GET` has no body;
it cannot stream, since the Fetch API refuses a body on `GET` and the request
would fail with 400 before the route runs. The write streams: in the buffered
mode DSH reads the whole body into memory before the route, up to its carrier
cap of 300 MiB, and only then would the 4 KiB limit apply. Streaming holds
nothing up front — the route reads at most its cap plus one chunk and cancels,
and DSH closes the connection instead of draining the rest.

Both routes are also declared to Zen Remote for a paired Host, as
`scope: 'server'` routes with `locator: { in: 'host' }`, so the relay forwards
them by Host without a session and the server owner consents per plugin. The
declaration is handed over only when the running Zen Remote advertises
`zenRemote.supportsHostLocator`; an older Zen Remote refuses `/api` paths, so
it receives nothing and the local routes keep serving browsers.

## Differences from T3 Code

- Search, favorites and the composer use the same leading provider icon.
- The `conversation.hero.draftComposer` wrapper scopes the two
  `conversation.composer.dock` entries to a single composer occurrence.
  The model seat portals its controls into those entries, so a second view of
  the same session has its own anchors, permissions and draft.
- The row of the model in use carries a check mark. This seat is single-select
  and the trigger is not always in view.
- `Cmd`/`Ctrl`+`Shift`+`M` opens and closes the card. T3 leaves opening to the
  trigger alone, so a chord bound to the trigger would mean holding `Cmd` and
  reaching for the mouse.

## Known limits

- Only ordinary sessions and continuable subagents offer model selection.
  Other subagent modes have no picker or keyboard shortcut. Team controls
  belong to local root sessions.
- Jump chords stay open-only, as in T3. `Cmd`/`Ctrl`+`Shift`+`M` is the one
  chord that works with the card closed.
- The effort selector needs reasoning metadata from the provider.

## Development

No build step: `client.js` is plain JavaScript in the format the client module
loader takes. Edit it and reload the page.

Run the verification scripts in parallel with a separate temporary working
directory, home and DSH data directory for each process. To use an existing
Chromium executable, set `T3_TEST_CHROMIUM` and omit the browser installation.

```sh
npm install
npx playwright install chromium
npm test
T3_TEST_DSH_DIR=/path/to/node_modules/@deepseek-ai/dsh npm run check
```

`npm test` covers React keyboard shortcuts, browser session controls, submission
guards, favorites migration and the in-memory Host route. It reports a skip for
the shipped DSH integration unless `T3_TEST_DSH_DIR` points to the CLI package.
`npm run check` requires this directory and runs all six suites. The integration
uses the installed code with a temporary profile and an ephemeral loopback port.

Set `T3_TEST_MAGPIE_DIR` to a built Magpie Connect fork with its dependencies
installed to include the cross-plugin browser test in either command. Chromium
runs this picker against the Host routes registered by Magpie's `lib/index.js`.
A temporary data directory and a loopback model catalog keep the test independent
of user settings and gateways. The test supplies explicit speed and window
options, checks a batch save across a reload, and verifies that a concurrent
edit blocks a stale submission. It then removes the configuration and changes
reasoning effort during a run. The DSH agent and browser connection use test
doubles.

Two scripts check the favorites Host route in `index.js` without a browser:

```sh
node scripts/verify-host-favorites.mjs      # the route's contract, on in-memory doubles
node scripts/verify-host-favorites-dsh.mjs  # the same route on the shipped DSH services
```

The first covers the read projection, the single-entry set, the revision
retry, validation and the bridge declaration. The second runs the routes on
the installed DeepSeek Harness's own services: its `/api` registry and settings
service, so the owner gate, the method dispatch and the revision check are the
shipped ones, and then over a real `node:http` listener with the shipped
carrier, where it sends an 8 MiB body and asserts that the server refuses it
after reading well under 1 MiB. Only the second script needs `T3_TEST_DSH_DIR`.

`scripts/` also holds the recording tooling used for the assets above. It drives
the running DeepSeek Harness page over the Chrome DevTools Protocol, so no
browser download is needed:

```sh
node scripts/record.mjs <run-dir>                       # frames + stills + timeline
node scripts/encode-gif.mjs <run-dir> <out.gif> --fps 12 --speed 1.8 --start 1.14
```

`record.mjs` expects the page to show a session whose composer carries the
picker, and it restores the browser's favorites when it finishes. The encoder
crops, resizes, and assembles the GIF with `sharp`; it needs no `ffmpeg`.

## Releasing

See [Releasing — Fork releases](RELEASING.md#fork-releases) for Git tags and
how to skip the upstream npm workflow on pushes to `main`.

## License

[MIT](LICENSE). The interface this plugin reproduces comes from
[T3 Code](https://github.com/pingdotgg/t3code), MIT licensed, by its authors.
