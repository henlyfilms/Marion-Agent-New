import type { DatabaseSync } from "node:sqlite";
import { databaseRow, requiredNumberColumn } from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import { LEARNING_SCHEMA_VERSION } from "../learning/learning-database";

const PROPOSALS = "SELECT proposal_id FROM main.learning_proposals WHERE scope = ?1";

interface LearningTable {
  name: string;
  key: readonly string[];
  rows: string;
}

export const LEARNING_TABLES: readonly LearningTable[] = [
  { name: "learning_proposals", key: ["proposal_id"], rows: "scope = ?1" },
  { name: "learning_revisions", key: ["revision_id"], rows: `proposal_id IN (${PROPOSALS})` },
  { name: "learning_edit_checks", key: ["proposal_id"], rows: `proposal_id IN (${PROPOSALS})` },
  { name: "learning_contradictions", key: ["contradiction_id"], rows: "scope = ?1" },
  {
    name: "learning_skill_refinements",
    key: ["proposal_id"],
    rows: `agent_id = ?1 AND proposal_id IN (${PROPOSALS})`,
  },
  {
    name: "learning_provenance",
    key: ["entity_kind", "entity_id"],
    rows: "entity_kind = 'agent-memory' AND entity_id IN (SELECT memory_id FROM pack.projection_agent_memories) AND ?1 IS NOT NULL",
  },
  { name: "learning_review_state", key: ["agent_id"], rows: "agent_id = ?1" },
  { name: "learning_failures", key: [], rows: "agent_id = ?1" },
  { name: "learning_turn_outcomes", key: [], rows: "agent_id = ?1" },
  { name: "learning_chat_messages", key: ["message_key"], rows: "agent_id = ?1" },
];

export function learningMark(db: DatabaseSync, agentId: string): unknown[] {
  const rows = (sql: string) => db.prepare(sql).all(agentId);
  return [
    rows("SELECT * FROM learning_proposals WHERE scope = ? ORDER BY proposal_id"),
    rows("SELECT * FROM learning_review_state WHERE agent_id = ?"),
    ...["learning_failures", "learning_turn_outcomes", "learning_chat_messages"].map((table) =>
      rows(`SELECT count(*) AS total FROM ${table} WHERE agent_id = ?`),
    ),
  ];
}

function withPack<T>(db: DatabaseSync, packPath: string, work: () => T): T {
  db.prepare("ATTACH DATABASE ? AS pack").run(packPath);
  try {
    return withTransaction(db, work);
  } finally {
    db.exec("DETACH DATABASE pack");
  }
}

export function packLearningRows(db: DatabaseSync, agentId: string, packPath: string): void {
  withPack(db, packPath, () => {
    for (const { name, rows } of LEARNING_TABLES) {
      db.exec(`CREATE TABLE pack.${name} AS SELECT * FROM main.${name} WHERE 0`);
      db.prepare(`INSERT INTO pack.${name} SELECT * FROM main.${name} WHERE ${rows}`).run(agentId);
    }
    db.exec("CREATE TABLE pack.move_learning_schema (version INTEGER NOT NULL)");
    db.prepare("INSERT INTO pack.move_learning_schema VALUES (?)").run(LEARNING_SCHEMA_VERSION);
  });
}

export function unpackLearningRows(db: DatabaseSync, agentId: string, packPath: string): void {
  withPack(db, packPath, () => {
    for (const { name, key } of LEARNING_TABLES) {
      const stored = key.map((column) => `stored.${column} IS packed.${column}`).join(" AND ");
      if (key.length === 0) {
        const total = databaseRow(
          db.prepare(`SELECT count(*) AS total FROM main.${name} WHERE agent_id = ?`).get(agentId),
        );
        if (requiredNumberColumn(total ?? {}, "total") > 0) continue;
      }
      db.exec(
        `INSERT INTO main.${name} SELECT * FROM pack.${name} AS packed WHERE ${
          key.length === 0 ? "true" : `NOT EXISTS (SELECT 1 FROM main.${name} AS stored WHERE ${stored})`
        }`,
      );
    }
  });
}

export function forgetLearningRows(db: DatabaseSync, agentId: string, packPath: string): void {
  withPack(db, packPath, () => {
    db.exec(`DELETE FROM main.learning_provenance WHERE entity_kind = 'agent-memory'
      AND entity_id IN (SELECT memory_id FROM pack.projection_agent_memories)`);
    db.prepare("DELETE FROM main.learning_contradictions WHERE scope = ?").run(agentId);
    db.prepare("DELETE FROM main.learning_proposals WHERE scope = ?").run(agentId);
    for (const table of ["review_state", "failures", "turn_outcomes", "chat_messages"])
      db.prepare(`DELETE FROM main.learning_${table} WHERE agent_id = ?`).run(agentId);
    db.prepare("DELETE FROM main.learning_vectors WHERE owner_id = ?").run(agentId);
  });
}
