import type { DatabaseSync } from "node:sqlite";
import type { MarionMigration } from "./migration";

export const V77_BILLING_MODE_COLUMN_SQL = `ALTER TABLE agent_usage_records ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'unknown'
  CHECK(billing_mode IN ('api', 'subscription', 'free', 'unknown'))`;

export const V77_ACCOUNT_ID_COLUMN_SQL = "ALTER TABLE agent_usage_records ADD COLUMN account_id TEXT";

export const V77_PROVEN_BILLING_MODES_SQL = `
  UPDATE agent_usage_records SET billing_mode = CASE
    WHEN provider = 'openrouter' AND lower(model) LIKE '%:free' THEN 'free'
    WHEN provider IN ('inception', 'deepseek', 'openrouter') THEN 'api'
    WHEN provider = 'opencode' AND (lower(model) LIKE '%free' OR lower(model) = 'opencode/big-pickle') THEN 'free'
    WHEN provider = 'opencode' AND lower(model) LIKE 'opencode-go/%' THEN 'subscription'
    WHEN provider = 'opencode' AND lower(model) LIKE 'opencode/%' THEN 'api'
    WHEN provider = 'ollama' AND instr(model, '/') = 0 AND lower(model) NOT LIKE '%:cloud' AND lower(model) NOT LIKE '%-cloud'
      THEN 'free'
    ELSE billing_mode
  END
  WHERE billing_mode = 'unknown' AND provider IN ('openrouter', 'inception', 'deepseek', 'opencode', 'ollama')`;

function hasColumn(db: DatabaseSync, column: string): boolean {
  return db
    .prepare("SELECT name FROM pragma_table_info('agent_usage_records')")
    .all()
    .some((row) => row.name === column);
}

function addBillingColumns(db: DatabaseSync): void {
  if (!hasColumn(db, "billing_mode")) db.exec(V77_BILLING_MODE_COLUMN_SQL);
  if (!hasColumn(db, "account_id")) db.exec(V77_ACCOUNT_ID_COLUMN_SQL);
  db.exec(V77_PROVEN_BILLING_MODES_SQL);
}

export const migration: MarionMigration = {
  version: 77,
  name: "usage-billing-mode",
  up: addBillingColumns,
};
