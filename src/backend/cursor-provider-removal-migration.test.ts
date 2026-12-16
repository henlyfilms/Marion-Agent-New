// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateMarionDatabase } from "./marion-database-schema";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const APPLIED_AT = "2026-12-10T09:00:00.000Z";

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

const cursorAgent = {
  id: "agent-cursor",
  name: "Scout",
  provider: "cursor",
  model: "composer-2",
  reasoningEffort: "high",
  threadId: "thread-cursor",
  providerAccountId: "a0123456789abcdef",
  pinnedAccountId: "a0123456789abcdef",
  pendingRuntime: { provider: "cursor", model: "auto", reasoningEffort: "medium" },
  backupModels: {
    automatic: true,
    order: [
      { provider: "cursor", model: "auto" },
      { provider: "claude", model: "claude-opus-5-5" },
    ],
  },
  avatarSeed: "agent-cursor",
};

const backupAgent = {
  id: "agent-backup",
  name: "Hal",
  provider: "claude",
  model: "claude-opus-5-5",
  reasoningEffort: "medium",
  threadId: "thread-backup",
  providerAccountId: "default",
  usageLimitReturn: { provider: "cursor", model: "auto", reasoningEffort: "medium" },
  backupModels: { automatic: false, order: [{ provider: "cursor", model: "auto" }] },
  avatarSeed: "agent-backup",
};

const codexAgent = {
  id: "agent-codex",
  name: "Ada",
  provider: "codex",
  model: "gpt-6.2-sol",
  reasoningEffort: "medium",
  threadId: "thread-codex",
  title: "cursor",
  avatarSeed: "agent-codex",
};

function seed(db: DatabaseSync): void {
  const agent = db.prepare(
    `INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence)
     VALUES (?, ?, ?, NULL, ?, ?, 1)`,
  );
  for (const [index, value] of [cursorAgent, backupAgent, codexAgent].entries())
    agent.run(value.id, value.threadId, value.model, index, JSON.stringify(value));
  const thread = db.prepare(
    `INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
     VALUES (?, ?, 'Chat', NULL, '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z', 1)`,
  );
  thread.run("thread-cursor", "agent-cursor");
  thread.run("thread-codex", "agent-codex");
  const session = db.prepare(
    `INSERT INTO projection_provider_sessions
       (id, thread_id, provider, external_session_id, model, effort, state, created_at, updated_at, resume_cursor,
        last_event_sequence)
     VALUES (?, ?, ?, ?, ?, 'medium', ?, '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z', NULL, 1)`,
  );
  session.run("session-cursor-active", "thread-cursor", "cursor", "cursor-1", "composer-2", "active");
  session.run("session-cursor-old", "thread-cursor", "cursor", "cursor-0", "auto", "inactive");
  session.run("session-codex", "thread-codex", "codex", "codex-1", "gpt-6.2-sol", "active");
}

function agents(db: DatabaseSync): Record<string, { model: unknown; agent: unknown }> {
  return Object.fromEntries(
    db
      .prepare("SELECT agent_id, model, agent_json FROM projection_agents ORDER BY agent_id")
      .all()
      .map((row) => [String(row.agent_id), { model: row.model, agent: JSON.parse(String(row.agent_json)) }]),
  );
}

function sessions(db: DatabaseSync) {
  return db
    .prepare("SELECT id, provider, model, state, updated_at FROM projection_provider_sessions ORDER BY id")
    .all()
    .map((row) => ({ ...row }));
}

function expectMoved(db: DatabaseSync): void {
  const {
    providerAccountId: _account,
    pinnedAccountId: _pinned,
    pendingRuntime: _pending,
    ...keptCursorFields
  } = cursorAgent;
  const { usageLimitReturn: _return, ...keptBackupFields } = backupAgent;
  expect(agents(db)).toEqual({
    "agent-cursor": {
      model: "gpt-6.2-sol",
      agent: {
        ...keptCursorFields,
        provider: "codex",
        model: "gpt-6.2-sol",
        reasoningEffort: "medium",
        followsDefaultModel: true,
        followsDefaultEffort: true,
        backupModels: { automatic: true, order: [{ provider: "claude", model: "claude-opus-5-5" }] },
      },
    },
    "agent-backup": {
      model: "claude-opus-5-5",
      agent: { ...keptBackupFields, backupModels: { automatic: false, order: [] } },
    },
    "agent-codex": { model: "gpt-6.2-sol", agent: codexAgent },
  });
  expect(sessions(db)).toEqual([
    {
      id: "session-codex",
      provider: "codex",
      model: "gpt-6.2-sol",
      state: "active",
      updated_at: "2026-11-01T10:00:00.000Z",
    },
    { id: "session-cursor-active", provider: "cursor", model: "composer-2", state: "inactive", updated_at: APPLIED_AT },
    {
      id: "session-cursor-old",
      provider: "cursor",
      model: "auto",
      state: "inactive",
      updated_at: "2026-11-01T10:00:00.000Z",
    },
  ]);
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 74 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("Cursor provider removal migration", () => {
  it("moves Cursor agents to Codex GPT-6.2 Sol, drops Cursor choices and keeps the history", () => {
    const db = databaseAt(73);
    seed(db);
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT, throughVersion: 74 });
    expectMoved(db);
    const again = agents(db);
    migrateMarionDatabase(db, { appliedAt: "2026-12-11T09:00:00.000Z", throughVersion: 74 });
    expect(agents(db)).toEqual(again);
  });

  it("rolls back after a failure, then retries", () => {
    const db = databaseAt(73);
    seed(db);
    const before = { agents: agents(db), sessions: sessions(db) };
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version = 74
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db, { appliedAt: APPLIED_AT })).toThrow("migration to version 74 failed");
    expect({ agents: agents(db), sessions: sessions(db) }).toEqual(before);
    db.exec("DROP TRIGGER fail_marker");
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT, throughVersion: 74 });
    expectMoved(db);
  });

  it("leaves an agent profile that is not an object as it is", () => {
    const db = databaseAt(73);
    db.prepare(
      `INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence)
       VALUES ('agent-odd', NULL, 'auto', NULL, 0, '["cursor"]', 1)`,
    ).run();
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT, throughVersion: 74 });
    expect(
      db
        .prepare("SELECT model, agent_json FROM projection_agents")
        .all()
        .map((row) => ({ ...row })),
    ).toEqual([{ model: "auto", agent_json: '["cursor"]' }]);
  });
});
