import { withTransaction } from "../database/sqlite-transaction";
import type { MarionDatabase } from "../marion-database";

export function workflowTransaction<T>(database: MarionDatabase, work: () => T): T {
  return withTransaction(database.connection, work);
}
