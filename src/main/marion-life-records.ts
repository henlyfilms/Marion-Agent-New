import { Effect } from "effect";
import { MarionLifeCallFailed } from "./marion-life-client";

export const MARION_LIFE_HEARTBEAT_INTERVAL_MS = 5 * 60_000;

const SUMMARY_LIMIT = 700;
const REQUEST_LIMIT = 1500;
const TITLE_LIMIT = 90;
const ERROR_LIMIT = 300;

export type SessionRecordKind = "ask_subscription" | "subscription_bot" | "orchestration" | "team";
export type SessionRecordStatus = "completed" | "failed" | "stopped";

export interface SessionRecordInput {
  id: string;
  kind: SessionRecordKind;
  request: string;
  title?: string;
  reply: string | null;
  status: SessionRecordStatus;
  error: string | null;
  startedAt: number;
  endedAt: number;
  model: string | null;
  modelLabel: string | null;
  effort: string | null;
  agentId: string;
  agentName: string | null;
  agentJob: string | null;
  chatId: string | null;
  folder: { name: string; path: string } | null;
  role: string | null;
  agent: string | null;
  groupId: string | null;
}

export interface SessionRecord {
  id: string;
  source: "marion_agent";
  provider: "claude";
  kind: SessionRecordKind;
  title: string;
  summary: string;
  request: string;
  status: SessionRecordStatus;
  error: string | null;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  calls: number;
  model: string | null;
  model_label: string | null;
  effort: string | null;
  tokens: null;
  marion_bot_id: string;
  bot_name: string | null;
  bot_job: string | null;
  chat_id: string | null;
  chat_generation: number | null;
  folder: { name: string; path: string } | null;
  role: string | null;
  agent: string | null;
  group_id: string | null;
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

export function summarizeReply(reply: string, limit = SUMMARY_LIMIT): string {
  const text = reply
    .replace(/```[\s\S]*?```/gu, " [code] ")
    .replace(/[#*_`>]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (text.length <= limit) return text;
  const head = text.slice(0, 240);
  const tail = text.slice(-(limit - 245));
  const headEnd = head.lastIndexOf(" ") > 150 ? head.lastIndexOf(" ") : head.length;
  return `${head.slice(0, headEnd)} … ${tail.slice(tail.indexOf(" ") + 1)}`;
}

export function sessionTitle(request: string, given?: string): string {
  const line = given?.trim() || request.split("\n").find((part) => part.trim()) || "Claude session";
  return oneLine(line, TITLE_LIMIT);
}

export function sessionRecord(input: SessionRecordInput, previous: SessionRecord | null): SessionRecord {
  const startedAt = previous ? Date.parse(previous.started_at) : input.startedAt;
  const summary = input.reply ? summarizeReply(input.reply) : (previous?.summary ?? "");
  const error = input.status === "completed" ? null : oneLine(input.error ?? "", ERROR_LIMIT) || null;
  return {
    id: `marion-agent:${input.id}`,
    source: "marion_agent",
    provider: "claude",
    kind: input.kind,
    title: previous?.title ?? sessionTitle(input.request, input.title),
    summary: input.status === "completed" ? summary : summary || (error ?? ""),
    request: previous?.request ?? oneLine(input.request, REQUEST_LIMIT),
    status: input.status,
    error,
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(input.endedAt).toISOString(),
    duration_ms: Math.max(0, input.endedAt - startedAt),
    calls: (previous?.calls ?? 0) + 1,
    model: input.model ?? previous?.model ?? null,
    model_label: input.modelLabel ?? previous?.model_label ?? null,
    effort: input.effort ?? previous?.effort ?? null,
    tokens: null,
    marion_bot_id: input.agentId,
    bot_name: input.agentName?.slice(0, 80) ?? null,
    bot_job: input.agentJob?.slice(0, 200) ?? null,
    chat_id: input.chatId,
    chat_generation: null,
    folder: input.folder,
    role: input.role,
    agent: input.agent,
    group_id: input.groupId,
  };
}

export interface MarionLifeHeartbeat {
  at: string;
  app_version: string;
  agents: number;
  working_agents: number;
  pending_outbox: number;
}

export interface HeartbeatCounts {
  appVersion: string;
  agents: number;
  workingAgents: number;
  pendingOutbox: number;
}

export function heartbeatPayload(counts: HeartbeatCounts, now: number): MarionLifeHeartbeat {
  return {
    at: new Date(now).toISOString(),
    app_version: counts.appVersion,
    agents: Math.max(0, Math.trunc(counts.agents)),
    working_agents: Math.max(0, Math.trunc(counts.workingAgents)),
    pending_outbox: Math.max(0, Math.trunc(counts.pendingOutbox)),
  };
}

export interface MarionLifeHeartbeatReceiver {
  readonly available: boolean;
  send(key: string, heartbeat: MarionLifeHeartbeat): Effect.Effect<void, MarionLifeCallFailed>;
}

export const NO_HEARTBEAT_RECEIVER: MarionLifeHeartbeatReceiver = {
  available: false,
  send: () =>
    Effect.fail(
      new MarionLifeCallFailed({ kind: "missing-tool", message: "Marion Life has no heartbeat receiver yet." }),
    ),
};

export type DeletedBy = "sidebar" | "agent_tool" | "api" | "startup_backfill";

export interface DeletedAgentInput {
  agentId: string;
  deletedAt: number;
  deletedBy: DeletedBy;
  name: string;
  job: string;
  description: string;
  profile: { provider: string; model: string; effort: string };
  memories: ReadonlyArray<{ id: string; text: string; createdAt: string }>;
  routines: ReadonlyArray<{ id: string; name: string; instruction: string; active: boolean; timezone: string }>;
  messages: ReadonlyArray<{ role: "user" | "assistant"; name: string; text: string; at: string }>;
}

const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60_000;

function transcriptOf(messages: DeletedAgentInput["messages"]): string {
  return messages.map((message) => `[${message.at}] ${message.name}:\n${message.text}`).join("\n\n");
}

function chatPart(input: DeletedAgentInput, archiveId: string, partBytes: number) {
  let kept = [...input.messages];
  let truncated = false;
  const build = () => ({
    archive_id: archiveId,
    status: "deleted",
    part: 1,
    parts: 2,
    item_type: "bot",
    marion_bot_id: input.agentId,
    chat: {
      id: `${input.agentId}:1`,
      generation: 1,
      title: sessionTitle(kept.find((message) => message.role === "user")?.text ?? input.name),
      started_at: kept[0]?.at ?? new Date(input.deletedAt).toISOString(),
      last_message_at: kept.at(-1)?.at ?? new Date(input.deletedAt).toISOString(),
      message_count: kept.length,
      truncated,
      transcript: transcriptOf(kept),
      messages: kept.map((message, index) => ({
        seq: index + 1,
        role: message.role,
        from: { kind: message.role === "user" ? "bot" : "model", name: message.name },
        text: message.text,
        at: message.at,
        attachments: [],
      })),
    },
  });
  let part = build();
  while (Buffer.byteLength(JSON.stringify(part), "utf8") > partBytes && kept.length > 1) {
    kept = kept.slice(Math.ceil(kept.length / 10));
    truncated = true;
    part = build();
  }
  return part;
}

export function deletedArchiveParts(
  input: DeletedAgentInput,
  partBytes: number,
): { archiveId: string; parts: unknown[] } {
  const archiveId = `${input.agentId}:${input.deletedAt}`;
  const hasChat = input.messages.length > 0;
  const parts = hasChat ? 2 : 1;
  const first = {
    archive_id: archiveId,
    status: "deleted",
    part: 0,
    parts,
    item_type: "bot",
    deleted_at: new Date(input.deletedAt).toISOString(),
    deleted_by: input.deletedBy,
    restore_until: new Date(input.deletedAt + RESTORE_WINDOW_MS).toISOString(),
    marion_bot_id: input.agentId,
    name: input.name,
    job: input.job,
    description: input.description,
    kind: "agent",
    instructions: "",
    profile: input.profile,
    avatar_image: null,
    memories: input.memories.map((memory) => ({
      id: memory.id,
      bot_id: input.agentId,
      text: memory.text,
      source: "agent",
      created_at: memory.createdAt,
    })),
    skills: [],
    routines: input.routines.map((routine) => ({
      id: routine.id,
      name: routine.name,
      prompt: routine.instruction,
      schedule: null,
      timezone: routine.timezone,
      enabled: routine.active,
      last_run_at: null,
      created_at: null,
    })),
    tasks: [],
    chat_count: hasChat ? 1 : 0,
    message_count: input.messages.length,
    truncated: false,
  };
  return { archiveId, parts: hasChat ? [first, chatPart(input, archiveId, partBytes)] : [first] };
}
