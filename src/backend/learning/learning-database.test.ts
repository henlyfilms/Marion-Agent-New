// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  LEARNING_SCHEMA_VERSION,
  NewerLearningDatabaseError,
  openLearningDatabase,
  prepareLearningDatabase,
} from "./learning-database";
import { LearningStore } from "./learning-store";

const RELEASED_V1_SQL = `
  CREATE TABLE IF NOT EXISTS learning_proposals (
    proposal_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    target TEXT NOT NULL CHECK(target IN ('memory', 'skill', 'lesson')),
    operation TEXT NOT NULL CHECK(operation IN ('add', 'update', 'merge', 'retire', 'confirm', 'promote')),
    target_id TEXT,
    text TEXT NOT NULL CHECK(length(text) <= 600),
    reason TEXT NOT NULL CHECK(length(reason) <= 200),
    evidence_json TEXT NOT NULL,
    signal TEXT NOT NULL CHECK(signal IN ('explicit', 'correction', 'verified_outcome', 'repeated_failure', 'consolidation', 'expiry')),
    durability TEXT NOT NULL CHECK(durability IN ('durable', 'semi', 'ephemeral')),
    confidence INTEGER NOT NULL CHECK(confidence BETWEEN 0 AND 100),
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'applied', 'rejected', 'rolled_back', 'expired', 'blocked')),
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS learning_proposals_status ON learning_proposals(status, created_at);
  CREATE INDEX IF NOT EXISTS learning_proposals_fingerprint ON learning_proposals(scope, fingerprint);
  CREATE TABLE IF NOT EXISTS learning_revisions (
    revision_id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL REFERENCES learning_proposals(proposal_id) ON DELETE CASCADE,
    entity_kind TEXT NOT NULL CHECK(entity_kind IN ('agent-memory', 'universal-memory', 'skill')),
    entity_id TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    applied_at TEXT NOT NULL,
    rolled_back_at TEXT
  );
  CREATE INDEX IF NOT EXISTS learning_revisions_proposal ON learning_revisions(proposal_id);
  CREATE TABLE IF NOT EXISTS learning_provenance (
    entity_kind TEXT NOT NULL CHECK(entity_kind IN ('agent-memory', 'universal-memory', 'skill')),
    entity_id TEXT NOT NULL,
    source_proposal_id TEXT,
    durability TEXT NOT NULL CHECK(durability IN ('durable', 'semi', 'ephemeral')),
    last_confirmed_at TEXT NOT NULL,
    sources INTEGER NOT NULL CHECK(sources >= 1),
    expires_at TEXT,
    PRIMARY KEY(entity_kind, entity_id)
  );
`;

const databases: DatabaseSync[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const V3_TABLES = [
  "learning_proposals",
  "learning_revisions",
  "learning_provenance",
  "learning_review_state",
  "learning_review_days",
  "learning_failures",
  "learning_turn_outcomes",
  "learning_edit_checks",
  "learning_chat_messages",
] as const;

function tableRows(db: DatabaseSync, table: string): unknown[] {
  return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
}

function releasedV3File(): { db: DatabaseSync; path: string } {
  const folder = mkdtempSync(join(tmpdir(), "marion-learning-v3-"));
  folders.push(folder);
  const path = join(folder, "learning.db");
  const db = new DatabaseSync(path);
  databases.push(db);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(RELEASED_V1_SQL);
  db.exec("PRAGMA user_version = 1");
  prepareLearningDatabase(db, 3);
  db.prepare(
    `INSERT INTO learning_proposals
      (proposal_id, batch_id, scope, target, operation, target_id, text, reason, evidence_json, signal, durability,
       confidence, fingerprint, status, created_at, decided_at, inclusion, site, applied_by, refusal)
     VALUES ('p1', 'b1', 'agent:pip', 'memory', 'add', NULL, 'Fact 界 ✓', 'Said twice.', '{"refs":[],"items":[]}',
       'correction', 'semi', 85, 'agent:pip|memory|add|fact', 'applied', '2026-11-28T12:00:00.000Z',
       '2026-11-28T12:00:00.000Z', 'essential', 'example.com', 'auto', NULL),
       ('p2', 'b2', 'universal', 'lesson', 'add', NULL, 'Lesson: Read the first error.', '', '{}',
       'consolidation', 'durable', 75, 'universal|lesson|add|error', 'blocked', '2026-11-29T12:00:00.000Z',
       '2026-11-29T12:00:00.000Z', NULL, NULL, NULL, 'locked_rule')`,
  ).run();
  db.prepare(
    `INSERT INTO learning_revisions (revision_id, proposal_id, entity_kind, entity_id, before_json, after_json, applied_at)
     VALUES ('r1', 'p1', 'agent-memory', 'm1', NULL, '{"text":"Fact 界 ✓","agentId":"pip"}', '2026-11-28T12:00:00.000Z')`,
  ).run();
  db.prepare(
    `INSERT INTO learning_provenance
      (entity_kind, entity_id, source_proposal_id, durability, last_confirmed_at, sources, expires_at)
     VALUES ('agent-memory', 'm1', 'p1', 'semi', '2026-11-28T12:00:00.000Z', 1, '2026-12-28T12:00:00.000Z')`,
  ).run();
  db.prepare(
    "INSERT INTO learning_review_state (agent_id, last_review_at, last_failure_at) VALUES ('pip', 10, 5)",
  ).run();
  db.prepare("INSERT INTO learning_review_days (day, reviews) VALUES ('2026-12-01', 3)").run();
  db.prepare("INSERT INTO learning_failures (agent_id, fingerprint, at) VALUES ('pip', 'shell:bun:timeout', 7)").run();
  db.prepare("INSERT INTO learning_turn_outcomes (agent_id, at, failed) VALUES ('pip', 8, 1), ('pip', 9, 0)").run();
  db.prepare(
    `INSERT INTO learning_edit_checks
      (proposal_id, verdict, before_turns, before_failures, after_turns, after_failures, checked_at, seen)
     VALUES ('p1', 'kept', 8, 1, 8, 1, '2026-12-01T00:00:00.000Z', 1)`,
  ).run();
  const insertChat = db.prepare(
    `INSERT INTO learning_chat_messages (message_key, agent_id, thread_id, message_id, author, created_at, text)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insertChat.run(
    "pip\u0000\u0000a1",
    "pip",
    null,
    "a1",
    "user",
    "2026-12-01T00:00:00.000Z",
    "The 界 build cache broke.",
  );
  insertChat.run("pip\u0000t1\u0000a2", "pip", "t1", "a2", "assistant", "2026-12-01T00:01:00.000Z", "Fixed the cache.");
  return { db, path };
}

function releasedV1(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(RELEASED_V1_SQL);
  db.exec("PRAGMA user_version = 1");
  db.prepare(
    `INSERT INTO learning_proposals
      (proposal_id, batch_id, scope, target, operation, target_id, text, reason, evidence_json, signal, durability,
       confidence, fingerprint, status, created_at, decided_at)
     VALUES ('p1', 'b1', 'agent:pip', 'memory', 'add', NULL, 'Fact 界 ✓', 'Said twice.', '{"refs":[],"items":[]}',
       'correction', 'semi', 85, 'agent:pip|memory|add|fact', 'applied', '2026-11-28T12:00:00.000Z',
       '2026-11-28T12:00:00.000Z')`,
  ).run();
  db.prepare(
    `INSERT INTO learning_proposals
      (proposal_id, batch_id, scope, target, operation, target_id, text, reason, evidence_json, signal, durability,
       confidence, fingerprint, status, created_at, decided_at)
     VALUES ('p2', 'b2', 'universal', 'lesson', 'add', NULL, 'Lesson: Read the first error.', '', '{}',
       'consolidation', 'durable', 75, 'universal|lesson|add|error', 'pending', '2026-11-29T12:00:00.000Z', NULL)`,
  ).run();
  db.prepare(
    `INSERT INTO learning_revisions (revision_id, proposal_id, entity_kind, entity_id, before_json, after_json, applied_at)
     VALUES ('r1', 'p1', 'agent-memory', 'm1', NULL, '{"text":"Fact 界 ✓","agentId":"pip"}', '2026-11-28T12:00:00.000Z')`,
  ).run();
  db.prepare(
    `INSERT INTO learning_provenance
      (entity_kind, entity_id, source_proposal_id, durability, last_confirmed_at, sources, expires_at)
     VALUES ('agent-memory', 'm1', 'p1', 'semi', '2026-11-28T12:00:00.000Z', 1, '2026-12-28T12:00:00.000Z')`,
  ).run();
  return db;
}

describe("learning database startup", () => {
  it("configures WAL, a busy timeout, normal sync and owner-only file access on reopen", () => {
    const folder = mkdtempSync(join(tmpdir(), "marion-learning-settings-"));
    folders.push(folder);
    const path = join(folder, "learning.db");
    openLearningDatabase(path).close();
    chmodSync(path, 0o644);
    const db = openLearningDatabase(path);
    databases.push(db);
    expect(db.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
    expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    expect(db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(1);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("checks database integrity before using an existing WAL", () => {
    const folder = mkdtempSync(join(tmpdir(), "marion-learning-recovery-"));
    folders.push(folder);
    const path = join(folder, "learning.db");
    const db = openLearningDatabase(path);
    databases.push(db);
    db.exec("CREATE TABLE test_check (n INTEGER CHECK(n >= 0))");
    db.exec("PRAGMA ignore_check_constraints=ON");
    db.exec("INSERT INTO test_check VALUES(-1)");
    expect(existsSync(`${path}-wal`)).toBe(true);
    expect(() => openLearningDatabase(path)).toThrow();
  });
});

describe("learning database upgrade", () => {
  it("keeps every row of a released version 1 file and adds the new columns and tables", () => {
    const db = releasedV1();
    const before = {
      proposals: db.prepare("SELECT * FROM learning_proposals ORDER BY proposal_id").all(),
      revisions: db.prepare("SELECT * FROM learning_revisions").all(),
      provenance: db.prepare("SELECT * FROM learning_provenance").all(),
    };
    prepareLearningDatabase(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: LEARNING_SCHEMA_VERSION });
    const proposals = db.prepare("SELECT * FROM learning_proposals ORDER BY proposal_id").all();
    expect(proposals).toEqual(
      before.proposals.map((row) => ({ ...row, inclusion: null, site: null, applied_by: null, refusal: null })),
    );
    expect(db.prepare("SELECT * FROM learning_revisions").all()).toEqual(before.revisions);
    expect(db.prepare("SELECT * FROM learning_provenance").all()).toEqual(before.provenance);

    const store = new LearningStore(() => db);
    expect(store.proposal("p1")).toMatchObject({ text: "Fact 界 ✓", status: "applied" });
    expect(store.proposal("p1")?.inclusion).toBeUndefined();
    expect(store.uncheckedAutoEdits("agent:pip")).toEqual([]);
    expect(store.pending()).toHaveLength(1);
    expect(store.dropped(10)).toEqual([]);
    store.recordTurnOutcome("pip", 1, true);
    expect(store.outcomesBefore("pip", 2, 0, 8)).toEqual([true]);
    expect(() => db.prepare("UPDATE learning_proposals SET inclusion = 'always'").run()).toThrow();

    prepareLearningDatabase(db);
    expect(db.prepare("SELECT COUNT(*) AS count FROM learning_proposals").get()).toEqual({ count: 2 });
  });

  it("builds a new file at the current version in one step", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    prepareLearningDatabase(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: LEARNING_SCHEMA_VERSION });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'learning_%' ORDER BY name")
      .all()
      .map((row) => row.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "learning_chat_messages",
        "learning_edit_checks",
        "learning_failures",
        "learning_proposals",
        "learning_review_days",
        "learning_review_state",
        "learning_turn_outcomes",
      ]),
    );
  });

  it("upgrades a version 3 file with data to version 4 and keeps every row", () => {
    const { db, path } = releasedV3File();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    const before = new Map(V3_TABLES.map((table) => [table, tableRows(db, table)]));
    const counts = Object.fromEntries(V3_TABLES.map((table) => [table, before.get(table)?.length ?? 0]));
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const reopened = new DatabaseSync(path);
    databases.push(reopened);
    prepareLearningDatabase(reopened);
    expect(reopened.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
    for (const table of V3_TABLES) expect(tableRows(reopened, table)).toEqual(before.get(table));
    expect(Object.fromEntries(V3_TABLES.map((table) => [table, tableRows(reopened, table).length]))).toEqual(counts);
    expect(reopened.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(reopened.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const store = new LearningStore(() => reopened);
    expect(store.searchChat("pip", "cache", 5).map((hit) => hit.messageId)).toEqual(["a2", "a1"]);
    expect(store.proposal("p1")).toMatchObject({ inclusion: "essential", site: "example.com", appliedBy: "auto" });
    expect(store.dropped(5)).toHaveLength(1);
    expect(
      reopened
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?, ?) ORDER BY name")
        .all("learning_channel_cursors", "learning_contradictions", "learning_skill_refinements", "learning_vectors")
        .map((row) => row.name),
    ).toEqual([
      "learning_channel_cursors",
      "learning_contradictions",
      "learning_skill_refinements",
      "learning_vectors",
    ]);
    expect(() =>
      reopened
        .prepare(
          `INSERT INTO learning_vectors
            (entity_kind, entity_id, owner_id, model, dimensions, content_hash, vector, embedded_at)
           VALUES ('chat', 'k', 'pip', 'm', 4, 'h', ?, 'now')`,
        )
        .run(new Uint8Array(8)),
    ).toThrow();

    prepareLearningDatabase(reopened);
    for (const table of V3_TABLES) expect(tableRows(reopened, table)).toEqual(before.get(table));
  });

  it("rolls the version 4 step back when it fails, so version 3 data stays and a retry works", () => {
    const { db } = releasedV3File();
    db.exec("CREATE TABLE learning_vectors (broken TEXT)");
    expect(() => prepareLearningDatabase(db)).toThrow();
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM learning_chat_messages").get()).toEqual({ count: 2 });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'learning_contradictions'").get(),
    ).toEqual({ count: 0 });
    db.exec("DROP TABLE learning_vectors");
    prepareLearningDatabase(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
  });

  it("refuses a file from a newer version", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec("PRAGMA user_version = 5");
    expect(() => prepareLearningDatabase(db)).toThrow(NewerLearningDatabaseError);
  });
});
