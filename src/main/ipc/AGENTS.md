# `src/main/ipc`

One file per domain. Each exports a `*IpcHandlers` function that takes a `*IpcDependencies` object and
returns `Pick<IpcGroupHandlers, …>`. Copy the shape of `agent-dock-handlers.ts`. Nothing here registers
a channel: `index.ts` spreads all groups into `registerIpcGroups`.

## Adding an endpoint

1. Add the endpoint to a group in `packages/contracts/src/ipc-endpoints.ts`. A new group also needs its
   place in `IPC_GROUP_PATHS`. See [contract rules](../../../packages/contracts/AGENTS.md).
2. Decide if a paired phone may call it. See [Phone access](#phone-access).
3. Run `bun run typecheck:node`, then `bun run typecheck:renderer`. The errors name each file to change
   and each key to add: the handler here, the decoder in the `bridgeGroup` map of
   `src/preload/index.ts`, and the method in `src/renderer/src/preview/mock-marion.ts` or the
   `mock-*.ts` module there that owns the group.
4. Run `bun run test:desktop -- src/main/ipc-channel-coverage.test.ts`. It finds what the types cannot:
   a hand-written preload call that is missing, or two endpoints with one wire value.

## The six ways to bind a handler

From `define-ipc-group.ts`. There is no other way in, and none lets a payload through undecoded.

| Constructor | For |
| --- | --- |
| `handler(fn)` | takes nothing that the renderer sent |
| `payloadHandler(decode, fn)` | takes a payload |
| `senderHandler(decode, fn)` | takes a payload, and treats a window and a phone in a different way. The sender is `null` for a phone |
| `eventHandler(fn)` | needs the `IpcMainInvokeEvent`, for `event.sender` or its window |
| `eventPayloadHandler(decode, fn)` | takes a payload and needs the event |
| `authorizedHandler(authorize, decode, fn)` | needs a check of which window calls *before* anything is decoded |

All windows of the app share one origin, so the trusted-URL check cannot tell the Dynamic Island, the
agent dock or the browser dock overlay from the main renderer. Use `authorizedHandler` when only one of
these windows may call the endpoint. With no payload, use `eventHandler` and do the check on its first
line, as `agentDock.getPresentation` does.

For a scoped endpoint (`scopedRequest`, `scopedQuery`), use `scopedHandler(decode, local)` or
`scopedQueryHandler(local)` from `scoped-handler.ts`. Use `payloadHandler(agentRequest(decode), …)` with
`routeToServer` only when the handler does work outside the route. `routeToServer` rejects each server
but the local one.

Decode with the primitives in `validation.ts` and the parsers in the `*-inputs.ts` files.

## Phone access

A paired phone calls the same handlers through `invokeFromPhone` in `../trusted-ipc.ts`, with no
window and no sender check:

- An endpoint that is bound with `handler`, `payloadHandler`, `senderHandler`, `scopedHandler` or
  `scopedQueryHandler` is open to the phone by default. Add its channel to `DESKTOP_ONLY` in
  `ipc-endpoints.ts` when it shows a secret, starts a program that the caller names, or exports data.
- Another computer of the owner calls through `invokeFromOwnComputer`. It can also run the `DESKTOP_ONLY`
  channels that follow the selected computer. On the Mac, `computers.call` sends these only for a window
  of the app.
- An endpoint that is bound with one of the three event constructors is closed to the phone.
  `phone-access-handlers.ts` and `marion-code-handlers.ts` use them for this reason, although some
  handlers do not read the event. Do not change these to `payloadHandler`.
