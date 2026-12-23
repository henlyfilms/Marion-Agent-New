# Marion Life, Composio and coder relays

These features are for the one owner of Marion Agent on one Mac. They stay local only: the keys are
in the secure storage of this Mac, and the coding CLIs and folders are on this Mac. There is no
joined-server path.

## Marion Life

Marion Life is the owner's planner at `https://marionberry.app/api/mcp` (JSON-RPC 2.0 over HTTP, the
key in `Authorization: Bearer`). The wire contract is the Marion Life contract of the old app:
`save_agent_sessions` and `archive_deleted_item`, both idempotent, both answer `{ "ok": true }`.

| Part | File |
| --- | --- |
| Key, encrypted with the secret storage | `marion-life-key.json` (`src/main/voice-api-key-store.ts` format) |
| Settings (session sync, heartbeat, key version) | `marion-life-settings-v1.json` |
| Outbox | `marion-life-outbox-v1.json`, `src/main/marion-life-outbox.ts` |
| JSON-RPC client | `src/main/marion-life-client.ts` |
| Service and timers | `src/main/marion-life-service.ts` |
| MCP authorization | `McpServerKeys` in `src/backend/agent/mcp-gateway.ts` |

The planner tools reach agents as the MCP server row `marion-life` (name `marion_life`). The row
holds no key: the MCP gateway adds the key as a bearer token when it hands the server to a provider,
calls a tool or tests the server. The row has one header, `X-Marion-Agent-Key-Version`, a random value
that changes with each new key, so that running sessions restart with the new key. Per-agent access
uses the MCP access of that row.

A planner write whose answer is not clear (a timeout, a 5xx answer) is not retried by Marion Agent.
The prompt rule `MARION_LIFE_RULE` tells each agent with the server to check the planner before it
tries again.

### Outbox rules

- Nothing is queued or sent unless the key is saved, the planner server is on and Session sync is on.
  Session sync is off by default.
- Session records go in batches of at most 20 records and 60,000 bytes (under the 64 KB limit).
- A record is sent only after an explicit `ok: true` answer. Other answers and errors retry after
  30 s, doubling up to 60 minutes. A missing tool (`-32601` or "unknown tool") retries every
  30 minutes, and the other kind of record still goes.
- A deletion goes part by part, and the outbox keeps the number of the next part.
- Sent records are removed after 90 days; unsent session records after 30 days.

### Heartbeat: receiver needed

The contract has no heartbeat tool. `MarionLifeHeartbeatReceiver` in
`src/main/marion-life-records.ts` is the typed adapter; the app uses `NO_HEARTBEAT_RECEIVER`, so the
Heartbeat switch stays off and disabled. To turn it on, Marion Life must first add a tool, for example
`save_agent_heartbeat`, that takes `{ at, app_version, agents, working_agents, pending_outbox }`
(counts only, no text) and answers `{ "ok": true }`. Then add a receiver that calls it through the
same client. Marion Agent does not invent an address for it.

## Composio

Settings > Connections saves Composio as an HTTP MCP server named `composio` with the `x-api-key`
header, like other MCP servers. `src/backend/agent/composio-gate.ts` classifies each Composio call
for the owner approval rules (`owner-approval-rules.ts`): read tools run, write tools need the owner
(`connected-app`), and a meta-tool call that it cannot read needs the owner (`unreadable`).
`request_app_connection` shows a setting card for Settings > Connections.

## Coder relays and cloud sessions

`ask_coder` (`src/backend/agent/personal-tools.ts`, rules in `coder-relay-rules.ts`) starts or
continues a Marion Code thread in a folder of the agent (`src/main/coder-relay.ts`,
`src/main/marion-code/builder-thread-runs.ts`). The providers are Claude, Codex, Antigravity, OpenCode
and Ollama. It never changes the provider; a provider that is off, signed out or at its
usage limit makes the call fail. The first run in a folder needs an approval card, unless the agent
has full access; a prompt that the always-ask rules match always needs one. Approved folders are in
`marion-coder-folders-v1.json`. A run with no progress for 20 minutes
(3 hours while a command or tool still runs) stops (`MARION_BUILDER_STALL_MINUTES` changes this time). Its answer comes back to the agent's chat
as a coder report through the mailbox. Time asleep and time that waits for the owner do not count.

Marion Code starts again after a crash, with waits of 1 to 16 seconds and at most five tries
(`marion-code-service.ts`). Its server continues the cut run as a new run in the same thread, and
`BuilderThreadRuns` follows it. After Marion Agent itself starts again, `CoderRelay.recoverInterrupted`
follows the run in its saved thread; a run that cannot continue gives a report that says so.

`marion-coder-threads-v1.json` has one entry for each folder thread and one for each worktree run
(`builder-thread-index.ts`). `follow_run_id` names the worktree run to continue. After a worktree run
and at the start, `builder-worktree-cleanup.ts` removes a `marion/builder-<runId>` worktree and branch
only when the index recorded it, its commits are in the base branch or the open branch, and nothing in it is
uncommitted.

A teammate's answer waits in `builder-reply-holds.json` until every Builder of the request ends. The hold
stays in the file until the answer is sent.

`start_cloud_session` checks that `claude --help` lists `--cloud`, checks the clone's origin when a
repository is named, asks the owner, and runs `claude --cloud <goal>` in the folder until it prints a
`claude.ai/code` link.

## AI payments

`list_ai_payments` is not in the tool list that agents see. Only Usage > Billing calls it
(`src/main/billing/billing-life.ts`). An older Marion Life answers "missing tool", and Billing says that
Marion Life needs an update. The contract is section 9 of `MARION_AGENT_CONNECTOR.md` in Marion Life.

## Outage notices

`src/main/outage-monitor.ts` reads `net.isOnline()` every 10 seconds and the power events. Two offline
reads, or a sleep of a minute or more, open one outage with one notice. Two online reads, or a
finished turn, close it with one recovery notice. Failures are grouped as runner, network or provider
with `classifyFailure`; only a network failure while offline opens an outage.
