# Stats data for a yearly recap ("Wrapped")

The Stats page and a later recap read the same records. No new table or migration was added: every
value comes from tables that exist already.

## Endpoints

| Endpoint | Input | Result |
| --- | --- | --- |
| `marionStats.summary` | `{ range, timeZone }` | `MarionStatsSummary` (the Stats page) |
| `marionStats.agentDetail` | `{ range, timeZone, key }` | `MarionStatsAgentDetail` (one agent) |
| `marionStats.wrapped` | `{ from, to, timeZone }` (`YYYY-MM-DD`, at most 3660 days) | `MarionStatsWrapped` |

Types are in `packages/contracts/src/ipc-marion-stats.ts`. The computation is in
`src/backend/marion-stats/marion-stats-detail.ts`.

## Roles

| Role | Source |
| --- | --- |
| `chat` | A turn in the agent's main thread: the owner chats with the agent. |
| `reporter` | A turn in a task thread (`projection_agent_threads`): the agent works a task. |
| `builder` | A Builder or Cloud work run (`work_run` items in `projection_thread_messages`). |

A turn finds its thread through `projection_turns.turn_id`. If the turn is not there, the provider
session (`projection_provider_sessions.id`) gives the thread. Otherwise the turn counts as `chat`.
Imported stats of the old app count as `chat`.

## `MarionStatsWrapped`

- `rows`: one row for each day × agent × provider × model × role, sorted by day. Fields: `date`,
  `agentKey`, `provider`, `model`, `role`, `turns`, `messagesSent`, `tokens` (`input`, `output`,
  `total`), `durationMs`, `completed`, `failed`, `stopped`, `skillLoads`. At most 50 000 rows;
  `truncated` is true when more exist.
- `agents`: `key`, `agentId`, `name`, `imported`, `activeDays`, `longestStreak`.
- `hourCounts` (24) and `weekdayCounts` (7, Sunday first): sent messages, turns and runs, in the
  given time zone.
- `streak`: `current`, `longest` and `activeDays` in the range.

Sums for a recap: top agent, top provider and top model are sums of `rows` by that field. Busiest
day is the `date` with the most `turns + messagesSent`. Durations: chat and Reporter turns use
`projection_turns.started_at` to `completed_at`; Builder runs use their start and end time.

## Sources

| Table | Gives |
| --- | --- |
| `agent_usage_activity` | turn start, provider, model; sent and received messages |
| `agent_usage_records` | tokens of each turn |
| `projection_turns`, `projection_agent_threads`, `projection_provider_sessions` | role, status, duration |
| `projection_thread_messages` (`work_run`) | Builder runs: status, model, tokens, duration |
| `agent_usage_skill_loads` | skill loads |
| `imported_stat_*` | the old app's stats |

## Not collected

Tool calls are not counted. No table keeps a count of tool calls for each turn; the only record is
in the event log (`orchestration_events`), which is too large to scan for Stats. Counting them needs
a new column or table and a migration.
