// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase, NewerDatabaseError } from "./marion-database-schema";
import { migration as importedStatsMigration } from "./migrations/0073-imported-stats";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const PREVIOUS = importedStatsMigration.version - 1;
const SOURCES = [8, 15, 16, 46, 66, 68, 70, PREVIOUS];
const USAGE_VERSION = 15;
const WORKFLOW_VERSION = 46;
const STAT_TABLES = ["imported_stat_agents", "imported_stat_messages", "imported_stat_runs"];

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

function migrateToImportedStats(db: DatabaseSync): void {
  if (LATEST_SCHEMA_VERSION > importedStatsMigration.version) migrateUpTo(db, importedStatsMigration.version);
  else migrateMarionDatabase(db);
}

function seed(db: DatabaseSync, version: number): void {
  db.exec(`
    INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence)
      VALUES ('agent-chief', NULL, 'claude-opus-5-5', '2026-03-02', 0, '{"id":"agent-chief","name":"Chief 界\\""}', 4);
  `);
  if (version >= USAGE_VERSION)
    db.exec(`
      INSERT INTO agent_usage_activity VALUES
        ('agent-chief', 'message:m1', '', 'turn-1', 'claude', 'claude-opus-5-5', 'user', '2026-03-02T09:00:00.000Z'),
        ('agent-chief', 'turn:s1:turn-1', 's1', 'turn-1', 'claude', 'claude-opus-5-5', 'turn', '2026-03-02T09:00:01.000Z');
      INSERT INTO agent_usage_records VALUES
        ('agent-chief', 'record-1', 's1', 'turn-1', 'claude', 'claude-opus-5-5', '2026-03-02T09:00:05.000Z',
         '{"uncachedInput":120,"cachedInput":0,"cacheCreation":0,"output":40}', 0.01, 'estimate', '2026-03-02T09:00:06.000Z');
    `);
  if (version >= WORKFLOW_VERSION)
    db.exec(`
      INSERT INTO workflows (workflow_id, title, graph_revision, created_at, updated_at)
        VALUES ('workflow-1', 'Nightly 界', 3, '2026-03-01', '2026-03-02');
    `);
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

function withEmptyStatTables(before: Contents): Contents {
  return { ...before, ...Object.fromEntries(STAT_TABLES.map((table) => [table, []])) };
}

function statTables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'imported_stat_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

function expectHealthy(db: DatabaseSync, version = importedStatsMigration.version): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

function insertStats(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO imported_stat_agents VALUES ('bot-1', 'Barry', 'Helper', 'agent', 'marionberry', '#b474f4', NULL, 1, '2026-11-30T00:00:00.000Z');
    INSERT INTO imported_stat_messages VALUES ('bot-1', 1, 1, 'sent', 1764000000000, '[]');
    INSERT INTO imported_stat_messages VALUES ('bot-1', 1, 2, 'reply', 1764000001000,
      '[{"provider":"local","model":"m","label":"M","input":10,"output":5}]');
    INSERT INTO imported_stat_runs VALUES ('run-1', 'bot-1', 'codex', 'ask', 'completed', '/tmp/project', 'project',
      'gpt-6.2-sol', 'GPT', 100, 50, 1764000000000, 1764000060000, 60000);
  `);
}

describe("imported stats migration", () => {
  it.each(SOURCES)("keeps every row from released schema %i and adds empty stat tables", (version) => {
    const db = databaseAt(version);
    seed(db, version);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateToImportedStats(db);
    expect(contents(db)).toEqual(withEmptyStatTables(before));
    expect(statTables(db)).toEqual(STAT_TABLES);
    expectHealthy(db);
  });

  it("rolls back the tables and the marker after a late failure, then retries", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${importedStatsMigration.version}
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${importedStatsMigration.version} failed`);
    expect(contents(db)).toEqual(before);
    expect(statTables(db)).toEqual([]);
    expect(
      db.prepare("SELECT version FROM schema_migrations WHERE version=?").all(importedStatsMigration.version),
    ).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateToImportedStats(db);
    expect(contents(db)).toEqual(withEmptyStatTables(before));
    expectHealthy(db);
  });

  it("keeps the tables and rows that a development build made before the marker", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    importedStatsMigration.up(db, "2026-11-30T00:00:00.000Z");
    insertStats(db);
    const before = contents(db);
    migrateToImportedStats(db);
    expect(contents(db)).toEqual(before);
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it adds the tables", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.prepare("INSERT INTO schema_migrations VALUES(?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateMarionDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version=46");
    expect(() => migrateMarionDatabase(db)).toThrow("missing version 46");
    expect(contents(db)).toEqual(before);
    expect(statTables(db)).toEqual([]);
  });

  it("refuses a bad kind, glow or usage, in an upgraded and in a new database", () => {
    const upgraded = databaseAt(PREVIOUS);
    seed(upgraded, PREVIOUS);
    migrateMarionDatabase(upgraded);
    const created = new DatabaseSync(":memory:");
    databases.push(created);
    migrateMarionDatabase(created);
    for (const db of [upgraded, created]) {
      insertStats(db);
      expect(() =>
        db.exec("INSERT INTO imported_stat_messages VALUES ('bot-1', 1, 3, 'deleted', 1764000002000, '[]')"),
      ).toThrow(/CHECK constraint failed/u);
      expect(() =>
        db.exec("INSERT INTO imported_stat_messages VALUES ('bot-1', 1, 4, 'sent', 1764000002000, 'not json')"),
      ).toThrow(/CHECK constraint failed/u);
      expect(() =>
        db.exec("INSERT INTO imported_stat_agents VALUES ('bot-2', 'Ada', '', 'agent', NULL, NULL, NULL, 2, 'now')"),
      ).toThrow(/CHECK constraint failed/u);
      expect(() =>
        db.exec("INSERT INTO imported_stat_agents VALUES ('bot-3', 'Ada', '', 'team', NULL, NULL, NULL, 0, 'now')"),
      ).toThrow(/CHECK constraint failed/u);
      expect(db.prepare("SELECT COUNT(*) AS count FROM imported_stat_messages").get()).toEqual({ count: 2 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM imported_stat_runs").get()).toEqual({ count: 1 });
      expectHealthy(db, LATEST_SCHEMA_VERSION);
    }
  });
});
