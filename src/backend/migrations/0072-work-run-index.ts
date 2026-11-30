import type { MarionMigration } from "./migration";

export const V72_WORK_RUN_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS thread_messages_work_runs
    ON projection_thread_messages(created_at) WHERE item_type = 'work_run';
`;

export const migration: MarionMigration = {
  version: 72,
  name: "work-run-index",
  up: (db) => db.exec(V72_WORK_RUN_INDEX_SQL),
};
