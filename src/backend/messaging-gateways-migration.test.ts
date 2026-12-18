// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase, NewerDatabaseError } from "./marion-database-schema";
import {
  migration as gatewayMigration,
  MESSAGING_GATEWAY_TABLES_AFTER_MIGRATION,
} from "./migrations/0078-messaging-gateways";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const PREVIOUS = gatewayMigration.version - 1;
const MESSAGING_VERSION = 25;
const SENDERS_VERSION = 51;
const SENDER_MODE_VERSION = 69;
const SOURCES = [15, MESSAGING_VERSION, SENDERS_VERSION, 62, SENDER_MODE_VERSION, 73, PREVIOUS];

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

function migrateToGateways(db: DatabaseSync): void {
  if (LATEST_SCHEMA_VERSION > gatewayMigration.version) migrateUpTo(db, gatewayMigration.version);
  else migrateMarionDatabase(db);
}

function seed(db: DatabaseSync, version: number): void {
  db.prepare(`INSERT INTO projection_agent_memories
    (memory_id, agent_id, text, normalized_text, origin, source_turn_id, created_at, updated_at, last_event_sequence)
    VALUES ('memory-1', 'chief', 'Use the client VPN 界"\\', 'use the client vpn 界"\\', 'manual', NULL,
      '2026-01-01', '2026-01-01', 2)`).run();
  if (version >= MESSAGING_VERSION)
    db.prepare(`INSERT INTO projection_messaging_connections
      (connection_id, platform, workspace_id, workspace_name, enabled, bot_user_id, app_id, orchestrator_agent_id,
       last_error_code, created_at, updated_at)
      VALUES ('telegram-1', 'telegram', 'B1', 'Family 界', 1, 'UBOT', NULL, 'chief', NULL, '2026-01-02', '2026-01-02')`).run();
  if (version >= SENDERS_VERSION)
    db.prepare(`INSERT INTO projection_messaging_allowed_senders (connection_id, sender_id, kind, name, created_at)
      VALUES ('telegram-1', '42', 'contact', 'Ana 界', '2026-01-03')`).run();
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

function gatewayObjects(db: DatabaseSync) {
  return db
    .prepare("SELECT type, name FROM sqlite_master WHERE tbl_name LIKE 'messaging_gateway_%' ORDER BY name")
    .all();
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
    version: gatewayMigration.version,
  });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("messaging gateways migration", () => {
  it.each(SOURCES)("keeps every row from released schema %i and adds only empty gateway tables", (version) => {
    const db = databaseAt(version);
    seed(db, version);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateToGateways(db);
    expect(contents(db)).toEqual({ ...before, ...MESSAGING_GATEWAY_TABLES_AFTER_MIGRATION });
    expectHealthy(db);
  });

  it("rolls back the tables and the marker after a late failure, then retries", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${gatewayMigration.version}
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${gatewayMigration.version} failed`);
    expect(contents(db)).toEqual(before);
    expect(gatewayObjects(db)).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateToGateways(db);
    expect(contents(db)).toEqual({ ...before, ...MESSAGING_GATEWAY_TABLES_AFTER_MIGRATION });
    expectHealthy(db);
  });

  it("keeps tables and rows that a development build wrote before the marker", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    gatewayMigration.up(db, "2026-12-17T00:00:00.000Z");
    db.exec(`INSERT INTO messaging_gateway_state (connection_id, cursor, channel_id, updated_at)
      VALUES ('telegram-1', '{"offset":7}', NULL, '2026-12-17')`);
    const before = contents(db);
    migrateToGateways(db);
    expect(contents(db)).toEqual(before);
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it creates the tables", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.prepare("INSERT INTO schema_migrations VALUES(?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateMarionDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version=51");
    expect(() => migrateMarionDatabase(db)).toThrow("missing version 51");
    expect(contents(db)).toEqual(before);
    expect(gatewayObjects(db)).toEqual([]);
  });

  it("refuses a row of an unknown connection and an unknown inbox status", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    migrateToGateways(db);
    const inbox = (connectionId: string, status: string) =>
      db
        .prepare(`INSERT INTO messaging_gateway_inbox
          (connection_id, message_key, chat_id, thread_key, sender_id, status, received_at, updated_at)
          VALUES (?, 'm1', '42', '', '42', ?, 'now', 'now')`)
        .run(connectionId, status);
    expect(() => inbox("missing", "received")).toThrow("FOREIGN KEY constraint failed");
    expect(() => inbox("telegram-1", "lost")).toThrow("CHECK constraint failed");
    inbox("telegram-1", "received");
    expect(() => inbox("telegram-1", "queued")).toThrow("UNIQUE constraint failed");
    expectHealthy(db);
  });
});
