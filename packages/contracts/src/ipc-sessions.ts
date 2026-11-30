import { type AgentProviderId, isAgentProvider } from "./agent-providers";
import { type AgentReasoningEffort, isReasoningEffort } from "./ipc-agent-identity";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import {
  type ConversationWorkRunContext,
  type ConversationWorkRunUsage,
  isConversationWorkRunContext,
  isConversationWorkRunUsage,
} from "./ipc-conversation-work-run";
import { isBoolean, isDynamicRecord, isOneOf } from "./runtime-values";

export const SESSION_KINDS = ["reporter", "builder", "cloud"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const SESSION_STATUSES = ["running", "active", "completed", "inactive", "failed", "stopped"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export interface SessionRow {
  id: string;
  kind: SessionKind;
  agentId: string;
  threadId: string;
  taskId: string | null;
  messageId: string | null;
  provider: AgentProviderId;
  model: string | null;
  effort: AgentReasoningEffort | null;
  title: string | null;
  folder: string | null;
  url: string | null;
  status: SessionStatus;
  startedAt: string;
  endedAt: string | null;
  context: ConversationWorkRunContext | null;
  usage: ConversationWorkRunUsage | null;
  costEstimated: boolean;
}

export interface SessionList {
  sessions: SessionRow[];
  truncated: boolean;
}

export const SESSION_LIST_LIMIT = 300;
const TITLE_LIMIT = 300;
const MODEL_LIMIT = 120;
const PATH_LIMIT = 4096;
const URL_LIMIT = 2048;
const TIME_LIMIT = 160;
const ID_LIMIT = 400;

function isSessionRow(value: unknown): value is SessionRow {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    isOneOf(SESSION_KINDS, value.kind) &&
    isIdentifier(value.agentId) &&
    isIdentifier(value.threadId) &&
    (value.taskId === null || isIdentifier(value.taskId)) &&
    isNullableBoundedString(value.messageId, ID_LIMIT) &&
    isAgentProvider(value.provider) &&
    isNullableBoundedString(value.model, MODEL_LIMIT) &&
    (value.effort === null || isReasoningEffort(value.effort)) &&
    isNullableBoundedString(value.title, TITLE_LIMIT) &&
    isNullableBoundedString(value.folder, PATH_LIMIT) &&
    isNullableBoundedString(value.url, URL_LIMIT) &&
    isOneOf(SESSION_STATUSES, value.status) &&
    isBoundedString(value.startedAt, TIME_LIMIT) &&
    isNullableBoundedString(value.endedAt, TIME_LIMIT) &&
    (value.context === null || isConversationWorkRunContext(value.context)) &&
    (value.usage === null || isConversationWorkRunUsage(value.usage)) &&
    isBoolean(value.costEstimated)
  );
}

export function isSessionList(value: unknown): value is SessionList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.sessions) &&
    value.sessions.length <= SESSION_LIST_LIMIT * 2 &&
    value.sessions.every(isSessionRow) &&
    isBoolean(value.truncated)
  );
}

export function isLiveSession(status: SessionStatus): boolean {
  return status === "running" || status === "active";
}
