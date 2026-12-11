// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateMarionDatabase } from "./marion-database-schema";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
  return db;
}

const THREADS = [
  ["marion-thread-agent-reporter", "agent-reporter"],
  ["marion-thread-agent-builder", "agent-builder"],
] as const;

function workRun(id: string, status: string) {
  return JSON.stringify({
    id: `work-run:${id}`,
    itemType: "work_run",
    workRun: { id, kind: "coder", provider: "claude", status, title: `Run ${id}` },
  });
}

function seedMessages(db: DatabaseSync): void {
  const thread = db.prepare(
    `INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
     VALUES (?, ?, 'Chat', NULL, '2026-10-01T09:00:00.000Z', '2026-10-01T09:00:00.000Z', 1)`,
  );
  const message = db.prepare(
    `INSERT INTO projection_thread_messages
       (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence)
     VALUES (?, ?, 'turn-1', ?, 'completed', ?, ?, ?, ?, 2)`,
  );
  for (const [index, [threadId, agentId]] of THREADS.entries()) {
    thread.run(threadId, agentId);
    message.run(threadId, `${agentId}-text`, "assistant", null, `2026-10-01T10:00:0${index}.000Z`, 0, "{}");
    message.run(
      threadId,
      `work-run:${agentId}`,
      "system",
      "work_run",
      `2026-10-01T10:01:0${index}.000Z`,
      1,
      workRun(agentId, index === 0 ? "running" : "completed"),
    );
  }
}

function contents(db: DatabaseSync) {
  return {
    threads: db.prepare("SELECT * FROM projection_threads ORDER BY thread_id").all(),
    messages: db.prepare("SELECT * FROM projection_thread_messages ORDER BY thread_id, message_id").all(),
  };
}

function workRunIndex(db: DatabaseSync) {
  return db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'thread_messages_work_runs'")
    .all()
    .map((row) => String(row.sql));
}

const WORK_RUNS_QUERY =
  "SELECT message_id FROM projection_thread_messages WHERE item_type = 'work_run' ORDER BY created_at DESC";

function workRunPlan(db: DatabaseSync): string[] {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${WORK_RUNS_QUERY}`)
    .all()
    .map((step) => String(step.detail));
}

function expectUpgraded(db: DatabaseSync, before: ReturnType<typeof contents>): void {
  expect(contents(db)).toMatchObject(before);
  expect(workRunIndex(db)).toHaveLength(1);
  expect(workRunPlan(db).some((detail) => detail.includes("thread_messages_work_runs"))).toBe(true);
  expect(db.prepare(WORK_RUNS_QUERY).all()).toEqual([
    { message_id: "work-run:agent-builder" },
    { message_id: "work-run:agent-reporter" },
  ]);
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 74 });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("work run index migration", () => {
  it.each([8, 40, 71])("upgrades v%i and keeps every thread and message", (version) => {
    const db = databaseAt(version);
    seedMessages(db);
    const before = contents(db);
    migrateMarionDatabase(db);
    expectUpgraded(db, before);
    if (version === 71) expect(contents(db)).toEqual(before);
  });

  it("rolls back the index and the marker after a failure, then retries", () => {
    const db = databaseAt(71);
    seedMessages(db);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version = 72
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow("migration to version 72 failed");
    expect(workRunIndex(db)).toEqual([]);
    expect(contents(db)).toEqual(before);
    expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 72").all()).toEqual([]);
    db.exec("DROP TRIGGER fail_marker");
    migrateMarionDatabase(db);
    expectUpgraded(db, before);
  });

  it("rolls back when the index name is taken, then retries", () => {
    const db = databaseAt(71);
    seedMessages(db);
    const before = contents(db);
    db.exec("CREATE TABLE thread_messages_work_runs (conflict TEXT)");
    expect(() => migrateMarionDatabase(db)).toThrow("migration to version 72 failed");
    expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 72").all()).toEqual([]);
    expect(contents(db)).toEqual(before);
    db.exec("DROP TABLE thread_messages_work_runs");
    migrateMarionDatabase(db);
    expectUpgraded(db, before);
  });

  it("rejects newer and incomplete migration histories before it adds the index", () => {
    const db = databaseAt(71);
    seedMessages(db);
    const before = contents(db);
    db.exec("INSERT INTO schema_migrations VALUES(75, 'now')");
    expect(() => migrateMarionDatabase(db)).toThrow("newer than this application supports");
    db.exec("DELETE FROM schema_migrations WHERE version = 75; DELETE FROM schema_migrations WHERE version = 20");
    expect(() => migrateMarionDatabase(db)).toThrow("missing version 20");
    expect(contents(db)).toEqual(before);
    expect(workRunIndex(db)).toEqual([]);
  });

  it("changes nothing on a second start", () => {
    const db = databaseAt(71);
    seedMessages(db);
    migrateMarionDatabase(db);
    const before = contents(db);
    migrateMarionDatabase(db);
    expectUpgraded(db, before);
    expect(contents(db)).toEqual(before);
  });
});
