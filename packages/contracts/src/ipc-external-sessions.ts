import { isBoundedString, isNullableBoundedString } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord, isOneOf } from "./runtime-values";

export const EXTERNAL_SESSION_APPS = ["claude", "codex", "antigravity"] as const;
export type ExternalSessionApp = (typeof EXTERNAL_SESSION_APPS)[number];

const EXTERNAL_SESSION_ORIGINS = ["desktop", "terminal"] as const;
type ExternalSessionOrigin = (typeof EXTERNAL_SESSION_ORIGINS)[number];

const EXTERNAL_SESSION_STATUSES = ["working", "waiting", "idle"] as const;
type ExternalSessionStatus = (typeof EXTERNAL_SESSION_STATUSES)[number];

const EXTERNAL_SESSION_REPLIES = ["send", "queue", "connect", "restart", "app"] as const;
export type ExternalSessionReply = (typeof EXTERNAL_SESSION_REPLIES)[number];

export const EXTERNAL_SESSION_LIMIT = 600;
export const EXTERNAL_MESSAGE_LIMIT = 400;
export const EXTERNAL_MESSAGE_TEXT_LIMIT = 40_000;
const EXTERNAL_REPLY_LIMIT = 40_000;
const ID_LIMIT = 200;
const TITLE_LIMIT = 300;
const PATH_LIMIT = 4096;
const TOOL_LIMIT = 200;

export interface ExternalSession {
  id: string;
  app: ExternalSessionApp;
  origin: ExternalSessionOrigin;
  title: string | null;
  folder: string | null;
  model: string | null;
  status: ExternalSessionStatus;
  open: boolean;
  reply: ExternalSessionReply;
  replying: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalSessionList {
  sessions: ExternalSession[];
  apps: ExternalSessionApp[];
  claudeReplies: boolean;
  truncated: boolean;
}

export interface ExternalSessionMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
  at: number | null;
}

export interface ExternalSessionTranscript {
  session: ExternalSession;
  messages: ExternalSessionMessage[];
  earlier: boolean;
  error: string | null;
}

export interface ExternalSessionReadInput {
  id: string;
  limit: number;
}

export interface ExternalSessionReplyInput {
  id: string;
  text: string;
  copy: boolean;
}

export interface ExternalSessionReplyResult {
  state: "sent" | "queued" | "copied";
  id: string;
}

export function externalSessionId(app: ExternalSessionApp, nativeId: string): string {
  return `${app}:${nativeId}`;
}

export function parseExternalSessionId(id: string): { app: ExternalSessionApp; nativeId: string } | null {
  const [app, nativeId, ...rest] = id.split(":");
  if (rest.length > 0 || !isOneOf(EXTERNAL_SESSION_APPS, app)) return null;
  return nativeId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(nativeId) ? { app, nativeId } : null;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isExternalSession(value: unknown): value is ExternalSession {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    isOneOf(EXTERNAL_SESSION_APPS, value.app) &&
    isOneOf(EXTERNAL_SESSION_ORIGINS, value.origin) &&
    isNullableBoundedString(value.title, TITLE_LIMIT) &&
    isNullableBoundedString(value.folder, PATH_LIMIT) &&
    isNullableBoundedString(value.model, TOOL_LIMIT) &&
    isOneOf(EXTERNAL_SESSION_STATUSES, value.status) &&
    isBoolean(value.open) &&
    isOneOf(EXTERNAL_SESSION_REPLIES, value.reply) &&
    isBoolean(value.replying) &&
    isTime(value.createdAt) &&
    isTime(value.updatedAt)
  );
}

export function isExternalSessionList(value: unknown): value is ExternalSessionList {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.sessions) &&
    value.sessions.length <= EXTERNAL_SESSION_LIMIT &&
    value.sessions.every(isExternalSession) &&
    Array.isArray(value.apps) &&
    value.apps.length <= EXTERNAL_SESSION_APPS.length &&
    value.apps.every((app) => isOneOf(EXTERNAL_SESSION_APPS, app)) &&
    isBoolean(value.claudeReplies) &&
    isBoolean(value.truncated)
  );
}

function isExternalSessionMessage(value: unknown): value is ExternalSessionMessage {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    isOneOf(["user", "assistant", "tool"] as const, value.role) &&
    typeof value.text === "string" &&
    value.text.length <= EXTERNAL_MESSAGE_TEXT_LIMIT &&
    (value.at === null || isTime(value.at))
  );
}

export function isExternalSessionTranscript(value: unknown): value is ExternalSessionTranscript {
  return (
    isDynamicRecord(value) &&
    isExternalSession(value.session) &&
    Array.isArray(value.messages) &&
    value.messages.length <= EXTERNAL_MESSAGE_LIMIT &&
    value.messages.every(isExternalSessionMessage) &&
    isBoolean(value.earlier) &&
    isNullableBoundedString(value.error, TITLE_LIMIT)
  );
}

export function isExternalSessionReplyResult(value: unknown): value is ExternalSessionReplyResult {
  return (
    isDynamicRecord(value) &&
    isOneOf(["sent", "queued", "copied"] as const, value.state) &&
    isBoundedString(value.id, ID_LIMIT)
  );
}

export function isExternalSessionReadInput(value: unknown): value is ExternalSessionReadInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    parseExternalSessionId(value.id) !== null &&
    Number.isInteger(value.limit) &&
    Number(value.limit) > 0 &&
    Number(value.limit) <= EXTERNAL_MESSAGE_LIMIT
  );
}

export function isExternalSessionReplyInput(value: unknown): value is ExternalSessionReplyInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    parseExternalSessionId(value.id) !== null &&
    typeof value.text === "string" &&
    value.text.trim().length > 0 &&
    value.text.length <= EXTERNAL_REPLY_LIMIT &&
    isBoolean(value.copy)
  );
}
