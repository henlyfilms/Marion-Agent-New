# Stats import of the old app

Settings > Import > Import stats from the old app reads the statistics of the old Marion Agent app,
keeps a copy in Downloads, and stores them in this app's database. The Stats page (page rail) shows
them together with this app's own activity.

## Source

The old app keeps its database at `~/Library/Application Support/Marion Agent/marion-agent.db`
(old source: `server/src/env.ts` reads `DB_PATH`; the installed app sets
`DB_PATH=$MARION_APP_DATA/marion-agent.db`, see `docs/marion-agent-reliability-plan.md` of the old
repository). The old Statistics view is `server/src/features/stats.ts` and
`web/src/components/modals/StatsDashboard.tsx`.

## Flow

1. Main opens the file dialog at the old database folder. It accepts `.db` and `.json`. The renderer
   never sends a path.
2. `src/main/marion-stats/old-stats-reader.ts` opens the old database read-only with
   `node:sqlite`. When the old app is closed (no `-wal` file), it opens the file as `immutable`, so
   SQLite makes no `-wal` or `-shm` file next to it. When a `-wal` file exists (the old app runs), it
   opens it read-only and reads the newest rows from the log. It never writes and never copies the
   file.
3. The reader takes the same rows as the old Statistics view: the bots of the desktop workspace user
   that are not hidden and not deleted, their `rows` of kind `message`, and their `agent_sessions`.
   It reads only ids, names, labels, avatar fields, times, roles, usage footers, and run fields. It
   reads no message text, no request text, no secret and no other user.
4. For a database, `MarionStatsService` writes the records to
   `~/Downloads/Marion Agent stats <date>.json` (a free name: `(2)`, `(3)` and so on). If the copy
   fails, the import still completes and the result says so.
5. `MarionStatsStore` writes the records in one transaction (migration 73 tables). Each key comes
   from the old ids, so a second import of the same database or of its `.json` copy adds nothing.

## Export file

Version 1, decoded with `MarionStatsExport` (Effect Schema) in
`src/backend/marion-stats/marion-stats-export.ts`. The limit is 256 MB.

```json
{
  "format": "marion-agent-stats",
  "version": 1,
  "exportedAt": "2026-11-30T09:00:00.000Z",
  "agents": [
    {
      "id": "bot_…",
      "name": "Barry",
      "label": "Helper",
      "kind": "agent",
      "avatar": { "shape": "marionberry", "color": "violet", "stemColor": "#4f8a3a", "glow": true }
    }
  ],
  "messages": [
    {
      "agentId": "bot_…",
      "chat": 2,
      "seq": 41,
      "at": 1764061200000,
      "kind": "reply",
      "usage": [{ "provider": "local", "model": "qwen3", "label": "Qwen 3", "input": 1200, "output": 300 }]
    }
  ],
  "runs": [
    {
      "id": "…",
      "agentId": "bot_…",
      "provider": "codex",
      "kind": "ask_subscription",
      "status": "completed",
      "folderPath": "/Users/…/Code/app",
      "folderLabel": null,
      "model": "gpt-6.2-sol",
      "modelLabel": "GPT-6.2 Sol",
      "tokensIn": 10000,
      "tokensOut": 2000,
      "startedAt": 1764068400000,
      "endedAt": 1764068700000,
      "durationMs": 300000
    }
  ]
}
```

`kind` of a message is `sent` (role `user`, not from a bot or a routine), `reply` (role
`assistant`, with its usage footer) or `other`. Times are milliseconds since 1970.

## Storage

Migration 73 (`0073-imported-stats.ts`) adds three tables. It changes no other table.

| Table | Key | Rows |
| --- | --- | --- |
| `imported_stat_agents` | `source_id` | name, label, kind, avatar fields, import time |
| `imported_stat_messages` | `source_agent_id, chat, seq` | kind, time, usage footer (JSON) |
| `imported_stat_runs` | `source_id` | provider, kind, status, folder, model, tokens, times, duration |

A re-import updates the rows in place. A row that the old app deleted after an earlier import
stays. Deleting an agent in this app does not delete imported stats.

## The Stats page

`src/backend/marion-stats/marion-stats-summary.ts` is a port of the old `computeStats` and keeps its
rules: the streak uses the whole history, the range only narrows the totals and charts; a
`subscription_bot` run does not add its tokens twice; a running run counts its time up to now; only
`local` replies count as runs of the chat models. Days use the time zone that the renderer sends.

`marion-stats-records.ts` joins three sources into one list:

- Imported records. Old provider `gemini` shows as `antigravity`. An old bot that the bots import
  brought in (`marion-import-ledger-v1.json`, key `marion-agent-export:agent:<bot id>`) shows as
  that agent, when it still exists. Other old bots show with their old name and avatar and the
  "Old app" badge.
- This app's messages: `agent_usage_activity` rows of kind `user` (sent) and `assistant` (reply).
- This app's turns: `agent_usage_activity` rows of kind `turn` and the token counts of
  `agent_usage_records`, one entry for each turn, provider and model. A turn counts as a run of its
  provider and model, and its session counts as a chat. It does not count as an agent run in the
  daily chart, because the message already counts.

- This app's coder work runs: `work_run` messages of `projection_thread_messages`, found through the
  partial index of migration 72 (`thread_messages_work_runs`), so the page does not read the whole
  table. Each one counts as an agent run, with its status, folder, model, duration and the token
  counts of its usage card when it has one. Provider `gemini` shows as `antigravity`.

This app records activity and tokens only since migration 15 ran on this Mac; the footer of the page
shows that date. Agents that this app deleted are left out, as the old view left out deleted bots.

## Checks

- `bun scripts/marion-stats-import-e2e.ts` builds an old database with the old schema, imports it,
  compares the totals for 7 days, 30 days and all time with the old rules, checks a second import,
  the `.json` round trip, the merge with a linked agent, three refused files, a running old app, and
  that the old database folder is byte-for-byte the same. The report is
  `.marion-build/marion-stats-import-e2e.json`.
- `src/backend/imported-stats-migration.test.ts` is the data-preservation test of migration 73.
- The Mac checks are in [docs/mac-verification.md](../mac-verification.md#stats-import-of-the-old-app).
