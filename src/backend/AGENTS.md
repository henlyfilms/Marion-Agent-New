# `src/backend`

The stores, the SQLite database (`marion-database.ts` and the controllers under `database/`), the
provider clients and `agent-service.ts`. The SQLite file is the source of truth, not a cache.

## Database migrations

- Nothing copies `marion.db` before an upgrade. Every migration is an irreversible production data
  operation: preserve all user data, support every shipped source schema, never depend on a backup.
- Do not add an automatic full-database backup: its time and disk cost has no limit. Make the migration
  itself safe instead.
- Keep each schema change and its `schema_migrations` marker in one transaction. Roll back on any
  error, restore foreign-key enforcement in `finally`, and run the integrity checks before startup
  continues.
- Never edit or delete a migration that may have shipped, including the version 8 baseline. Append the
  next version. See [Frozen migrations](#frozen-migrations).
- Add the new version to `marion-database-schema-history.json`: the parity test fails and prints the
  entry to add. A red test on a recorded version means that a shipped migration changed. Change the
  migration back; do not change its entry, and do not weaken the test.
- A migration change needs data-preservation fixtures for every affected released schema, plus
  failure, rollback, retry, downgrade, missing-version, foreign-key and integrity coverage at the
  stable database boundary.

### Frozen migrations

Each migration is one file in `migrations/`: `<4-digit version>-<name>.ts`, which exports
`migration` with the same `version` and `name`. `migrations/registry.ts` lists them in order.
`bun run check:migrations` compares the folder with the newest `v*` release tag:

- A file that the tag has must not change, move or go away. `registry.ts` and the `migration.ts`
  type are the only exceptions. This includes helpers in a migration file and `runtime-values.ts`.
- A new migration takes a version above the newest released one. Versions are contiguous from 8,
  and names are unique.
- A migration file imports only `node:*`, `@marion/logging`, `./runtime-values`, earlier migrations,
  and types (`import type`) from `./migration`. Copy any other code into the file, so a change to live
  code cannot change a released migration.

Released migrations still import `OpenBotMigration` from `./migration` and `createOpenBotLogger` from
`@openbot/logging`, which resolves to `packages/logging/src/released-migrations.ts` through the
TypeScript `paths` and the Vite and Vitest aliases. Keep these aliases. A new migration uses
`MarionMigration` and `@marion/logging`.

**The check does not see every shipped migration.** `bun run ship:local` installs a build with no tag,
and the owner's database then has its migrations. Treat each migration in a version that `CHANGELOG.md`
lists as shipped, although the check permits a change to it.

To fix a bug in a shipped migration, add a new migration that repairs each database that the bad one
made, and keep it safe for databases that the bad one did not touch. Give it fixtures for every
affected released schema.

### One build path

A new database runs the same migrations as an existing one, from the version 8 baseline. There is no
second schema to update.

### The migration harness

`released-schema-upgrade-migration.test.ts` upgrades the database of every tagged release to the
latest version. The harness (`migration-harness.ts`) puts rows in every table, and the test checks that
each row is kept, or changed as the migration says.

- After a tagged release that changes the schema, run `bun scripts/released-schema-fixtures.ts`. It
  writes `released-schemas/releases.json` from the release tags. Do not edit the file by hand.
- A migration that changes, moves or deletes rows adds a function for its version to `ROW_CHANGES`. The
  function makes the same change on the rows that the test read before the upgrade. A row that only a
  new value can trigger (an active session, a repeated event), or a table whose CHECK ties two columns
  together, needs an entry in `ROW_VALUES`. Do not loosen the comparison.
- Keep the focused migration test of each version: the harness proves that nothing else is lost, not
  every case of one migration.

### Large tables

A real user database is 17 GB: `orchestration_events` 11.9 GB, `provider_history_staging` 2.9 GB, and
`projection_thread_messages`. A migration must finish on that file with the disk that is free.

- Do not rebuild, rewrite every row of, or `VACUUM` because of a large table unless the change needs
  it. Prefer `ADD COLUMN` with no default or a constant default, a new table, or a partial index.
- A `VACUUM` (`vacuumAfterCommit`) needs about two times the file size of free disk. Use it only after a
  migration deletes a large part of the file.
- For a migration that changes a large table, or rewrites or deletes many of its rows, run
  `bun scripts/migration-large-db-e2e.ts --from=<last shipped version>` and report the time, peak disk
  and peak memory of its step. Then add the version to `MEASURED_LARGE_TABLE_CHANGES`. The default is
  1.5 GB; do not run `--full` (17 GB) on the owner's Mac. The parity test does not see a rewrite of data
  only, so check that yourself.
- When you change the replay fold (`database/thread-message-fold.ts`), run
  `bun scripts/thread-event-compaction-e2e.ts`. When you change a delete of activity rows, run
  `bun scripts/thread-event-compaction-activities-e2e.ts`: without the index of migration 70, one
  delete reads the whole table.

[Large-table compaction](../../docs/development-checks.md#large-table-compaction) tells how the app
makes these tables smaller after start.

## Transactions

- Run each SQLite transaction through `withTransaction` (synchronous work) or `withTransactionAsync`
  (work that awaits) in `database/sqlite-transaction.ts`.
- A nested `withTransaction` runs in a savepoint. Its error rolls back only its level and is thrown
  again. To keep the caller's writes, catch the error outside the nested call (see `CrmStore.#decide`).
- `withTransactionAsync` never nests. Use it only on a connection with one user at a time, such as the
  Claude history index.
- Do not remove the outer transaction of `dispatch`, `deleteEventsAndReceipt`,
  `ThreadReplay.rebuildThreadProjection` or the `persist…AndMailbox` methods of `marion-database.ts`,
  although they hold nested ones. Without it, the replay or the mailbox write silently stops being
  atomic. A projection controller does not open a transaction of its own.

## Structure

- `agent-service.ts` and `marion-database.ts` are large facades. Put a new concern in its own controller:
  one class per file, `<Name>Options` and `<Name>`, `readonly #` fields, a constructor that only assigns,
  no import of the facade and no barrel file.
- A database controller holds the core object and reads `.connection` at each use. A cached handle
  silently addresses a closed database after `close()`.
- `mailbox-store.ts` owns mailbox state and database writes. `attachment-files.ts` owns draft and
  transfer file operations; it must not import `MailboxStore` or write database state. Keep the staged
  generated-attachment map in the store, and apply it to mailbox state only after the atomic
  conversation and mailbox commit succeeds. Complete a deletion-outbox entry in the store, after the
  file is removed.

## The database host process

`agent-data/agent-database-host.ts` is the entry of a separate process, and the only file that touches
the agents' shared SQLite files.

- Its runtime imports are only `node:*` and `effect`. Every repository import in it is an
  `import type`. This keeps Electron and `marion.db` out, and lets a test run the `.ts` source under
  real `node`.
- Keep it a process, not a worker thread: SQLite can block inside one statement, so only the
  end of the process stops it. The supervisor kills the host at the deadline and sends the queued work
  to a new one. In a packaged build it is an Electron `utilityProcess`, because the `runAsNode` fuse is
  off.
