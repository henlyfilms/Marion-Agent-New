import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { databaseRow, databaseRows, requiredStringColumn } from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import { nearestOf, type ScoredId, vectorBytes, vectorFromBytes } from "./semantic-vectors";

export type VectorKind = "agent-memory" | "universal-memory" | "skill" | "chat";

export interface VectorRow {
  readonly kind: VectorKind;
  readonly entityId: string;
  readonly ownerId: string;
  readonly hash: string;
  readonly vector: Float32Array;
}

export interface VectorSearch {
  readonly model: string;
  readonly query: Float32Array;
  readonly limit: number;
  readonly floor: number;
  readonly candidates: number;
}

export interface ChatScopeFilter {
  readonly sql: string;
  readonly params: readonly SQLInputValue[];
}

function blobColumn(row: DynamicRecord, name: string): Uint8Array {
  const value = row[name];
  if (!(value instanceof Uint8Array)) throw new Error(`Invalid SQLite column ${name}.`);
  return value;
}

export class LearningVectorStore {
  readonly #connection: () => DatabaseSync;

  constructor(connection: () => DatabaseSync) {
    this.#connection = connection;
  }

  hashes(kind: VectorKind, model: string): Map<string, string> {
    return new Map(
      databaseRows(
        this.#connection()
          .prepare("SELECT entity_id, content_hash FROM learning_vectors WHERE entity_kind = ? AND model = ?")
          .all(kind, model),
      ).map((row) => [requiredStringColumn(row, "entity_id"), requiredStringColumn(row, "content_hash")]),
    );
  }

  save(model: string, rows: readonly VectorRow[], at: string): void {
    if (rows.length === 0) return;
    const connection = this.#connection();
    withTransaction(connection, () => {
      const upsert = connection.prepare(
        `INSERT INTO learning_vectors
          (entity_kind, entity_id, owner_id, model, dimensions, content_hash, vector, embedded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entity_kind, entity_id, model) DO UPDATE SET owner_id = excluded.owner_id,
           dimensions = excluded.dimensions, content_hash = excluded.content_hash, vector = excluded.vector,
           embedded_at = excluded.embedded_at`,
      );
      for (const row of rows)
        upsert.run(
          row.kind,
          row.entityId,
          row.ownerId,
          model,
          row.vector.length,
          row.hash,
          vectorBytes(row.vector),
          at,
        );
    });
  }

  forget(kind: VectorKind, entityIds: readonly string[]): void {
    if (entityIds.length === 0) return;
    this.#connection()
      .prepare("DELETE FROM learning_vectors WHERE entity_kind = ? AND entity_id IN (SELECT value FROM json_each(?))")
      .run(kind, JSON.stringify(entityIds));
  }

  forgetOtherModels(model: string): number {
    return Number(this.#connection().prepare("DELETE FROM learning_vectors WHERE model <> ?").run(model).changes);
  }

  forgetOwner(ownerId: string): void {
    this.#connection().prepare("DELETE FROM learning_vectors WHERE owner_id = ?").run(ownerId);
  }

  vectorOf(kind: VectorKind, entityId: string, model: string): Float32Array | null {
    const row = databaseRow(
      this.#connection()
        .prepare("SELECT vector FROM learning_vectors WHERE entity_kind = ? AND entity_id = ? AND model = ?")
        .get(kind, entityId, model),
    );
    return row ? vectorFromBytes(blobColumn(row, "vector")) : null;
  }

  latestModel(): string | null {
    const row = this.#connection()
      .prepare("SELECT model FROM learning_vectors ORDER BY embedded_at DESC, rowid DESC LIMIT 1")
      .get();
    return typeof row?.model === "string" ? row.model : null;
  }

  count(model: string): number {
    const row = this.#connection().prepare("SELECT COUNT(*) AS count FROM learning_vectors WHERE model = ?").get(model);
    return typeof row?.count === "number" ? row.count : 0;
  }

  nearest(kind: Exclude<VectorKind, "chat">, owners: readonly string[] | null, search: VectorSearch): ScoredId[] {
    const rows = this.#connection()
      .prepare(
        `SELECT entity_id, vector FROM learning_vectors
         WHERE model = ? AND entity_kind = ? AND dimensions = ?
           AND (? IS NULL OR owner_id IN (SELECT value FROM json_each(?)))
         ORDER BY embedded_at DESC LIMIT ?`,
      )
      .all(
        search.model,
        kind,
        search.query.length,
        owners === null ? null : 1,
        JSON.stringify(owners ?? []),
        search.candidates,
      );
    return nearestOf(search.query, this.#candidates(rows), search.limit, search.floor);
  }

  nearestChat(scope: ChatScopeFilter, search: VectorSearch): ScoredId[] {
    const rows = this.#connection()
      .prepare(
        `SELECT v.entity_id, v.vector FROM learning_vectors v
         JOIN learning_chat_messages m ON m.message_key = v.entity_id
         WHERE v.model = ? AND v.entity_kind = 'chat' AND v.dimensions = ? AND ${scope.sql}
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(search.model, search.query.length, ...scope.params, search.candidates);
    return nearestOf(search.query, this.#candidates(rows), search.limit, search.floor);
  }

  chatWithoutVectors(model: string, limit: number): { key: string; ownerId: string; text: string }[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT m.message_key, m.agent_id, m.text FROM learning_chat_messages m
           LEFT JOIN learning_vectors v ON v.entity_kind = 'chat' AND v.entity_id = m.message_key AND v.model = ?
           WHERE v.entity_id IS NULL ORDER BY m.created_at DESC LIMIT ?`,
        )
        .all(model, limit),
    ).map((row) => ({
      key: requiredStringColumn(row, "message_key"),
      ownerId: requiredStringColumn(row, "agent_id"),
      text: requiredStringColumn(row, "text"),
    }));
  }

  *#candidates(rows: unknown): Generator<{ id: string; vector: Float32Array }> {
    for (const row of databaseRows(rows))
      yield { id: requiredStringColumn(row, "entity_id"), vector: vectorFromBytes(blobColumn(row, "vector")) };
  }
}
