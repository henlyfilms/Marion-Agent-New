import { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../database/sqlite-transaction";

export const LEARNING_DATABASE_FILE = "learning.db";
export const LEARNING_SCHEMA_VERSION = 1;

const LEARNING_SCHEMA_SQL = `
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

export function prepareLearningDatabase(db: DatabaseSync): DatabaseSync {
  db.exec("PRAGMA foreign_keys = ON");
  const version = schemaVersion(db);
  if (version > LEARNING_SCHEMA_VERSION) throw new NewerLearningDatabaseError(version);
  if (version < LEARNING_SCHEMA_VERSION)
    withTransaction(db, () => {
      db.exec(LEARNING_SCHEMA_SQL);
      db.exec(`PRAGMA user_version = ${LEARNING_SCHEMA_VERSION}`);
    });
  return db;
}

export function openLearningDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    return prepareLearningDatabase(db);
  } catch (error) {
    db.close();
    throw error;
  }
}
