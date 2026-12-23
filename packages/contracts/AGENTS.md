# `packages/contracts`

The IPC endpoint list, the IPC payload types, and the formats and limits that main, the preload, the
renderer and the phone share. Biome keeps Electron, Node, SolidJS and application code out.

## IPC endpoints

`src/ipc-endpoints.ts` declares every endpoint in `IPC_ENDPOINTS`. Nothing else decides a wire value, a
group, or if an endpoint is a request or an event. The steps to add one are in
[IPC binding rules](../../src/main/ipc/AGENTS.md#adding-an-endpoint).

| Declaration | Use it for |
| --- | --- |
| `request<Payload, Result>()("group:wire-name")` | A call from the renderer |
| `scopedRequest<Input, Result>()(…)` | A call for one server. Main receives `AgentIpcRequest<Input>`; the renderer calls `(input, serverId?)` |
| `scopedQuery<Result>()(…)` | The same, with no input |
| `event<Payload>()("group:wire-name")` | A message from main. The renderer name is `on` and the key: `voice.modelStatus` is `onModelStatus` |

- Pass `"required"` as the last type argument of a scoped endpoint when the caller must always name the
  server, such as a settings panel.
- `IPC_GROUP_PATHS` gives the place of each group on `window.marion`: its own key, `""` for the top
  level, a shared path (all agent groups are in `agent`, so their keys must not repeat), or `null` for a
  group that the page must not reach. `MarionDesktopApi` is built from this table.
- `DESKTOP_ONLY` names the requests that a paired phone must not call. See
  [Phone access](../../src/main/ipc/AGENTS.md#phone-access).

These places mirror the list. Change them in the same change:

| Mirror | What holds it |
| --- | --- |
| Handlers in `src/main/ipc/` | `tsc`, through `registerIpcGroups` |
| `bridgeGroup` maps in `src/preload/index.ts` | `tsc`, and `src/main/ipc-channel-coverage.test.ts` |
| Hand-written calls in `src/preload/index.ts` | only `src/main/ipc-channel-coverage.test.ts` |
| `src/renderer/src/preview/mock-marion.ts` | `tsc`, for the types only |

The mock is a product surface: the preview and every Storybook story run on it. A mock method that
returns an empty array passes the types and makes a story that shows nothing. Give it real behaviour.

## Shipped formats

- Never change the meaning of a format that a shipped build wrote to a file or the database, such as a
  transfer archive or a `marion.workflow` file. Add an optional field or a new format version. Do not
  use the application version as a format version.
- The `src/team-protocol/*-v1.ts` files are limits, types and decoders that the app itself uses. No Team
  API server is in this repository.
- A workflow change that an older build cannot show or run (a new node kind, field value, limit or graph
  rule) raises `WORKFLOW_FORMAT` and adds a rule to `WORKFLOW_FORMAT_RULES`
  (`src/ipc-workflow-format.ts`). Put new step data in `fields`, not in a new node, edge or stroke
  property. Add a fixture with the new data to `scripts/workflow-format-e2e.ts` and run
  `bun run test:workflow-format`.
