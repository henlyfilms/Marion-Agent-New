import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { databaseRows } from "../database/database-rows";

export function insert(db: DatabaseSync, table: string, values: Record<string, SQLInputValue>): void {
  const names = Object.keys(values);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(values),
  );
}

export const TIME = "2026-12-23T08:00:00.000Z";

export function addEvent(db: DatabaseSync, id: string, aggregateType: string, aggregateId: string): number {
  const command = `command-${id}`;
  insert(db, "orchestration_events", {
    event_id: id,
    command_id: command,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
    event_type: "test",
    occurred_at: TIME,
    payload_json: "{}",
  });
  const sequence = Number(
    databaseRows(db.prepare("SELECT max(sequence) AS sequence FROM orchestration_events").all())[0]?.sequence,
  );
  insert(db, "orchestration_command_receipts", {
    command_id: command,
    accepted_at: TIME,
    first_sequence: sequence,
    last_sequence: sequence,
    result_json: "null",
  });
  return sequence;
}

export function addBot(db: DatabaseSync, agent: string, thread: string, filesRoot: string): void {
  const stamped = { created_at: TIME, updated_at: TIME };
  const first = addEvent(db, `${agent}-e1`, "thread", thread);
  const last = addEvent(db, `${agent}-e2`, "agent-memory", `${agent}-memory`);
  const at = { last_event_sequence: last };
  insert(db, "projection_agents", {
    agent_id: agent,
    thread_id: thread,
    model: "m",
    updated_at: TIME,
    sort_order: 0,
    agent_json: JSON.stringify({ id: agent }),
    ...at,
  });
  insert(db, "projection_threads", { thread_id: thread, agent_id: agent, title: "t", ...stamped, ...at });
  insert(db, "projection_provider_sessions", {
    id: `${agent}-session`,
    thread_id: thread,
    provider: "claude",
    external_session_id: `${agent}-external`,
    model: "m",
    effort: "medium",
    state: "active",
    ...stamped,
    ...at,
  });
  insert(db, "projection_turns", {
    turn_id: `${agent}-turn`,
    thread_id: thread,
    provider_session_id: `${agent}-session`,
    status: "completed",
    started_at: TIME,
    ...at,
  });
  insert(db, "projection_thread_messages", {
    thread_id: thread,
    message_id: `${agent}-message`,
    author: "user",
    status: "completed",
    item_type: "message",
    created_at: TIME,
    ordinal: 1,
    message_json: JSON.stringify({ text: "Привет 👋", path: `${filesRoot}/as-text` }),
    ...at,
  });
  insert(db, "thread_event_compaction", { thread_id: thread, through_sequence: first, compacted_at: TIME });
  insert(db, "projection_agent_memories", {
    memory_id: `${agent}-memory`,
    agent_id: agent,
    text: "Likes tea",
    normalized_text: "likes tea",
    origin: "manual",
    ...stamped,
    ...at,
  });
  db.prepare("UPDATE agent_memory_selections SET user_controlled = 1, revision = 7 WHERE memory_id = ?").run(
    `${agent}-memory`,
  );
  insert(db, "projection_mailbox_messages", {
    message_id: `${agent}-mail`,
    sender_kind: "user",
    text: "hello",
    created_at: TIME,
    message_json: JSON.stringify({
      id: `${agent}-mail`,
      attachments: [{ id: "a", path: `${filesRoot}/Shared/a.png` }],
    }),
    ...at,
  });
  insert(db, "projection_deliveries", {
    delivery_id: `${agent}-delivery`,
    message_id: `${agent}-mail`,
    recipient_agent_id: agent,
    status: "queued",
    created_at: TIME,
    delivery_json: "{}",
    ...at,
  });
  insert(db, "projection_attachments", {
    attachment_id: `${agent}-attachment`,
    owner_kind: "mailbox-message",
    owner_id: `${agent}-mail`,
    name: "a.png",
    path: `${filesRoot}/Shared/a.png`,
    metadata_json: JSON.stringify({ path: `${filesRoot}/Shared/a.png` }),
    created_at: TIME,
    ...at,
  });
  insert(db, "projection_queue_state", {
    agent_id: agent,
    paused: 1,
    metadata_json: "{}",
    ...at,
  });
}
