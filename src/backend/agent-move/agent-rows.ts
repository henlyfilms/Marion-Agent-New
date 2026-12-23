import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { databaseRow, databaseRows, requiredNumberColumn, requiredStringColumn } from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import { LATEST_SCHEMA_VERSION } from "../marion-database-schema";
import { isRecord } from "../protocol";

const MAILBOX_ROW = "__mailbox__";
const REBASE_FUNCTION = "marion_move_rebase";

const THREADS = `SELECT thread_id FROM projection_threads WHERE agent_id = :agent
  AND thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
  AND thread_id NOT IN (SELECT thread_id FROM projection_messaging_threads)`;
const SESSIONS = `SELECT id FROM projection_provider_sessions WHERE thread_id IN (${THREADS})`;
const MEMORIES = "SELECT memory_id FROM projection_agent_memories WHERE agent_id = :agent";
const ROUTINES = "SELECT routine_id FROM projection_agent_routines WHERE agent_id = :agent";
const RUNS = "SELECT run_id FROM projection_routine_runs WHERE agent_id = :agent";
const MESSAGES = `SELECT message_id FROM projection_mailbox_messages
  WHERE message_id IN (SELECT message_id FROM projection_deliveries WHERE recipient_agent_id = :agent)
  AND json_extract(message_json, '$.channelId') IS NULL`;
const EVENTS = `(aggregate_type IN ('agent-usage', 'agent-threads') AND aggregate_id = :agent)
  OR (aggregate_type = 'agent-memory' AND aggregate_id IN (${MEMORIES}))
  OR (aggregate_type IN ('agent-routine', 'routine-run') AND aggregate_id IN (${ROUTINES}))
  OR (aggregate_type IN ('thread', 'thread-read', 'agent-thread') AND aggregate_id IN (${THREADS}))
  OR (aggregate_type = 'agent-task' AND aggregate_id IN
    (SELECT legacy_task_id FROM projection_agent_threads WHERE agent_id = :agent AND legacy_task_id IS NOT NULL))`;

interface MovedTable {
  name: string;
  key: readonly string[];
  rows: string;
  paths?: readonly string[];
}

export const MOVED_TABLES: readonly MovedTable[] = [
  { name: "projection_threads", key: ["thread_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_provider_sessions", key: ["id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_turns", key: ["turn_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_thread_messages", key: ["thread_id", "message_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_thread_activities", key: ["activity_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_thread_summaries", key: ["summary_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_thread_reads", key: ["thread_id", "member_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_thread_read_baselines", key: ["thread_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_deleted_thread_messages", key: ["thread_id", "message_id"], rows: `thread_id IN (${THREADS})` },
  { name: "projection_pinned_thread_messages", key: ["thread_id", "message_id"], rows: `thread_id IN (${THREADS})` },
  { name: "thread_event_compaction", key: ["thread_id"], rows: `thread_id IN (${THREADS})` },
  { name: "provider_history_imports", key: ["session_id"], rows: `session_id IN (${SESSIONS})` },
  { name: "provider_history_turns", key: ["session_id", "turn_id"], rows: `session_id IN (${SESSIONS})` },
  { name: "provider_history_staging", key: ["session_id", "turn_id", "item_key"], rows: `session_id IN (${SESSIONS})` },
  { name: "projection_agent_memories", key: ["memory_id"], rows: "agent_id = :agent" },
  { name: "projection_agent_routines", key: ["routine_id"], rows: "agent_id = :agent" },
  { name: "projection_routine_triggers", key: ["trigger_id"], rows: `routine_id IN (${ROUTINES})` },
  { name: "projection_routine_runs", key: ["run_id"], rows: "agent_id = :agent" },
  { name: "routine_flow_steps", key: ["step_id"], rows: `run_id IN (${RUNS}) AND agent_id = :agent` },
  { name: "projection_agent_threads", key: ["thread_id"], rows: `thread_id IN (${THREADS})` },
  {
    name: "projection_mailbox_messages",
    key: ["message_id"],
    rows: `message_id IN (${MESSAGES})`,
    paths: ["message_json"],
  },
  {
    name: "projection_deliveries",
    key: ["delivery_id"],
    rows: `recipient_agent_id = :agent AND message_id IN (${MESSAGES})`,
  },
  {
    name: "projection_reactions",
    key: ["agent_id", "message_id", "actor_kind", "actor_agent_id"],
    rows: "agent_id = :agent",
  },
  {
    name: "projection_attachments",
    key: ["attachment_id"],
    rows: `(owner_kind = 'mailbox-message' AND owner_id IN (${MESSAGES}))
      OR (owner_kind = 'generated' AND json_extract(metadata_json, '$.ownerAgentId') = :agent)
      OR (owner_kind = 'thread-message' AND EXISTS (
        SELECT 1 FROM projection_threads AS owner WHERE owner.thread_id IN (${THREADS})
        AND substr(projection_attachments.owner_id, 1, length(owner.thread_id) + 1) = owner.thread_id || ':'))`,
    paths: ["path", "metadata_json"],
  },
  { name: "agent_waits", key: ["wait_id"], rows: "agent_id = :agent" },
  { name: "agent_missions", key: ["mission_id"], rows: "agent_id = :agent" },
  { name: "agent_usage_records", key: ["agent_id", "record_id"], rows: "agent_id = :agent" },
  { name: "agent_usage_checkpoints", key: ["agent_id", "counter_id"], rows: "agent_id = :agent" },
  { name: "agent_usage_activity", key: ["agent_id", "activity_id"], rows: "agent_id = :agent" },
  { name: "agent_usage_skill_loads", key: ["agent_id", "load_id"], rows: "agent_id = :agent" },
];

const HOME_TABLES: readonly MovedTable[] = [
  { name: "routine_flow_links", key: ["link_id"], rows: "from_agent_id = :agent OR to_agent_id = :agent" },
  {
    name: "routine_flow_positions",
    key: ["canvas_agent_id", "node_key"],
    rows: "canvas_agent_id = :agent OR node_key = 'agent:' || :agent",
  },
  { name: "routine_result_destinations", key: ["routine_id"], rows: `routine_id IN (${ROUTINES})` },
  { name: "crm_agent_access", key: ["agent_id"], rows: "agent_id = :agent" },
  { name: "projection_routine_webhooks", key: ["routine_id"], rows: `routine_id IN (${ROUTINES})` },
];

const ARCHIVED_TABLES: readonly Pick<MovedTable, "name" | "rows">[] = [
  { name: "projection_agents", rows: "agent_id = :agent" },
  { name: "agent_memory_selections", rows: `memory_id IN (${MEMORIES})` },
  { name: "orchestration_events", rows: EVENTS },
  {
    name: "orchestration_command_receipts",
    rows: `command_id IN (SELECT command_id FROM orchestration_events WHERE ${EVENTS})`,
  },
  { name: "projection_webhook_receipts", rows: `owner_kind = 'agent' AND routine_id IN (${ROUTINES})` },
  { name: "routine_result_deliveries", rows: "agent_id = :agent" },
  { name: "projection_queue_state", rows: "agent_id = :agent" },
];

export const STAYING_TABLES: readonly string[] = [
  ...HOME_TABLES.map(({ name }) => name),
  ...ARCHIVED_TABLES.map(({ name }) => name),
  "crm_customers",
  "crm_proposals",
  "imported_stat_messages",
  "imported_stat_runs",
  "messaging_gateway_inbox",
  "projection_channel_contexts",
  "projection_channel_memories",
  "projection_channel_routine_runs",
  "projection_channel_routine_triggers",
  "projection_channel_routine_webhooks",
  "projection_channel_routines",
  "projection_direct_messages",
  "projection_direct_reads",
  "projection_direct_threads",
  "projection_messaging_connections",
  "projection_messaging_memories",
  "projection_messaging_pings",
  "projection_messaging_threads",
  "workflow_nodes",
  "workflow_steps",
];

export const PACKED_TABLES: readonly Pick<MovedTable, "name" | "rows">[] = [
  ...MOVED_TABLES,
  ...HOME_TABLES,
  ...ARCHIVED_TABLES,
];

const SEQUENCE_COLUMNS = new Set(["last_event_sequence"]);

export type RowCounts = Record<string, number>;

export interface PackedAgent {
  agentJson: string;
  paused: boolean;
  idempotency: Record<string, string>;
}

export interface PathChange {
  from: string;
  to: string;
}

export interface UnpackOptions {
  paths: readonly PathChange[];
  restored?: boolean;
  adopt: (agent: PackedAgent) => void;
}

function query(sql: string): string {
  return sql.replaceAll(":agent", "?1");
}

function count(db: DatabaseSync, sql: string, ...parameters: SQLInputValue[]): number {
  return requiredNumberColumn(databaseRow(db.prepare(sql).get(...parameters)) ?? {}, "total");
}

function columnNames(db: DatabaseSync, schema: string, table: string): string[] {
  return databaseRows(db.prepare(`SELECT name FROM pragma_table_info('${table}', '${schema}') ORDER BY cid`).all()).map(
    (row) => requiredStringColumn(row, "name"),
  );
}

function rebasePath(path: string, changes: readonly PathChange[]): string {
  for (const { from, to } of changes) {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  }
  return path;
}

export function rebaseStoredPaths(value: string, changes: readonly PathChange[]): string {
  if (!value.startsWith("{")) return rebasePath(value, changes);
  return JSON.stringify(
    JSON.parse(value, (key, entry) =>
      key === "path" && typeof entry === "string" ? rebasePath(entry, changes) : entry,
    ),
  );
}

export function agentRowCounts(db: DatabaseSync, agentId: string): RowCounts {
  return Object.fromEntries(
    PACKED_TABLES.map(({ name, rows }) => [
      name,
      count(db, query(`SELECT count(*) AS total FROM ${name} WHERE ${rows}`), agentId),
    ]),
  );
}

export function agentFingerprint(db: DatabaseSync, agentId: string): string {
  const row = databaseRow(
    db
      .prepare(
        query(`SELECT
          (SELECT agent_json FROM projection_agents WHERE agent_id = :agent) AS agent,
          (SELECT coalesce(max(sequence), 0) FROM orchestration_events WHERE ${EVENTS}) AS event`),
      )
      .get(agentId),
  );
  return JSON.stringify([row?.agent ?? null, row?.event ?? 0, agentRowCounts(db, agentId)]);
}

export function agentMissionMark(db: DatabaseSync, agentId: string): unknown[] {
  return db
    .prepare(
      "SELECT mission_id, state, mission_json, runtime_json FROM agent_missions WHERE agent_id = ? ORDER BY mission_id",
    )
    .all(agentId);
}

export function packAgentRows(
  db: DatabaseSync,
  agentId: string,
  packPath: string,
  schemaVersion = LATEST_SCHEMA_VERSION,
): RowCounts {
  db.prepare("ATTACH DATABASE ? AS pack").run(packPath);
  try {
    return withTransaction(db, () => {
      const counts: RowCounts = {};
      for (const { name, rows } of PACKED_TABLES) {
        db.exec(`CREATE TABLE pack.${name} AS SELECT * FROM main.${name} WHERE 0`);
        const order = name === "orchestration_events" ? " ORDER BY sequence" : " ORDER BY rowid";
        db.prepare(
          query(`INSERT INTO pack.${name} SELECT * FROM main.${name} WHERE ${rows}${orderFor(db, name, order)}`),
        ).run(agentId);
        counts[name] = count(db, `SELECT count(*) AS total FROM pack.${name}`);
      }
      db.exec("CREATE TABLE pack.move_schema (version INTEGER NOT NULL)");
      db.prepare("INSERT INTO pack.move_schema VALUES (?)").run(schemaVersion);
      db.exec("CREATE TABLE pack.move_idempotency (key TEXT PRIMARY KEY, message_id TEXT NOT NULL)");
      db.prepare(
        `INSERT INTO pack.move_idempotency
         SELECT entry.key, entry.value FROM main.projection_queue_state AS state, json_each(state.metadata_json, '$.idempotency') AS entry
         WHERE state.agent_id = ? AND entry.value IN (SELECT message_id FROM pack.projection_mailbox_messages)`,
      ).run(MAILBOX_ROW);
      return counts;
    });
  } finally {
    db.exec("DETACH DATABASE pack");
  }
}

function orderFor(db: DatabaseSync, table: string, order: string): string {
  const sql = databaseRow(
    db.prepare("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
  return /without\s+rowid/iu.test(requiredStringColumn(sql ?? {}, "sql")) ? "" : order;
}

function mappedSequence(column: string): string {
  return `coalesce((SELECT fresh FROM temp.move_sequences WHERE stale <= packed.${column} ORDER BY stale DESC LIMIT 1), 0)`;
}

function insertPacked(db: DatabaseSync, table: MovedTable): void {
  const columns = columnNames(db, "main", table.name);
  if (columns.join() !== columnNames(db, "pack", table.name).join())
    throw new Error(`The table ${table.name} has another layout on this computer.`);
  const value = (column: string) => {
    if (table.paths?.includes(column)) return `${REBASE_FUNCTION}(packed.${column})`;
    const sequence =
      SEQUENCE_COLUMNS.has(column) || (table.name === "thread_event_compaction" && column === "through_sequence");
    return sequence ? mappedSequence(column) : `packed.${column}`;
  };
  const sameKey = table.key.map((column) => `stored.${column} IS packed.${column}`).join(" AND ");
  const sameRow = columns
    .filter((column) => value(column) === `packed.${column}`)
    .map((column) => `stored.${column} IS packed.${column}`)
    .join(" AND ");
  const present = count(
    db,
    `SELECT count(*) AS total FROM pack.${table.name} AS packed JOIN main.${table.name} AS stored ON ${sameKey}`,
  );
  if (present > 0) {
    const same = count(
      db,
      `SELECT count(*) AS total FROM pack.${table.name} AS packed JOIN main.${table.name} AS stored ON ${sameKey} WHERE ${sameRow}`,
    );
    if (same !== present) throw new Error(`This computer already has other data in ${table.name}.`);
  }
  db.exec(
    `INSERT INTO main.${table.name} (${columns.join(", ")}) SELECT ${columns.map(value).join(", ")}
     FROM pack.${table.name} AS packed
     ${present > 0 ? `WHERE NOT EXISTS (SELECT 1 FROM main.${table.name} AS stored WHERE ${sameKey})` : "WHERE true"}
     ORDER BY packed.rowid`,
  );
}

const EVENT_CONTENT = ["command_id", "aggregate_type", "aggregate_id", "event_type", "occurred_at", "payload_json"];

function replaceLeftEvents(db: DatabaseSync): void {
  const changed = count(
    db,
    `SELECT count(*) AS total FROM pack.orchestration_events AS packed
     JOIN main.orchestration_events AS stored ON stored.event_id = packed.event_id
     WHERE NOT (${EVENT_CONTENT.map((column) => `stored.${column} IS packed.${column}`).join(" AND ")})`,
  );
  if (changed > 0) throw new Error("This computer already has other events with the same name.");
  db.exec(`DELETE FROM main.orchestration_command_receipts WHERE command_id IN (
    SELECT command_id FROM pack.orchestration_events WHERE aggregate_type = 'thread')`);
  db.exec(`DELETE FROM main.orchestration_events WHERE event_id IN (
    SELECT event_id FROM pack.orchestration_events WHERE aggregate_type = 'thread')`);
}

function insertEvents(db: DatabaseSync): void {
  replaceLeftEvents(db);
  db.exec(`INSERT INTO main.orchestration_events
      (event_id, command_id, aggregate_type, aggregate_id, event_type, occurred_at, payload_json)
    SELECT event_id, command_id, aggregate_type, aggregate_id, event_type, occurred_at, payload_json
    FROM pack.orchestration_events AS packed
    WHERE NOT EXISTS (SELECT 1 FROM main.orchestration_events AS stored WHERE stored.event_id = packed.event_id)
    ORDER BY sequence`);
  db.exec("CREATE TEMP TABLE move_sequences (stale INTEGER PRIMARY KEY, fresh INTEGER NOT NULL)");
  db.exec(`INSERT INTO temp.move_sequences
    SELECT packed.sequence, stored.sequence FROM pack.orchestration_events AS packed
    JOIN main.orchestration_events AS stored ON stored.event_id = packed.event_id`);
  db.exec(`INSERT INTO main.orchestration_command_receipts
      (command_id, accepted_at, first_sequence, last_sequence, result_json)
    SELECT command_id, accepted_at, ${mappedSequence("first_sequence")}, ${mappedSequence("last_sequence")}, result_json
    FROM pack.orchestration_command_receipts AS packed
    WHERE NOT EXISTS (SELECT 1 FROM main.orchestration_command_receipts AS stored WHERE stored.command_id = packed.command_id)`);
}

function brokenRows(db: DatabaseSync): Map<string, number> {
  return new Map(
    MOVED_TABLES.map(({ name }) => [name, db.prepare(`PRAGMA main.foreign_key_check('${name}')`).all().length]),
  );
}

function dropLeftRows(db: DatabaseSync): void {
  db.exec(`DELETE FROM main.projection_attachments
    WHERE attachment_id IN (SELECT attachment_id FROM pack.projection_attachments)
    AND (owner_kind <> 'mailbox-message' OR owner_id NOT IN (SELECT message_id FROM main.projection_deliveries))`);
  db.exec(`DELETE FROM main.projection_mailbox_messages
    WHERE message_id IN (SELECT message_id FROM pack.projection_mailbox_messages)
    AND message_id NOT IN (SELECT message_id FROM main.projection_deliveries)`);
}

function assertComplete(db: DatabaseSync, agentId: string, brokenBefore: ReadonlyMap<string, number> | null): void {
  for (const { name, key } of MOVED_TABLES) {
    const missing = count(
      db,
      `SELECT count(*) AS total FROM pack.${name} AS packed WHERE NOT EXISTS (
        SELECT 1 FROM main.${name} AS stored WHERE ${key.map((column) => `stored.${column} IS packed.${column}`).join(" AND ")})`,
    );
    if (missing > 0) throw new Error(`${missing} rows of ${name} did not arrive.`);
  }
  const packedEvents = count(db, "SELECT count(*) AS total FROM pack.orchestration_events");
  if (count(db, "SELECT count(*) AS total FROM temp.move_sequences") !== packedEvents)
    throw new Error("Not all events of this bot arrived.");
  if (brokenBefore === null) return;
  for (const [name, total] of brokenRows(db))
    if (total > (brokenBefore.get(name) ?? 0)) throw new Error(`The data of ${agentId} is not complete.`);
}

function packedAgent(db: DatabaseSync, agentId: string): PackedAgent {
  const row = databaseRow(db.prepare("SELECT agent_json FROM pack.projection_agents WHERE agent_id = ?").get(agentId));
  if (!row) throw new Error("The copy does not hold this bot.");
  return {
    agentJson: requiredStringColumn(row, "agent_json"),
    paused: count(db, "SELECT count(*) AS total FROM pack.projection_queue_state WHERE paused = 1") > 0,
    idempotency: Object.fromEntries(
      databaseRows(db.prepare("SELECT key, message_id FROM pack.move_idempotency").all()).map((entry) => [
        requiredStringColumn(entry, "key"),
        requiredStringColumn(entry, "message_id"),
      ]),
    ),
  };
}

class DryRunDone extends Error {}

function unpack(db: DatabaseSync, agentId: string, packPath: string, options: UnpackOptions, dryRun: boolean): void {
  let adopting = false;
  const adopt = (agent: PackedAgent) => {
    adopting = true;
    options.adopt(agent);
  };
  try {
    unpackOnce(db, agentId, packPath, { ...options, restored: false, adopt }, dryRun);
  } catch (error) {
    if (!options.restored || adopting) throw error;
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      unpackOnce(db, agentId, packPath, options, dryRun);
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
}

function unpackOnce(
  db: DatabaseSync,
  agentId: string,
  packPath: string,
  options: UnpackOptions,
  dryRun: boolean,
): void {
  db.function(REBASE_FUNCTION, { deterministic: true }, (value) =>
    typeof value === "string" ? rebaseStoredPaths(value, options.paths) : value,
  );
  db.prepare("ATTACH DATABASE ? AS pack").run(packPath);
  try {
    withTransaction(db, () => {
      const agent = packedAgent(db, agentId);
      const brokenBefore = options.restored ? null : brokenRows(db);
      dropLeftRows(db);
      insertEvents(db);
      for (const table of MOVED_TABLES) insertPacked(db, table);
      db.exec(`UPDATE main.agent_memory_selections SET
          inclusion = packed.inclusion, user_controlled = packed.user_controlled, revision = packed.revision
        FROM pack.agent_memory_selections AS packed
        WHERE packed.memory_id = main.agent_memory_selections.memory_id`);
      mergeQueueState(db, agentId, agent);
      assertComplete(db, agentId, brokenBefore);
      db.exec("DROP TABLE temp.move_sequences");
      if (dryRun) throw new DryRunDone();
      options.adopt(agent);
    });
  } catch (error) {
    if (!(error instanceof DryRunDone)) throw error;
  } finally {
    db.exec("DETACH DATABASE pack");
  }
}

function mergeQueueState(db: DatabaseSync, agentId: string, agent: PackedAgent): void {
  const row = databaseRow(
    db.prepare("SELECT metadata_json FROM main.projection_queue_state WHERE agent_id = ?").get(MAILBOX_ROW),
  );
  const metadata = databaseRow(row ? JSON.parse(requiredStringColumn(row, "metadata_json")) : null) ?? {};
  const idempotency = isRecord(metadata.idempotency) ? metadata.idempotency : {};
  const merged = JSON.stringify({ ...metadata, idempotency: { ...idempotency, ...agent.idempotency } });
  db.prepare(
    `INSERT INTO main.projection_queue_state (agent_id, paused, metadata_json, last_event_sequence) VALUES (?, 0, ?, 0)
     ON CONFLICT(agent_id) DO UPDATE SET metadata_json = excluded.metadata_json`,
  ).run(MAILBOX_ROW, merged);
  if (agent.paused)
    db.prepare(
      `INSERT INTO main.projection_queue_state (agent_id, paused, metadata_json, last_event_sequence) VALUES (?, 1, '{}', 0)
       ON CONFLICT(agent_id) DO UPDATE SET paused = 1`,
    ).run(agentId);
}

export function checkAgentRows(db: DatabaseSync, agentId: string, packPath: string, options: UnpackOptions): void {
  unpack(db, agentId, packPath, options, true);
}

export function unpackAgentRows(db: DatabaseSync, agentId: string, packPath: string, options: UnpackOptions): void {
  unpack(db, agentId, packPath, options, false);
}

export function restoreHomeRows(db: DatabaseSync, packPath: string): string[] {
  const skipped: string[] = [];
  db.prepare("ATTACH DATABASE ? AS pack").run(packPath);
  try {
    withTransaction(db, () => {
      for (const table of HOME_TABLES) {
        const columns = columnNames(db, "main", table.name);
        if (columns.join() !== columnNames(db, "pack", table.name).join()) {
          skipped.push(table.name);
          continue;
        }
        const usable = HOME_CONDITIONS[table.name] ?? "true";
        const sameKey = table.key.map((column) => `stored.${column} IS packed.${column}`).join(" AND ");
        db.exec(`INSERT INTO main.${table.name} (${columns.join(", ")})
          SELECT ${columns.map((column) => (column === "url" ? "NULL" : `packed.${column}`)).join(", ")} FROM pack.${table.name} AS packed
          WHERE ${usable} AND NOT EXISTS (SELECT 1 FROM main.${table.name} AS stored WHERE ${sameKey})`);
      }
      db.exec(`DELETE FROM main.projection_webhook_route_revocations
        WHERE route_id IN (SELECT route_id FROM main.projection_routine_webhooks)`);
    });
  } finally {
    db.exec("DETACH DATABASE pack");
  }
  return skipped;
}

const ROUTINE_HERE = "packed.routine_id IN (SELECT routine_id FROM main.projection_agent_routines)";

const HOME_CONDITIONS: Readonly<Record<string, string>> = {
  projection_routine_webhooks: ROUTINE_HERE,
  routine_flow_links: `${ROUTINE_HERE}
    AND packed.from_agent_id IN (SELECT agent_id FROM main.projection_agents)
    AND packed.to_agent_id IN (SELECT agent_id FROM main.projection_agents)`,
  routine_result_destinations: `${ROUTINE_HERE}
    AND packed.connection_id IN (SELECT connection_id FROM main.projection_messaging_connections)`,
};

export interface WorkflowPlace {
  workflowId: string;
  nodeId: string;
  title: string;
}

export function workflowPlaces(db: DatabaseSync, agentId: string): WorkflowPlace[] {
  return databaseRows(
    db
      .prepare(
        `SELECT node.workflow_id AS workflow_id, node.node_id AS node_id, workflow.title AS title
         FROM workflow_nodes AS node JOIN workflows AS workflow USING (workflow_id) WHERE node.agent_id = ?`,
      )
      .all(agentId),
  ).map((row) => ({
    workflowId: requiredStringColumn(row, "workflow_id"),
    nodeId: requiredStringColumn(row, "node_id"),
    title: requiredStringColumn(row, "title"),
  }));
}

export function restoreWorkflowPlaces(db: DatabaseSync, agentId: string, places: readonly WorkflowPlace[]): void {
  withTransaction(db, () => {
    for (const { workflowId, nodeId } of places) {
      const { changes } = db
        .prepare(
          `UPDATE workflow_nodes SET agent_id = ?1, fields_json = json_set(fields_json, '$.agentId', ?1)
           WHERE workflow_id = ?2 AND node_id = ?3 AND agent_id IS NULL`,
        )
        .run(agentId, workflowId, nodeId);
      if (Number(changes) > 0)
        db.prepare("UPDATE workflows SET graph_revision = graph_revision + 1 WHERE workflow_id = ?").run(workflowId);
    }
  });
}

export function handedOverRoutines(db: DatabaseSync, agentId: string): string[] {
  return databaseRows(
    db
      .prepare(
        `SELECT DISTINCT routine.name AS name FROM routine_flow_links AS link
         JOIN projection_agent_routines AS routine USING (routine_id)
         WHERE link.from_agent_id = ?1 OR link.to_agent_id = ?1
         UNION SELECT routine.name FROM projection_routine_webhooks JOIN projection_agent_routines AS routine USING (routine_id)
         WHERE routine.agent_id = ?1
         UNION SELECT routine.name FROM routine_result_destinations JOIN projection_agent_routines AS routine USING (routine_id)
         WHERE routine.agent_id = ?1`,
      )
      .all(agentId),
  ).map((row) => requiredStringColumn(row, "name"));
}
