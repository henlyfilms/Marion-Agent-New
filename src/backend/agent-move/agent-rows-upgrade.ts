import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { registerDatabaseFunctions } from "../database/database-functions";
import { databaseRow, databaseRows, requiredNumberColumn, requiredStringColumn } from "../database/database-rows";
import { LEARNING_SCHEMA_VERSION, prepareLearningDatabase } from "../learning/learning-database";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase } from "../marion-database-schema";
import { realFiles } from "../real-files";
import { removeTree } from "../remove-tree";
import { LEARNING_TABLES, packLearningRows } from "./agent-learning-rows";
import { packAgentRows } from "./agent-rows";

const { mkdir, rename } = realFiles.promises;

interface PackVersions {
  schema: number;
  learning: number | null;
}

function tables(db: DatabaseSync, schema: string): Set<string> {
  return new Set(
    databaseRows(db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table'`).all()).map((row) =>
      requiredStringColumn(row, "name"),
    ),
  );
}

function versionIn(db: DatabaseSync, table: string): number | null {
  const row = databaseRow(db.prepare(`SELECT version FROM ${table}`).get());
  return row ? requiredNumberColumn(row, "version") : null;
}

function packVersions(packPath: string): PackVersions {
  const db = new DatabaseSync(packPath, { readOnly: true });
  try {
    const present = tables(db, "main");
    const schema = present.has("move_schema") ? versionIn(db, "move_schema") : null;
    if (schema === null) throw new Error("The copy of this bot does not name its version.");
    return { schema, learning: present.has("move_learning_schema") ? versionIn(db, "move_learning_schema") : null };
  } finally {
    db.close();
  }
}

function fill(db: DatabaseSync, packPath: string, wanted: (table: string) => boolean): void {
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare("ATTACH DATABASE ? AS old").run(packPath);
  try {
    const here = tables(db, "main");
    for (const table of tables(db, "old")) {
      if (!here.has(table) || !wanted(table)) continue;
      const columns = databaseRows(db.prepare(`SELECT name FROM pragma_table_info('${table}', 'old')`).all())
        .map((row) => requiredStringColumn(row, "name"))
        .join(", ");
      db.exec(`INSERT OR REPLACE INTO main.${table} (${columns}) SELECT ${columns} FROM old.${table}`);
    }
  } finally {
    db.exec("DETACH DATABASE old");
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function copyMissing(packPath: string, oldPath: string): void {
  const db = new DatabaseSync(packPath);
  try {
    db.prepare("ATTACH DATABASE ? AS old").run(oldPath);
    db.exec("INSERT OR REPLACE INTO main.move_idempotency SELECT key, message_id FROM old.move_idempotency");
    db.exec("DETACH DATABASE old");
  } finally {
    db.close();
  }
}

export async function upgradePackedRows(packPath: string, agentId: string): Promise<void> {
  const from = packVersions(packPath);
  if (from.schema > LATEST_SCHEMA_VERSION || (from.learning ?? 0) > LEARNING_SCHEMA_VERSION)
    throw new Error("The copy of this bot comes from a newer version of Marion Agent.");
  if (from.schema === LATEST_SCHEMA_VERSION && (from.learning ?? LEARNING_SCHEMA_VERSION) === LEARNING_SCHEMA_VERSION)
    return;
  const folder = `${packPath}.${randomUUID()}.partial`;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  try {
    const next = `${folder}/rows.db`;
    const main = new DatabaseSync(`${folder}/main.db`);
    try {
      registerDatabaseFunctions(main);
      migrateMarionDatabase(main, { throughVersion: from.schema });
      fill(main, packPath, (table) => table !== "schema_migrations");
      migrateMarionDatabase(main);
      packAgentRows(main, agentId, next);
    } finally {
      main.close();
    }
    copyMissing(next, packPath);
    if (from.learning !== null) {
      const learning = new DatabaseSync(`${folder}/learning.db`);
      try {
        prepareLearningDatabase(learning, from.learning);
        const names = new Set(LEARNING_TABLES.map(({ name }) => name));
        fill(learning, packPath, (table) => names.has(table));
        prepareLearningDatabase(learning);
        packLearningRows(learning, agentId, next);
      } finally {
        learning.close();
      }
    }
    await rename(next, packPath);
  } finally {
    await removeTree(folder);
  }
}
