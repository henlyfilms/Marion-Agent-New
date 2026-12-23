# `src/preload`

The preload is the only code with both `ipcRenderer` and renderer access. It is part of the
[trust boundary](../main/AGENTS.md#trust-boundary). To add a method, follow
[Adding an endpoint](../main/ipc/AGENTS.md#adding-an-endpoint).

- `index.ts` maps each `MarionDesktopApi` method to one IPC channel. Add no business rules here. Do not
  expose `ipcRenderer`, Electron objects or Node APIs to the page.
- Decode each value that main sends before the renderer can read it. Put decoders in the
  `*-decoding.ts` file of their domain, not in `index.ts`.
- Build each group with `bridgeGroup(IPC_ENDPOINTS.group, decoders)`. Pass no type arguments, so that
  `tsc` checks the decoder map against every endpoint. The decoder of a request decodes its result, and the decoder of an
  event decodes its payload. `dropInvalid(decode)` drops an event whose value decodes to null.
- A group is bridged whole or written by hand; do not add a direct call for one endpoint of a bridged
  group. Only `attachmentImports` is written by hand, because the renderer must never reach it: it
  sends the paths of dropped files. When one method must read preload state, bridge the group into a
  const, spread it, and write only that method next to the spread, as `agent.onEvent` does.
- For a hand-written call, use `invokeAgentForServer`. For an event, use `listen` and decode the raw
  value. Do not call `ipcRenderer.on` directly.
- Do not pass a bridged method by reference as an event handler, such as
  `onClick={api.update.check}`. It forwards its first argument, Electron cannot copy the DOM event, and
  the call rejects.
- The preload of the browser tabs (`browser-page.ts`) has no IPC and exposes no world: a tab page gets
  no `window.marion`. It only runs one function in the page world.
- After a build, `bun run verify:preload` runs the built bundles, checks the rule above, and compares
  `window.marion` with `IPC_ENDPOINTS`. A method written by hand needs an entry in
  `HAND_WRITTEN_METHODS` of `scripts/verify-preload-bundle.ts`.
