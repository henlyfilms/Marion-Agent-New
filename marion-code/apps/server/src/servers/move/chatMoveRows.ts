// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import { ThreadId } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BUILD_MIGRATION_HEAD } from "../../persistence/databaseMigrationHead.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../../orchestration-v2/ProjectionStore.ts";
import { ChatMoveError } from "./chatMovePackage.ts";

type Row = Record<string, string | number | null>;

interface MovedTable {
  readonly table: string;
  /** Rows of the chat that name no chat themselves, or name it in another column. */
  readonly owner?: "transfer" | "provider-thread";
  /** Several chats can share these, so an existing row here always wins. */
  readonly shared?: true;
}

/**
 * The stored state of a chat. The event log loses its old events after about a day, so these rows
 * are the only complete record.
 */
export const MOVED_TABLES: ReadonlyArray<MovedTable> = [
  { table: "orchestration_v2_projection_threads" },
  { table: "orchestration_v2_projection_runs" },
  { table: "orchestration_v2_projection_run_attempts" },
  { table: "orchestration_v2_projection_nodes" },
  { table: "orchestration_v2_projection_subagents" },
  { table: "orchestration_v2_projection_provider_sessions", shared: true },
  { table: "orchestration_v2_projection_provider_threads", owner: "provider-thread" },
  { table: "orchestration_v2_projection_provider_turns" },
  { table: "orchestration_v2_projection_runtime_requests" },
  { table: "orchestration_v2_projection_messages" },
  { table: "orchestration_v2_projection_plans" },
  { table: "orchestration_v2_projection_turn_items" },
  { table: "orchestration_v2_turn_item_positions" },
  { table: "orchestration_v2_projection_checkpoint_scopes" },
  { table: "orchestration_v2_projection_checkpoints" },
  { table: "orchestration_v2_projection_context_handoffs" },
  { table: "orchestration_v2_projection_context_transfers", owner: "transfer" },
  { table: "mcp_app_model_context" },
];

/** Tables that name a chat and stay on their computer, with the reason. */
export const TABLES_THAT_STAY: Readonly<Record<string, string>> = {
  agent_feedback: "reports about this computer",
  chat_moves: "the moves themselves",
  orchestration_v2_command_receipts: "retries of commands sent to this computer",
  orchestration_v2_effect_outbox: "work for this computer; a move waits until none is left",
  orchestration_v2_events: "replaced by orchestration_events",
  orchestration_v2_legacy_imports: "an import that ran here",
  orchestration_v2_projection_provider_session_bindings: "running programs of this computer",
  orchestration_v2_projection_thread_item_counts: "kept by triggers",
  orchestration_v2_projection_turn_item_counts: "kept by triggers",
  orchestration_v2_thread_launch_workflows: "starts that ran here",
  pending_settle_scripts: "scripts of this computer",
  projection_thread_messages: "the old format, already converted",
  projection_thread_pull_requests: "the old format, already converted",
  projection_thread_sessions: "the old format, already converted",
  projection_threads: "the old format, already converted",
  provider_session_runtime: "running programs of this computer",
  scheduled_tasks: "schedules run on the computer that holds them",
  thread_host_launch_options: "folders and secrets of this computer",
  workflow_steps: "workflows run on the computer that holds them",
};

const PAGE = 400;
const CONTENT_PAGE = 5000;
const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      t: Schema.String,
      r: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Null])),
    }),
  ),
);
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const matchOf = (sql: SqlClient.SqlClient, moved: MovedTable, threadIds: ReadonlyArray<string>) => {
  const ids = sql`(SELECT value FROM json_each(${encodeIds(threadIds)}))`;
  switch (moved.owner) {
    case "transfer":
      return sql`(source_thread_id IN ${ids} OR target_thread_id IN ${ids})`;
    case "provider-thread":
      return sql`(thread_id IN ${ids} OR (thread_id IS NULL AND owner_node_id IN (
        SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id IN ${ids}
      )))`;
    default:
      return sql`thread_id IN ${ids}`;
  }
};

/** Both computers must store chats in the same shape, or a move would lose what one side lacks. */
export const chatStoreShape = Effect.fn("chatMove.storeShape")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const shape: Record<string, string> = {
    version: String(ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION),
    migration: String(BUILD_MIGRATION_HEAD),
  };
  for (const { table } of MOVED_TABLES) {
    const columns = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${table}) ORDER BY name
    `;
    shape[table] = columns.map(({ name }) => name).join(",");
  }
  return shape;
});

/** What was said and done in a chat. An update of Marion changes other fields, but not these. */
const CONTENT = [
  ["orchestration_v2_projection_messages", ["$.id", "$.role", "$.text", "$.updatedAt"]],
  ["orchestration_v2_projection_runs", ["$.id", "$.status"]],
  ["orchestration_v2_projection_turn_items", ["$.id", "$.status", "$.updatedAt"]],
] as const;

/** Names what these chats hold, to notice later whether a copy went on by itself. */
export const chatContent = Effect.fn("chatMove.content")(function* (
  threadIds: ReadonlyArray<ThreadId>,
) {
  const sql = yield* SqlClient.SqlClient;
  const content = NodeCrypto.createHash("sha256");
  yield* sql.withTransaction(
    Effect.forEach(
      CONTENT,
      ([table, fields]) =>
        Effect.gen(function* () {
          const values = sql.csv(fields.map((field) => sql`json_extract(payload_json, ${field})`));
          for (let offset = 0; ; offset += CONTENT_PAGE) {
            const rows = yield* sql<{ readonly line: string }>`
              SELECT json_array(thread_id, ${values}) AS line FROM ${sql(table)}
              WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(threadIds)}))
              ORDER BY thread_id, json_extract(payload_json, '$.id')
              LIMIT ${CONTENT_PAGE} OFFSET ${offset}
            `;
            content.update(rows.map(({ line }) => `${table} ${line}\n`).join(""));
            if (rows.length < CONTENT_PAGE) return;
          }
        }),
      { discard: true },
    ),
  );
  return content.digest("hex");
});

/** Writes the stored state of these chats, one row on each line. */
export const writeChatRows = Effect.fn("chatMove.writeRows")(function* (
  threadIds: ReadonlyArray<ThreadId>,
  file: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.writeFileString(file, "");
  yield* sql.withTransaction(
    Effect.forEach(
      MOVED_TABLES,
      (moved) =>
        Effect.gen(function* () {
          for (let offset = 0; ; offset += PAGE) {
            const rows = yield* sql<Row>`
              SELECT * FROM ${sql(moved.table)}
              WHERE ${matchOf(sql, moved, threadIds)}
              ORDER BY 1, 2
              LIMIT ${PAGE} OFFSET ${offset}
            `;
            if (rows.length > 0) {
              const lines = rows.map((r) => `${encodeLine({ t: moved.table, r })}\n`).join("");
              yield* fileSystem.writeFileString(file, lines, { flag: "a" });
            }
            if (rows.length < PAGE) return;
          }
        }),
      { discard: true },
    ),
  );
});

export type ChangeRow = (table: string, row: Row) => Row | null;

const decodePayload = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const ENDED_RUNS = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

/** Work that still goes on belongs to the computer that does it. Here it could start by itself. */
const isEnded = (table: string, status: unknown) => {
  if (table === "orchestration_v2_projection_runs") return ENDED_RUNS.has(String(status));
  return table !== "orchestration_v2_projection_runtime_requests" || status !== "pending";
};

/** The columns say whose row it is, but a reader believes the payload, so both must agree. */
const agrees = (table: string, row: Row, payload: Readonly<Record<string, unknown>>) => {
  switch (table) {
    case "orchestration_v2_projection_threads":
      return payload.id === row.thread_id;
    case "orchestration_v2_projection_provider_threads":
      return (payload.appThreadId ?? null) === row.thread_id;
    case "orchestration_v2_projection_context_transfers":
      return (
        payload.sourceThreadId === row.source_thread_id &&
        payload.targetThreadId === row.target_thread_id
      );
    default:
      return payload.threadId === undefined || payload.threadId === row.thread_id;
  }
};

/**
 * Replaces the stored state of `replace` with the rows in `file`. Runs inside the caller's
 * transaction, so a reader sees the chat before or after the move and nothing between.
 */
export const replaceChatRows = Effect.fn("chatMove.replaceRows")(function* (input: {
  readonly file: string;
  readonly replace: ReadonlyArray<ThreadId>;
  readonly change: ChangeRow;
}) {
  const ids = new Set<unknown>(input.replace);
  const refuse = () =>
    new ChatMoveError({
      reason: "refused",
      message:
        "What arrived does not belong to this chat alone, or it is not finished. The chat stays where it is.",
    });
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const known = new Map(MOVED_TABLES.map((moved) => [moved.table, moved]));
  for (const moved of MOVED_TABLES.toReversed()) {
    if (moved.shared === true || moved.owner === "transfer") continue;
    yield* sql`DELETE FROM ${sql(moved.table)} WHERE ${matchOf(sql, moved, input.replace)}`;
  }
  const exists = (threadId: Row[string] | undefined) =>
    sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId ?? null}`.pipe(
      Effect.map((rows) => rows.length > 0),
    );
  /** False for a row that changes another chat of this computer, which stays as it is here. */
  const belongs = Effect.fnUntraced(function* (moved: MovedTable, row: Row) {
    if (moved.owner === "transfer") {
      if (!ids.has(row.source_thread_id) && !ids.has(row.target_thread_id)) return yield* refuse();
      const [here] = yield* sql<{ readonly source: string; readonly target: string }>`
        SELECT source_thread_id AS source, target_thread_id AS target
        FROM orchestration_v2_projection_context_transfers
        WHERE context_transfer_id = ${row.context_transfer_id ?? null}
      `;
      if (
        here !== undefined &&
        (here.source !== row.source_thread_id || here.target !== row.target_thread_id)
      ) {
        return yield* refuse();
      }
      return ids.has(row.target_thread_id) || !(yield* exists(row.target_thread_id));
    }
    if (ids.has(row.thread_id)) return true;
    if (moved.owner !== "provider-thread" || row.thread_id !== null) return yield* refuse();
    const owners = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_nodes
      WHERE node_id = ${row.owner_node_id ?? null}
        AND thread_id IN (SELECT value FROM json_each(${encodeIds(input.replace)}))
    `;
    return owners.length > 0 ? true : yield* refuse();
  });
  yield* fileSystem.stream(input.file).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line !== ""),
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        const { t: table, r } = decodeLine(line);
        const moved = known.get(table);
        if (moved === undefined || !(yield* belongs(moved, r))) return;
        if (
          typeof r.payload_json === "string" &&
          !agrees(table, r, decodePayload(r.payload_json))
        ) {
          return yield* refuse();
        }
        const row = input.change(table, r);
        if (row === null) return;
        const statuses =
          typeof row.payload_json === "string" && "status" in row
            ? [row.status, decodePayload(row.payload_json).status]
            : [];
        if (!statuses.every((status) => isEnded(table, status))) return yield* refuse();
        const values = sql.insert(row);
        yield* moved.shared === true
          ? sql`INSERT OR IGNORE INTO ${sql(table)} ${values}`
          : moved.owner === "transfer"
            ? sql`INSERT OR REPLACE INTO ${sql(table)} ${values}`
            : sql`INSERT INTO ${sql(table)} ${values}`;
      }),
    ),
  );
});

/** The chat with everything that lives inside its view: helpers, side chats and their helpers. */
export const chatFamily = Effect.fn("chatMove.family")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string }>`
    WITH RECURSIVE family(thread_id) AS (
      SELECT ${threadId}
      UNION
      SELECT thread.thread_id
      FROM orchestration_v2_projection_threads AS thread
      JOIN family ON json_extract(thread.payload_json, '$.lineage.parentThreadId') = family.thread_id
      WHERE thread.deleted_at IS NULL
        AND (
          json_extract(thread.payload_json, '$.lineage.relationshipToParent') = 'subagent'
          OR json_extract(thread.payload_json, '$.lineage.sideChat') IS 1
          OR json_extract(thread.payload_json, '$.lineage.workflowStep') IS 1
        )
    )
    SELECT thread_id FROM family
  `;
  return rows.map((row) => ThreadId.make(row.thread_id));
});

/** Chats that these chats were branched from: a branch shows the older messages from there. */
export const chatSources = Effect.fn("chatMove.sources")(function* (
  threadIds: ReadonlyArray<ThreadId>,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string }>`
    WITH RECURSIVE source(thread_id) AS (
      SELECT value FROM json_each(${encodeIds(threadIds)})
      UNION
      SELECT json_extract(thread.payload_json, '$.forkedFrom.threadId')
      FROM orchestration_v2_projection_threads AS thread
      JOIN source USING (thread_id)
      WHERE json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
    )
    SELECT source.thread_id FROM source
    JOIN orchestration_v2_projection_threads USING (thread_id)
  `;
  const own = new Set<string>(threadIds);
  return rows.flatMap((row) => (own.has(row.thread_id) ? [] : [ThreadId.make(row.thread_id)]));
});
