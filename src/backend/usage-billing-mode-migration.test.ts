// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase, NewerDatabaseError } from "./marion-database-schema";
import { migration as billingMigration } from "./migrations/0077-usage-billing-mode";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const PREVIOUS = billingMigration.version - 1;
const SOURCES = [15, 46, 66, 70, 73, PREVIOUS];
const WORKFLOW_VERSION = 46;

const USAGE_ROWS: readonly [string, string, string, string][] = [
  ["record-codex", "codex", "gpt-6.2-sol", "unknown"],
  ["record-claude", "claude", "claude-opus-5-5[1m]", "unknown"],
  ["record-router", "openrouter", "anthropic/claude-sonnet-4.5", "api"],
  ["record-router-free", "openrouter", "meta-llama/llama-4:free", "free"],
  ["record-deepseek", "deepseek", "deepseek-chat", "api"],
  ["record-inception", "inception", "mercury-coder", "api"],
  ["record-go", "opencode", "opencode-go/kimi-k2", "subscription"],
  ["record-zen", "opencode", "opencode/claude-sonnet-4-5", "api"],
  ["record-zen-free", "opencode", "opencode/beam-free", "free"],
  ["record-pickle", "opencode", "opencode/big-pickle", "free"],
  ["record-opencode-own", "opencode", "anthropic/claude-sonnet-4-5", "unknown"],
  ["record-ollama", "ollama", "qwen3.5:9b", "free"],
  ["record-ollama-cloud", "ollama", "gpt-oss:120b-cloud", "unknown"],
  ["record-ollama-endpoint", "ollama", "lab/qwen3.5:9b", "unknown"],
  ["record-pi", "pi", "anthropic/claude-opus-5-5", "unknown"],
];

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  migrateUpTo(db, version);
  return db;
}

function migrateUpTo(db: DatabaseSync, version: number): void {
  db.exec(`CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
}

function migrateToBilling(db: DatabaseSync): void {
  if (LATEST_SCHEMA_VERSION > billingMigration.version) migrateUpTo(db, billingMigration.version);
  else migrateMarionDatabase(db);
}

function seed(db: DatabaseSync, version: number): void {
  const insert = db.prepare(`INSERT INTO agent_usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const [index, [record, provider, model]] of USAGE_ROWS.entries())
    insert.run(
      "agent-lead",
      record,
      `s${index}`,
      `turn-${index}`,
      provider,
      model,
      `2026-12-01T09:${String(index).padStart(2, "0")}:05.000Z`,
      JSON.stringify({ uncachedInput: 100 + index, cachedInput: 2000, cacheCreation: null, output: 40 }),
      index % 3 === 0 ? null : 0.01 * index,
      index % 2 === 0 ? null : '{"context":"short"}',
      "2026-12-01T10:00:00.000Z",
    );
  db.exec(`INSERT INTO agent_usage_activity VALUES
    ('agent-lead', 'turn:s0:turn-0', 's0', 'turn-0', 'codex', 'gpt-6.2-sol', 'turn', '2026-12-01T09:00:00.000Z')`);
  if (version >= WORKFLOW_VERSION)
    db.exec(`INSERT INTO workflows (workflow_id, title, graph_revision, created_at, updated_at)
      VALUES ('workflow-1', 'Nightly 界', 2, '2026-11-01', '2026-11-02')`);
}

type Contents = Record<string, Record<string, SQLOutputValue>[]>;

function contents(db: DatabaseSync): Contents {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
       AND name <> 'schema_migrations' AND name NOT LIKE 'agent_memory_search%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}

function withBilling(before: Contents): Contents {
  const modes = new Map(USAGE_ROWS.map(([record, , , mode]) => [record, mode]));
  return {
    ...before,
    agent_usage_records: (before.agent_usage_records ?? []).map((row) => ({
      ...row,
      billing_mode: modes.get(String(row.record_id)) ?? "unknown",
      account_id: null,
    })),
  };
}

function usageColumns(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM pragma_table_info('agent_usage_records')")
    .all()
    .map((row) => String(row.name));
}

function expectHealthy(db: DatabaseSync, version = billingMigration.version): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("usage billing mode migration", () => {
  it.each(SOURCES)("keeps every row from released schema %i and adds only proven billing modes", (version) => {
    const db = databaseAt(version);
    seed(db, version);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateToBilling(db);
    expect(contents(db)).toEqual(withBilling(before));
    expectHealthy(db);
  });

  it("keeps token sums and row counts of every usage row", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const totals = () =>
      db
        .prepare(
          `SELECT COUNT(*) AS rows, SUM(json_extract(tokens_json, '$.uncachedInput')) AS uncached,
             SUM(json_extract(tokens_json, '$.cachedInput')) AS cached, SUM(estimated_cost_usd) AS cost
           FROM agent_usage_records`,
        )
        .get();
    const before = totals();
    migrateToBilling(db);
    expect(totals()).toEqual(before);
  });

  it("rolls back the columns and the marker after a late failure, then retries", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${billingMigration.version}
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${billingMigration.version} failed`);
    expect(contents(db)).toEqual(before);
    expect(usageColumns(db)).not.toContain("billing_mode");
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateToBilling(db);
    expect(contents(db)).toEqual(withBilling(before));
    expectHealthy(db);
  });

  it("keeps the columns and the modes that a development build wrote before the marker", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    billingMigration.up(db, "2026-12-01T00:00:00.000Z");
    db.exec(
      "UPDATE agent_usage_records SET billing_mode = 'subscription', account_id = 'default' WHERE provider = 'codex'",
    );
    const before = contents(db);
    migrateToBilling(db);
    expect(contents(db)).toEqual(before);
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it adds the columns", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.prepare("INSERT INTO schema_migrations VALUES(?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateMarionDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version=46");
    expect(() => migrateMarionDatabase(db)).toThrow("missing version 46");
    expect(contents(db)).toEqual(before);
    expect(usageColumns(db)).not.toContain("billing_mode");
  });

  it("refuses an unknown billing mode in an upgraded and in a new database", () => {
    const upgraded = databaseAt(PREVIOUS);
    seed(upgraded, PREVIOUS);
    migrateMarionDatabase(upgraded);
    const created = new DatabaseSync(":memory:");
    databases.push(created);
    migrateMarionDatabase(created);
    for (const db of [upgraded, created]) {
      const insert = (mode: string) =>
        db
          .prepare(
            `INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at,
               tokens_json, recorded_at, billing_mode) VALUES ('agent-new', ?, 's', 't', 'codex', 'gpt-6.2-sol', 'now', '{}', 'now', ?)`,
          )
          .run(`record-${mode}`, mode);
      insert("api");
      expect(() => insert("credits")).toThrow(/CHECK constraint failed/u);
      expect(db.prepare("SELECT billing_mode FROM agent_usage_records WHERE agent_id = 'agent-new'").all()).toEqual([
        { billing_mode: "api" },
      ]);
      expectHealthy(db, LATEST_SCHEMA_VERSION);
    }
  });
});
