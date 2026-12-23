import type { DatabaseSync } from "node:sqlite";

export const COLLAPSE_WHITESPACE_FUNCTION = "marion_collapse_whitespace";

export const LOWERCASE_FUNCTION = "marion_lowercase";

export function registerDatabaseFunctions(db: DatabaseSync): void {
  db.function(COLLAPSE_WHITESPACE_FUNCTION, { deterministic: true }, (value) =>
    typeof value === "string" ? value.replace(/\s+/gu, " ") : value,
  );
  db.function(LOWERCASE_FUNCTION, { deterministic: true }, (value) =>
    typeof value === "string" ? value.toLocaleLowerCase() : value,
  );
}
