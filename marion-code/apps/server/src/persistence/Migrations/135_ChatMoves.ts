import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** One row for each part this computer plays in moving a chat to or from another computer. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS chat_moves (
      move_id TEXT NOT NULL,
      role TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      state TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (move_id, role)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS chat_moves_thread_idx ON chat_moves(thread_id, role, updated_at)
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS chat_moves_state_idx ON chat_moves(role, state)`;
});
