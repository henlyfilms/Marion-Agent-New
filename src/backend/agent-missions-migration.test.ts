// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase, NewerDatabaseError } from "./marion-database-schema";
import { migration as missionsMigration } from "./migrations/0076-agent-missions";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const PREVIOUS = missionsMigration.version - 1;
const SOURCES = [8, 15, 46, 66, 70, 73, PREVIOUS];
const USAGE_VERSION = 15;
const WORKFLOW_VERSION = 46;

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

function migrateToMissions(db: DatabaseSync): void {
  if (LATEST_SCHEMA_VERSION > missionsMigration.version) migrateUpTo(db, missionsMigration.version);
  else migrateMarionDatabase(db);
}

function seed(db: DatabaseSync, version: number): void {
  db.exec(`
    INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence)
      VALUES ('agent-lead', NULL, 'claude-opus-5-5', '2026-12-01', 0, '{"id":"agent-lead","name":"Lead 界\\""}', 3);
  `);
  if (version >= USAGE_VERSION)
    db.exec(`
      INSERT INTO agent_usage_records VALUES
        ('agent-lead', 'record-1', 's1', 'turn-1', 'codex', 'gpt-6.2-sol', '2026-12-01T09:00:05.000Z',
         '{"uncachedInput":120,"cachedInput":0,"cacheCreation":0,"output":40}', 0.01, 'estimate', '2026-12-01T09:00:06.000Z');
    `);
  if (version >= WORKFLOW_VERSION)
    db.exec(`
      INSERT INTO workflows (workflow_id, title, graph_revision, created_at, updated_at)
        VALUES ('workflow-1', 'Nightly 界', 2, '2026-11-01', '2026-11-02');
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

function hasMissionTable(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_missions'").get() !== undefined;
}

function expectHealthy(db: DatabaseSync, version = missionsMigration.version): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

const MISSION_ROW = `INSERT INTO agent_missions VALUES ('mission-1', 'agent-lead', 'running',
  '{"objective":"Ship 界"}', '{"turnIds":[]}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`;

describe("agent missions migration", () => {
  it.each(SOURCES)("keeps every row from released schema %i and adds an empty mission table", (version) => {
    const db = databaseAt(version);
    seed(db, version);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateToMissions(db);
    expect(contents(db)).toEqual({ ...before, agent_missions: [] });
    expectHealthy(db);
  });

  it("rolls back the table and the marker after a late failure, then retries", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${missionsMigration.version}
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${missionsMigration.version} failed`);
    expect(contents(db)).toEqual(before);
    expect(hasMissionTable(db)).toBe(false);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateToMissions(db);
    expect(contents(db)).toEqual({ ...before, agent_missions: [] });
    expectHealthy(db);
  });

  it("keeps the table and rows that a development build made before the marker", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    missionsMigration.up(db, "2026-12-01T00:00:00.000Z");
    db.exec(MISSION_ROW);
    const before = contents(db);
    migrateToMissions(db);
    expect(contents(db)).toEqual(before);
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it adds the table", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.prepare("INSERT INTO schema_migrations VALUES(?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateMarionDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version=46");
    expect(() => migrateMarionDatabase(db)).toThrow("missing version 46");
    expect(contents(db)).toEqual(before);
    expect(hasMissionTable(db)).toBe(false);
  });

  it("refuses mission rows that are not JSON, in an upgraded and in a new database", () => {
    const upgraded = databaseAt(PREVIOUS);
    seed(upgraded, PREVIOUS);
    migrateMarionDatabase(upgraded);
    const created = new DatabaseSync(":memory:");
    databases.push(created);
    migrateMarionDatabase(created);
    for (const db of [upgraded, created]) {
      db.exec(MISSION_ROW);
      expect(() =>
        db.exec(
          "INSERT INTO agent_missions VALUES ('mission-2', 'agent-lead', 'draft', 'not json', '{}', 'now', 'now')",
        ),
      ).toThrow(/CHECK constraint failed/u);
      expect(() =>
        db.exec("INSERT INTO agent_missions VALUES ('mission-3', 'agent-lead', 'draft', '{}', 'nope', 'now', 'now')"),
      ).toThrow(/CHECK constraint failed/u);
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_missions").get()).toEqual({ count: 1 });
      expectHealthy(db, LATEST_SCHEMA_VERSION);
    }
  });
});
