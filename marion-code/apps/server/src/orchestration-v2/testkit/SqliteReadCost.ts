import * as NodeSqlite from "node:sqlite";

type CompiledStatement = readonly [string, ReadonlyArray<unknown>];

export const canCountVmSteps =
  typeof (NodeSqlite.StatementSync.prototype as { stat?: unknown }).stat === "function";

export function vmSteps(
  database: NodeSqlite.DatabaseSync,
  statements: ReadonlyArray<CompiledStatement>,
): number {
  return statements.reduce((steps, [query, params]) => {
    const statement = database.prepare(query);
    statement.all(...(params as ReadonlyArray<NodeSqlite.SQLInputValue>));
    return steps + statement.stat("vmStep");
  }, 0);
}

export function fullScans(
  database: NodeSqlite.DatabaseSync,
  statements: ReadonlyArray<CompiledStatement>,
  tables: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return statements.flatMap(([query, params]) =>
    database
      .prepare(`EXPLAIN QUERY PLAN ${query}`)
      .all(...(params as ReadonlyArray<NodeSqlite.SQLInputValue>))
      .map((row) => String(row.detail))
      .filter((detail) => tables.some((table) => detail === `SCAN ${table}`))
      .map((detail) => `${detail}\n${query}`),
  );
}
