import { isBoundedString, isNullableBoundedString } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord, isOneOf } from "./runtime-values";

export const EXTERNAL_SESSION_APPS = ["claude", "codex", "antigravity"] as const;
export type ExternalSessionApp = (typeof EXTERNAL_SESSION_APPS)[number];

const EXTERNAL_SESSION_ORIGINS = ["desktop", "terminal"] as const;
type ExternalSessionOrigin = (typeof EXTERNAL_SESSION_ORIGINS)[number];

const EXTERNAL_SESSION_STATUSES = ["working", "waiting", "idle"] as const;
type ExternalSessionStatus = (typeof EXTERNAL_SESSION_STATUSES)[number];

const EXTERNAL_STEP_KINDS = [
  "command",
  "read",
  "edit",
  "write",
  "search",
  "web",
  "agent",
  "message",
  "skill",
  "image",
  "thought",
  "tool",
] as const;
export type ExternalStepKind = (typeof EXTERNAL_STEP_KINDS)[number];

const EXTERNAL_STEP_STATES = ["running", "done", "failed"] as const;
export type ExternalStepState = (typeof EXTERNAL_STEP_STATES)[number];

const EXTERNAL_PLAN_STATES = ["pending", "active", "done"] as const;
export type ExternalPlanState = (typeof EXTERNAL_PLAN_STATES)[number];

const EXTERNAL_NOTICES = ["compacted", "interrupted", "error"] as const;
export type ExternalNotice = (typeof EXTERNAL_NOTICES)[number];

export const EXTERNAL_MESSAGE_LIMIT = 2_000;
export const EXTERNAL_MESSAGE_TEXT_LIMIT = 40_000;
export const EXTERNAL_STEP_LIMIT = 300;
export const EXTERNAL_STEP_TITLE_LIMIT = 300;
export const EXTERNAL_STEP_TEXT_LIMIT = 4_000;
export const EXTERNAL_PLAN_LIMIT = 60;
export const EXTERNAL_QUESTION_LIMIT = 12;
const EXTERNAL_REPLY_LIMIT = 40_000;
const IMAGE_LIMIT = 1_000;
const ID_LIMIT = 200;
const THREAD_ID_LIMIT = 300;
export const EXTERNAL_TITLE_LIMIT = 300;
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
  archived: boolean;
  parentId: string | null;
  continued: ExternalSessionContinueResult | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalSessionListInput {
  version: string | null;
}

export interface ExternalSessionListContent {
  sessions: ExternalSession[];
  apps: ExternalSessionApp[];
}

export interface ExternalSessionList {
  version: string;
  content: ExternalSessionListContent | null;
}

export interface ExternalSessionUpdateInput {
  id: string;
  title?: string | null;
  archived?: boolean;
  hidden?: boolean;
}

export interface ExternalSessionStep {
  id: string;
  kind: ExternalStepKind;
  title: string;
  detail: string | null;
  output: string | null;
  state: ExternalStepState;
  added: number | null;
  removed: number | null;
}

export interface ExternalPlanItem {
  text: string;
  state: ExternalPlanState;
}

export interface ExternalQuestion {
  question: string;
  options: string[];
  answer: string | null;
}

interface MessageBase {
  id: string;
  at: number | null;
}

export type ExternalSessionMessage = MessageBase &
  (
    | { type: "user"; text: string; images: number }
    | { type: "assistant"; text: string }
    | { type: "steps"; steps: ExternalSessionStep[] }
    | { type: "plan"; intro: string | null; items: ExternalPlanItem[] }
    | { type: "report"; title: string | null; text: string }
    | { type: "question"; questions: ExternalQuestion[] }
    | { type: "recap"; text: string; ask: string | null }
    | { type: "notice"; notice: ExternalNotice; text: string | null }
  );

export interface ExternalSessionTranscript {
  session: ExternalSession;
  version: string;
  workingSince: number | null;
  content: { messages: ExternalSessionMessage[]; earlier: boolean } | null;
}

export interface ExternalSessionReadInput {
  id: string;
  limit: number;
  version: string | null;
}

export interface ExternalSessionContinueInput {
  id: string;
  messageId: string;
  text: string;
}

const EXTERNAL_SESSION_HOLDS = ["free", "open", "working", "unknown"] as const;
export type ExternalSessionHold = (typeof EXTERNAL_SESSION_HOLDS)[number];

/** With `follow`, only a chat that Marion Code already has is updated. */
export interface ExternalSessionThreadInput {
  id: string;
  follow: boolean;
}

export interface ExternalSessionThread {
  thread: ExternalSessionContinueResult | null;
  hold: ExternalSessionHold;
}

export interface ExternalSessionContinueResult {
  workspaceRoot: string;
  threadId: string;
}

export function externalSessionId(app: ExternalSessionApp, nativeId: string): string {
  return `${app}:${nativeId}`;
}

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const CLAUDE_HELPER_ID = /^agent-[0-9a-z_-]{1,120}$/iu;

export function isClaudeHelperId(nativeId: string): boolean {
  return CLAUDE_HELPER_ID.test(nativeId);
}

export function parseExternalSessionId(id: string): { app: ExternalSessionApp; nativeId: string } | null {
  const [app, nativeId, ...rest] = id.split(":");
  if (rest.length > 0 || !nativeId || !isOneOf(EXTERNAL_SESSION_APPS, app)) return null;
  return SESSION_ID.test(nativeId) || (app === "claude" && isClaudeHelperId(nativeId)) ? { app, nativeId } : null;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNullableTime(value: unknown): value is number | null {
  return value === null || isTime(value);
}

function isText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit;
}

function isNullableText(value: unknown, limit: number): value is string | null {
  return value === null || isText(value, limit);
}

function isListOf<Item>(value: unknown, limit: number, check: (item: unknown) => item is Item): value is Item[] {
  return Array.isArray(value) && value.length <= limit && value.every(check);
}

function isExternalSession(value: unknown): value is ExternalSession {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    isOneOf(EXTERNAL_SESSION_APPS, value.app) &&
    isOneOf(EXTERNAL_SESSION_ORIGINS, value.origin) &&
    isNullableBoundedString(value.title, EXTERNAL_TITLE_LIMIT) &&
    isNullableBoundedString(value.folder, PATH_LIMIT) &&
    isNullableBoundedString(value.model, TOOL_LIMIT) &&
    isOneOf(EXTERNAL_SESSION_STATUSES, value.status) &&
    isBoolean(value.open) &&
    isBoolean(value.archived) &&
    isNullableBoundedString(value.parentId, ID_LIMIT) &&
    (value.continued === null || isExternalSessionContinueResult(value.continued)) &&
    isTime(value.createdAt) &&
    isTime(value.updatedAt)
  );
}

export function isExternalSessionList(value: unknown): value is ExternalSessionList {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.version, ID_LIMIT) &&
    (value.content === null ||
      (isDynamicRecord(value.content) &&
        isListOf(value.content.sessions, Number.POSITIVE_INFINITY, isExternalSession) &&
        isListOf(value.content.apps, EXTERNAL_SESSION_APPS.length, (app) => isOneOf(EXTERNAL_SESSION_APPS, app))))
  );
}

function isExternalSessionStep(value: unknown): value is ExternalSessionStep {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    isOneOf(EXTERNAL_STEP_KINDS, value.kind) &&
    isText(value.title, EXTERNAL_STEP_TITLE_LIMIT) &&
    isNullableText(value.detail, EXTERNAL_STEP_TEXT_LIMIT) &&
    isNullableText(value.output, EXTERNAL_STEP_TEXT_LIMIT) &&
    isOneOf(EXTERNAL_STEP_STATES, value.state) &&
    isNullableTime(value.added) &&
    isNullableTime(value.removed)
  );
}

function isExternalPlanItem(value: unknown): value is ExternalPlanItem {
  return (
    isDynamicRecord(value) &&
    isText(value.text, EXTERNAL_STEP_TITLE_LIMIT) &&
    isOneOf(EXTERNAL_PLAN_STATES, value.state)
  );
}

function isExternalQuestion(value: unknown): value is ExternalQuestion {
  return (
    isDynamicRecord(value) &&
    isText(value.question, EXTERNAL_STEP_TEXT_LIMIT) &&
    isListOf(value.options, EXTERNAL_QUESTION_LIMIT, (option) => isText(option, EXTERNAL_STEP_TEXT_LIMIT)) &&
    isNullableText(value.answer, EXTERNAL_STEP_TEXT_LIMIT)
  );
}

function isExternalSessionMessage(value: unknown): value is ExternalSessionMessage {
  if (!isDynamicRecord(value) || !isBoundedString(value.id, ID_LIMIT) || !isNullableTime(value.at)) return false;
  switch (value.type) {
    case "user":
      return (
        isText(value.text, EXTERNAL_MESSAGE_TEXT_LIMIT) && isTime(value.images) && Number(value.images) <= IMAGE_LIMIT
      );
    case "assistant":
      return isText(value.text, EXTERNAL_MESSAGE_TEXT_LIMIT);
    case "steps":
      return isListOf(value.steps, EXTERNAL_STEP_LIMIT, isExternalSessionStep);
    case "plan":
      return (
        isNullableText(value.intro, EXTERNAL_STEP_TEXT_LIMIT) &&
        isListOf(value.items, EXTERNAL_PLAN_LIMIT, isExternalPlanItem)
      );
    case "report":
      return isNullableText(value.title, EXTERNAL_STEP_TITLE_LIMIT) && isText(value.text, EXTERNAL_MESSAGE_TEXT_LIMIT);
    case "question":
      return isListOf(value.questions, EXTERNAL_QUESTION_LIMIT, isExternalQuestion);
    case "recap":
      return isText(value.text, EXTERNAL_STEP_TEXT_LIMIT) && isNullableText(value.ask, EXTERNAL_STEP_TEXT_LIMIT);
    case "notice":
      return isOneOf(EXTERNAL_NOTICES, value.notice) && isNullableText(value.text, EXTERNAL_STEP_TEXT_LIMIT);
    default:
      return false;
  }
}

export function isExternalSessionTranscript(value: unknown): value is ExternalSessionTranscript {
  return (
    isDynamicRecord(value) &&
    isExternalSession(value.session) &&
    isBoundedString(value.version, ID_LIMIT) &&
    isNullableTime(value.workingSince) &&
    (value.content === null ||
      (isDynamicRecord(value.content) &&
        isListOf(value.content.messages, EXTERNAL_MESSAGE_LIMIT, isExternalSessionMessage) &&
        isBoolean(value.content.earlier)))
  );
}

export function isExternalSessionContinueResult(value: unknown): value is ExternalSessionContinueResult {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.workspaceRoot, PATH_LIMIT) &&
    isBoundedString(value.threadId, THREAD_ID_LIMIT)
  );
}

export function isExternalSessionListInput(value: unknown): value is ExternalSessionListInput {
  return isDynamicRecord(value) && isNullableBoundedString(value.version, ID_LIMIT);
}

export function isExternalSessionUpdateInput(value: unknown): value is ExternalSessionUpdateInput {
  if (!isDynamicRecord(value)) return false;
  const { id, title, archived, hidden } = value;
  return (
    isBoundedString(id, ID_LIMIT) &&
    parseExternalSessionId(id) !== null &&
    (title === undefined ||
      title === null ||
      (isBoundedString(title, EXTERNAL_TITLE_LIMIT) && title.trim().length > 0)) &&
    (archived === undefined || isBoolean(archived)) &&
    (hidden === undefined || isBoolean(hidden)) &&
    (title !== undefined || archived !== undefined || hidden !== undefined)
  );
}

export function isExternalSessionHold(value: unknown): value is ExternalSessionHold {
  return isOneOf(EXTERNAL_SESSION_HOLDS, value);
}

export function isExternalSessionThreadInput(value: unknown): value is ExternalSessionThreadInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    parseExternalSessionId(value.id) !== null &&
    isBoolean(value.follow)
  );
}

export function isExternalSessionThread(value: unknown): value is ExternalSessionThread {
  return (
    isDynamicRecord(value) &&
    (value.thread === null || isExternalSessionContinueResult(value.thread)) &&
    isExternalSessionHold(value.hold)
  );
}

export function isExternalSessionReadInput(value: unknown): value is ExternalSessionReadInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    parseExternalSessionId(value.id) !== null &&
    Number.isInteger(value.limit) &&
    Number(value.limit) > 0 &&
    Number(value.limit) <= EXTERNAL_MESSAGE_LIMIT &&
    isNullableBoundedString(value.version, ID_LIMIT)
  );
}

export function isExternalSessionContinueInput(value: unknown): value is ExternalSessionContinueInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, ID_LIMIT) &&
    parseExternalSessionId(value.id) !== null &&
    isBoundedString(value.messageId, ID_LIMIT) &&
    /^[A-Za-z0-9-]+$/u.test(value.messageId) &&
    typeof value.text === "string" &&
    value.text.trim().length > 0 &&
    value.text.length <= EXTERNAL_REPLY_LIMIT
  );
}
