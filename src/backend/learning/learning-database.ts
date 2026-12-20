import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../database/sqlite-transaction";
import { assertQuickCheckResult } from "../marion-database-schema";

export const LEARNING_DATABASE_FILE = "learning.db";
export const LEARNING_SCHEMA_VERSION = 4;

const LEARNING_SCHEMA_V1_SQL = `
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

const LEARNING_SCHEMA_V2_SQL = `
  ALTER TABLE learning_proposals ADD COLUMN inclusion TEXT CHECK(inclusion IS NULL OR inclusion IN ('essential', 'searchable'));
  ALTER TABLE learning_proposals ADD COLUMN site TEXT CHECK(site IS NULL OR length(site) <= 253);
  ALTER TABLE learning_proposals ADD COLUMN applied_by TEXT CHECK(applied_by IS NULL OR applied_by IN ('auto', 'owner'));
  CREATE TABLE IF NOT EXISTS learning_review_state (
    agent_id TEXT PRIMARY KEY,
    last_review_at INTEGER,
    last_failure_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS learning_review_days (
    day TEXT PRIMARY KEY,
    reviews INTEGER NOT NULL CHECK(reviews >= 0)
  );
  CREATE TABLE IF NOT EXISTS learning_failures (
    agent_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS learning_failures_key ON learning_failures(agent_id, fingerprint, at);
  CREATE TABLE IF NOT EXISTS learning_turn_outcomes (
    agent_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    failed INTEGER NOT NULL CHECK(failed IN (0, 1))
  );
  CREATE INDEX IF NOT EXISTS learning_turn_outcomes_agent ON learning_turn_outcomes(agent_id, at);
  CREATE TABLE IF NOT EXISTS learning_edit_checks (
    proposal_id TEXT PRIMARY KEY REFERENCES learning_proposals(proposal_id) ON DELETE CASCADE,
    verdict TEXT NOT NULL CHECK(verdict IN ('kept', 'reverted', 'unjudged', 'revert_failed')),
    before_turns INTEGER NOT NULL CHECK(before_turns >= 0),
    before_failures INTEGER NOT NULL CHECK(before_failures >= 0),
    after_turns INTEGER NOT NULL CHECK(after_turns >= 0),
    after_failures INTEGER NOT NULL CHECK(after_failures >= 0),
    checked_at TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0, 1))
  );
  CREATE INDEX IF NOT EXISTS learning_edit_checks_verdict ON learning_edit_checks(verdict, checked_at);
  CREATE TABLE IF NOT EXISTS learning_chat_messages (
    message_key TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    thread_id TEXT,
    message_id TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS learning_chat_messages_agent ON learning_chat_messages(agent_id, created_at);
  CREATE VIRTUAL TABLE IF NOT EXISTS learning_chat_search USING fts5(
    text, content='learning_chat_messages', content_rowid='rowid', tokenize='unicode61'
  );
  CREATE TRIGGER IF NOT EXISTS learning_chat_insert AFTER INSERT ON learning_chat_messages BEGIN
    INSERT INTO learning_chat_search(rowid, text) VALUES (new.rowid, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS learning_chat_delete AFTER DELETE ON learning_chat_messages BEGIN
    INSERT INTO learning_chat_search(learning_chat_search, rowid, text) VALUES ('delete', old.rowid, old.text);
  END;
  CREATE TRIGGER IF NOT EXISTS learning_chat_update AFTER UPDATE ON learning_chat_messages BEGIN
    INSERT INTO learning_chat_search(learning_chat_search, rowid, text) VALUES ('delete', old.rowid, old.text);
    INSERT INTO learning_chat_search(rowid, text) VALUES (new.rowid, new.text);
  END;
`;

const LEARNING_SCHEMA_V3_SQL = `
  ALTER TABLE learning_proposals ADD COLUMN refusal TEXT CHECK(refusal IS NULL OR length(refusal) <= 40);
  CREATE INDEX IF NOT EXISTS learning_proposals_refusal ON learning_proposals(decided_at) WHERE refusal IS NOT NULL;
`;

const LEARNING_SCHEMA_V4_SQL = `
  CREATE TABLE IF NOT EXISTS learning_vectors (
    entity_kind TEXT NOT NULL CHECK(entity_kind IN ('agent-memory', 'universal-memory', 'skill', 'chat')),
    entity_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 300),
    dimensions INTEGER NOT NULL CHECK(dimensions BETWEEN 1 AND 8192),
    content_hash TEXT NOT NULL,
    vector BLOB NOT NULL CHECK(length(vector) = dimensions * 4),
    embedded_at TEXT NOT NULL,
    PRIMARY KEY(entity_kind, entity_id, model)
  );
  CREATE INDEX IF NOT EXISTS learning_vectors_owner ON learning_vectors(model, entity_kind, owner_id);
  CREATE TABLE IF NOT EXISTS learning_contradictions (
    contradiction_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('memory', 'skill', 'setting')),
    method TEXT NOT NULL CHECK(method IN ('rule', 'meaning')),
    kept_id TEXT NOT NULL,
    kept_text TEXT NOT NULL CHECK(length(kept_text) <= 600),
    marked_id TEXT NOT NULL,
    marked_text TEXT NOT NULL CHECK(length(marked_text) <= 600),
    action TEXT NOT NULL CHECK(action IN ('retired', 'flagged')),
    proposal_id TEXT REFERENCES learning_proposals(proposal_id) ON DELETE SET NULL,
    detected_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS learning_contradictions_pair ON learning_contradictions(kept_id, marked_id);
  CREATE INDEX IF NOT EXISTS learning_contradictions_detected ON learning_contradictions(detected_at);
  CREATE TABLE IF NOT EXISTS learning_skill_refinements (
    proposal_id TEXT PRIMARY KEY REFERENCES learning_proposals(proposal_id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    skill_id TEXT NOT NULL,
    skill_name TEXT NOT NULL,
    universal INTEGER NOT NULL CHECK(universal IN (0, 1)),
    base_revision INTEGER NOT NULL CHECK(base_revision >= 0),
    description TEXT NOT NULL,
    before_instructions TEXT NOT NULL,
    after_instructions TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('waiting', 'accepted', 'declined', 'stale')),
    decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS learning_skill_refinements_decision ON learning_skill_refinements(decision);
  CREATE TABLE IF NOT EXISTS learning_channel_cursors (
    channel_id TEXT PRIMARY KEY,
    through_sequence INTEGER NOT NULL CHECK(through_sequence >= 0)
  );
`;

const LEARNING_SCHEMA_STEPS: readonly { readonly version: number; readonly sql: string }[] = [
  { version: 1, sql: LEARNING_SCHEMA_V1_SQL },
  { version: 2, sql: LEARNING_SCHEMA_V2_SQL },
  { version: 3, sql: LEARNING_SCHEMA_V3_SQL },
  { version: 4, sql: LEARNING_SCHEMA_V4_SQL },
];

export class NewerLearningDatabaseError extends Error {
  constructor(version: number) {
    super(`The learning database has version ${version}, newer than ${LEARNING_SCHEMA_VERSION}.`);
  }
}

function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  const version = row?.user_version;
  return typeof version === "number" ? version : 0;
}

export function prepareLearningDatabase(db: DatabaseSync, targetVersion = LEARNING_SCHEMA_VERSION): DatabaseSync {
  db.exec("PRAGMA foreign_keys = ON");
  const version = schemaVersion(db);
  if (version > LEARNING_SCHEMA_VERSION) throw new NewerLearningDatabaseError(version);
  for (const step of LEARNING_SCHEMA_STEPS) {
    if (step.version <= version || step.version > targetVersion) continue;
    withTransaction(db, () => {
      db.exec(step.sql);
      db.exec(`PRAGMA user_version = ${step.version}`);
    });
  }
  return db;
}

export function openLearningDatabase(path: string): DatabaseSync {
  const file = path !== ":memory:" && path !== "";
  const check = file && existsSync(`${path}-wal`);
  const db = new DatabaseSync(path);
  try {
    if (file) chmodSync(path, 0o600);
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    if (check)
      assertQuickCheckResult(
        db
          .prepare("PRAGMA quick_check(20)")
          .all()
          .map((row) => row.quick_check),
      );
    return prepareLearningDatabase(db);
  } catch (error) {
    db.close();
    throw error;
  }
}
