import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_host_launch_options (
      thread_id TEXT PRIMARY KEY,
      options_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
