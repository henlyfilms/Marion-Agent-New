import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import {
  requestMarionAgentExternalSessions,
  type ExternalSessionsOperation,
} from "./marionAgentHostBridge";

export const EXTERNAL_SESSION_APPS = ["claude", "codex", "antigravity"] as const;
export type ExternalSessionApp = (typeof EXTERNAL_SESSION_APPS)[number];

const ORIGINS = ["desktop", "terminal"] as const;
const STATUSES = ["working", "waiting", "idle"] as const;
const REPLIES = ["send", "queue", "connect", "restart", "app"] as const;
const ROLES = ["user", "assistant", "tool"] as const;
const REPLY_STATES = ["sent", "queued", "copied"] as const;

export type ExternalSessionReply = (typeof REPLIES)[number];

export const EXTERNAL_MESSAGE_LIMIT = 400;
export const EXTERNAL_REPLY_LIMIT = 40_000;
const SESSION_LIMIT = 600;
const MESSAGE_TEXT_LIMIT = 40_000;
const ID_LIMIT = 200;
const TITLE_LIMIT = 300;
const PATH_LIMIT = 4096;
const MODEL_LIMIT = 200;
const LATEST_DATE_MS = 8.64e15;

export interface ExternalSession {
  readonly id: string;
  readonly app: ExternalSessionApp;
  readonly origin: (typeof ORIGINS)[number];
  readonly title: string | null;
  readonly folder: string | null;
  readonly model: string | null;
  readonly status: (typeof STATUSES)[number];
  readonly open: boolean;
  readonly reply: ExternalSessionReply;
  readonly replying: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ExternalSessionList {
  readonly sessions: readonly ExternalSession[];
  readonly apps: readonly ExternalSessionApp[];
  readonly claudeReplies: boolean;
  readonly truncated: boolean;
}

export interface ExternalSessionMessage {
  readonly id: string;
  readonly role: (typeof ROLES)[number];
  readonly text: string;
  readonly at: number | null;
}

export interface ExternalSessionTranscript {
  readonly session: ExternalSession;
  readonly messages: readonly ExternalSessionMessage[];
  readonly earlier: boolean;
  readonly error: string | null;
}

export interface ExternalSessionReplyResult {
  readonly state: (typeof REPLY_STATES)[number];
  readonly id: string;
}

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<const Value extends string>(
  values: readonly Value[],
  value: unknown,
): value is Value {
  return values.some((candidate) => candidate === value);
}

function isText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit;
}

function isId(value: unknown): value is string {
  return isText(value, ID_LIMIT) && value.length > 0;
}

function isTextOrNull(value: unknown, limit: number): value is string | null {
  return value === null || isText(value, limit);
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= LATEST_DATE_MS;
}

function isListOf<Item>(
  value: unknown,
  limit: number,
  isItem: (item: unknown) => item is Item,
): value is readonly Item[] {
  return Array.isArray(value) && value.length <= limit && value.every(isItem);
}

function isApp(value: unknown): value is ExternalSessionApp {
  return isOneOf(EXTERNAL_SESSION_APPS, value);
}

function isExternalSession(value: unknown): value is ExternalSession {
  return (
    isFields(value) &&
    isId(value.id) &&
    isApp(value.app) &&
    isOneOf(ORIGINS, value.origin) &&
    isTextOrNull(value.title, TITLE_LIMIT) &&
    isTextOrNull(value.folder, PATH_LIMIT) &&
    isTextOrNull(value.model, MODEL_LIMIT) &&
    isOneOf(STATUSES, value.status) &&
    typeof value.open === "boolean" &&
    isOneOf(REPLIES, value.reply) &&
    typeof value.replying === "boolean" &&
    isTime(value.createdAt) &&
    isTime(value.updatedAt)
  );
}

function isExternalSessionMessage(value: unknown): value is ExternalSessionMessage {
  return (
    isFields(value) &&
    isId(value.id) &&
    isOneOf(ROLES, value.role) &&
    isText(value.text, MESSAGE_TEXT_LIMIT) &&
    (value.at === null || isTime(value.at))
  );
}

export function isExternalSessionList(value: unknown): value is ExternalSessionList {
  return (
    isFields(value) &&
    isListOf(value.sessions, SESSION_LIMIT, isExternalSession) &&
    isListOf(value.apps, EXTERNAL_SESSION_APPS.length, isApp) &&
    typeof value.claudeReplies === "boolean" &&
    typeof value.truncated === "boolean"
  );
}

export function isExternalSessionTranscript(value: unknown): value is ExternalSessionTranscript {
  return (
    isFields(value) &&
    isExternalSession(value.session) &&
    isListOf(value.messages, EXTERNAL_MESSAGE_LIMIT, isExternalSessionMessage) &&
    typeof value.earlier === "boolean" &&
    isTextOrNull(value.error, TITLE_LIMIT)
  );
}

export function isExternalSessionReplyResult(value: unknown): value is ExternalSessionReplyResult {
  return isFields(value) && isOneOf(REPLY_STATES, value.state) && isId(value.id);
}

async function ask(op: ExternalSessionsOperation, input?: unknown): Promise<unknown> {
  const answer = await requestMarionAgentExternalSessions(op, input);
  if (answer.ok) return answer.value;
  if (answer.reason === "unavailable") {
    throw new Error(m(msg("Open Marion Code in Marion Agent to see these sessions.")));
  }
  if (answer.reason === "timeout") {
    throw new Error(m(msg("Marion Agent did not answer. Try again.")));
  }
  throw new Error(answer.error ?? m(msg("Marion Agent could not do this. Try again.")));
}

async function askFor<Value>(
  isValue: (value: unknown) => value is Value,
  op: ExternalSessionsOperation,
  input?: unknown,
): Promise<Value> {
  const value = await ask(op, input);
  if (isValue(value)) return value;
  throw new Error(m(msg("Marion Agent sent an answer that Marion Code cannot read.")));
}

export function listExternalSessions(): Promise<ExternalSessionList> {
  return askFor(isExternalSessionList, "list");
}

export function readExternalSession(input: {
  readonly id: string;
  readonly limit: number;
}): Promise<ExternalSessionTranscript> {
  return askFor(isExternalSessionTranscript, "read", input);
}

export function replyToExternalSession(input: {
  readonly id: string;
  readonly text: string;
  readonly copy: boolean;
}): Promise<ExternalSessionReplyResult> {
  return askFor(isExternalSessionReplyResult, "reply", input);
}

export async function stopExternalSessionReply(id: string): Promise<void> {
  await ask("stop", id);
}

export async function openExternalSession(id: string): Promise<void> {
  await ask("open", id);
}

export async function setExternalClaudeReplies(on: boolean): Promise<void> {
  await ask("setClaudeReplies", on);
}
