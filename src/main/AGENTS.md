# `src/main`

The Electron main process owns the trust boundary, windows, lifecycle and privileged services.
Check each change for what a compromised renderer could do with it.

Read [main-process design notes](../../docs/main-process-design-notes.md) before you move a
responsibility between the files in the ownership table below.

## IPC endpoints

One file per domain in `ipc/`. Read [IPC binding rules](ipc/AGENTS.md) before you add or change an
endpoint. `registerIpcHandlers` in `index.ts` only supplies dependencies and passes the groups to
`registerIpcGroups`. Do not put handlers in `index.ts`, and do not import from it.

Send messages with a function from `renderer-ipc.ts`, never with `webContents.send`:

- `sendToRenderer` and `broadcastToRenderers` also send the event to each paired phone.
- `sendToDesktopRenderer` keeps the event on the computer. Use it for data that a phone must not get.

The endpoint argument is a direct `IPC_ENDPOINTS.group.name` reference, because the coverage test
reads the source.

## Trust boundary

Sandboxing, context isolation, navigation policy, IPC sender validation and their tests are
non-negotiable. Changes to `trusted-renderer.ts` (origins), `renderer-permissions.ts` (permissions)
or `content-security-policy.ts` (loaded content) need tests. Treat changes to
`isTrustedRendererUrl`, including development use, as security boundary changes.

Only `ipc/define-ipc-group.ts` calls `handleTrusted`, `handleTrustedWithSender` and `handleTrustedWithEvent`, and only
`trusted-ipc.ts` uses `ipcMain`. The sender check runs before a payload is decoded.

## Tests

Tests that import Electron code must mock `electron`; follow `trusted-ipc.test.ts`. A service that can
work without Electron should not import it. `index.ts` calls Electron at module scope, so tests read
its source and do not import it.

## Interface text

An error or status text that can reach the owner is `sourceText(key, params)` from
`@marion/i18n/source`, not a literal. Code compares this text, so do not change the English of an
existing key without a search for each comparison
([docs/i18n.md](../../docs/i18n.md#text-from-another-process)). Dialogs, menus and window titles use
`language.translate`. Errors that only a malformed payload or a programming error can cause stay
plain English.

## Ownership and lifecycle

Keep `index.ts` as the dispatcher and lifecycle module. Do not move these responsibilities into it:

| File | Owner of |
| --- | --- |
| `application-services.ts` | Service construction in dependency order |
| `main-window.ts` | Every `BrowserWindow`, renderer URLs, menu, bounds recorder |
| `main-window-state.ts` | Reading, resolving and debounce-writing saved window position |
| `teardown-registry.ts` | Shutdown sequence |
| `session-configuration.ts` | Renderer CSP, bundle protocol, permissions, attachment/avatar/logo protocols |
| `renderer-forwarders.ts` | Service events sent to the renderer |
| `ipc/*-handlers.ts` | IPC endpoints by domain |
| `phone-access/` | The phone server, pairing, alerts and the Marion Code proxy for the phone |
| `start.ts` | The entry: loads `index.ts` and reports a damaged installation. Keep its imports to a minimum, because a damaged file that it imports stops the report |

- Keep `createApplicationServices` as one function that only constructs services. Event wiring,
  `registerIpcHandlers`, `loadRenderer` and `app.on("activate")` stay in `index.ts`.
- Register each service teardown beside its construction, with an explicit ordinal in
  `TEARDOWN_ORDER`. Shutdown order is not the construction order and not its reverse.
- A dependency wired at module scope before `app.whenReady()` must be a getter, such as
  `getAgentService: () => AgentService | null`, read on each call. This applies to
  `renderer-forwarders.ts` and `main-window.ts`. A captured `null` type-checks and never recovers.
- A callback that runs later must read `getMainWindow()` again: macOS can close and rebuild the main
  window while the app runs.
