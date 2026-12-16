// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LEARNING_SCHEMA_VERSION, prepareLearningDatabase } from "./learning-database";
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
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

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
});
