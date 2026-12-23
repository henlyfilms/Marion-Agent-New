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
const STEP_KINDS = [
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
const STEP_STATES = ["running", "done", "failed"] as const;
const PLAN_STATES = ["pending", "active", "done"] as const;
const NOTICES = ["compacted", "interrupted", "error"] as const;

export type ExternalStepKind = (typeof STEP_KINDS)[number];
export type ExternalNotice = (typeof NOTICES)[number];

export const EXTERNAL_MESSAGE_LIMIT = 2_000;
export const EXTERNAL_REPLY_LIMIT = 40_000;
const MESSAGE_TEXT_LIMIT = 40_000;
const STEP_LIMIT = 300;
const STEP_TITLE_LIMIT = 300;
const STEP_TEXT_LIMIT = 4_000;
const PLAN_LIMIT = 60;
const QUESTION_LIMIT = 12;
const ID_LIMIT = 200;
const THREAD_ID_LIMIT = 300;
export const EXTERNAL_TITLE_LIMIT = 300;
const PATH_LIMIT = 4096;
const MODEL_LIMIT = 200;
const LATEST_DATE_MS = 8.64e15;

/** The Marion Code chat that continues a session of a desktop app. */
export interface ContinuedThread {
  readonly workspaceRoot: string;
  readonly threadId: string;
}

const HOLDS = ["free", "open", "working", "unknown"] as const;

/** Says if another app uses the session now. A reply starts when it is free. */
export type ExternalSessionHold = (typeof HOLDS)[number];

export interface ExternalSessionThread {
  readonly thread: ContinuedThread | null;
  readonly hold: ExternalSessionHold;
}

export interface ExternalSession {
  readonly id: string;
  readonly app: ExternalSessionApp;
  readonly origin: (typeof ORIGINS)[number];
  readonly title: string | null;
  readonly folder: string | null;
  readonly model: string | null;
  readonly status: (typeof STATUSES)[number];
  readonly open: boolean;
  readonly archived: boolean;
  readonly parentId: string | null;
  readonly continued: ContinuedThread | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ExternalSessionListContent {
  readonly sessions: readonly ExternalSession[];
  readonly apps: readonly ExternalSessionApp[];
}

export interface ExternalSessionList {
  readonly version: string;
  readonly content: ExternalSessionListContent | null;
}

export interface ExternalSessionUpdate {
  readonly id: string;
  readonly title?: string | null;
  readonly archived?: boolean;
  readonly hidden?: boolean;
}

export interface ExternalSessionStep {
  readonly id: string;
  readonly kind: ExternalStepKind;
  readonly title: string;
  readonly detail: string | null;
  readonly output: string | null;
  readonly state: (typeof STEP_STATES)[number];
  readonly added: number | null;
  readonly removed: number | null;
}

export interface ExternalPlanItem {
  readonly text: string;
  readonly state: (typeof PLAN_STATES)[number];
}

export interface ExternalQuestion {
  readonly question: string;
  readonly options: readonly string[];
  readonly answer: string | null;
}

export type ExternalSessionMessage = { readonly id: string; readonly at: number | null } & (
  | { readonly type: "user"; readonly text: string; readonly images: number }
  | { readonly type: "assistant"; readonly text: string }
  | { readonly type: "steps"; readonly steps: readonly ExternalSessionStep[] }
  | {
      readonly type: "plan";
      readonly intro: string | null;
      readonly items: readonly ExternalPlanItem[];
    }
  | { readonly type: "report"; readonly title: string | null; readonly text: string }
  | { readonly type: "question"; readonly questions: readonly ExternalQuestion[] }
  | { readonly type: "recap"; readonly text: string; readonly ask: string | null }
  | { readonly type: "notice"; readonly notice: ExternalNotice; readonly text: string | null }
);

/** `content` is null when nothing changed since the version that the page already has. */
export interface ExternalSessionTranscript {
  readonly session: ExternalSession;
  readonly version: string;
  readonly workingSince: number | null;
  readonly content: {
    readonly messages: readonly ExternalSessionMessage[];
    readonly earlier: boolean;
  } | null;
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
    isTextOrNull(value.title, EXTERNAL_TITLE_LIMIT) &&
    isTextOrNull(value.folder, PATH_LIMIT) &&
    isTextOrNull(value.model, MODEL_LIMIT) &&
    isOneOf(STATUSES, value.status) &&
    typeof value.open === "boolean" &&
    typeof value.archived === "boolean" &&
    (value.parentId === null || isId(value.parentId)) &&
    (value.continued === null || isContinuedThread(value.continued)) &&
    isTime(value.createdAt) &&
    isTime(value.updatedAt)
  );
}

function isTimeOrNull(value: unknown): value is number | null {
  return value === null || isTime(value);
}

function isStep(value: unknown): value is ExternalSessionStep {
  return (
    isFields(value) &&
    isId(value.id) &&
    isOneOf(STEP_KINDS, value.kind) &&
    isText(value.title, STEP_TITLE_LIMIT) &&
    isTextOrNull(value.detail, STEP_TEXT_LIMIT) &&
    isTextOrNull(value.output, STEP_TEXT_LIMIT) &&
    isOneOf(STEP_STATES, value.state) &&
    isTimeOrNull(value.added) &&
    isTimeOrNull(value.removed)
  );
}

function isPlanItem(value: unknown): value is ExternalPlanItem {
  return (
    isFields(value) && isText(value.text, STEP_TITLE_LIMIT) && isOneOf(PLAN_STATES, value.state)
  );
}

function isQuestion(value: unknown): value is ExternalQuestion {
  return (
    isFields(value) &&
    isText(value.question, STEP_TEXT_LIMIT) &&
    isListOf(value.options, QUESTION_LIMIT, (option): option is string =>
      isText(option, STEP_TEXT_LIMIT),
    ) &&
    isTextOrNull(value.answer, STEP_TEXT_LIMIT)
  );
}

function isExternalSessionMessage(value: unknown): value is ExternalSessionMessage {
  if (!isFields(value) || !isId(value.id) || !isTimeOrNull(value.at)) return false;
  switch (value.type) {
    case "user":
      return isText(value.text, MESSAGE_TEXT_LIMIT) && isTime(value.images);
    case "assistant":
      return isText(value.text, MESSAGE_TEXT_LIMIT);
    case "steps":
      return isListOf(value.steps, STEP_LIMIT, isStep);
    case "plan":
      return (
        isTextOrNull(value.intro, STEP_TEXT_LIMIT) && isListOf(value.items, PLAN_LIMIT, isPlanItem)
      );
    case "report":
      return isTextOrNull(value.title, STEP_TITLE_LIMIT) && isText(value.text, MESSAGE_TEXT_LIMIT);
    case "question":
      return isListOf(value.questions, QUESTION_LIMIT, isQuestion);
    case "recap":
      return isText(value.text, STEP_TEXT_LIMIT) && isTextOrNull(value.ask, STEP_TEXT_LIMIT);
    case "notice":
      return isOneOf(NOTICES, value.notice) && isTextOrNull(value.text, STEP_TEXT_LIMIT);
    default:
      return false;
  }
}

export function isExternalSessionList(value: unknown): value is ExternalSessionList {
  return (
    isFields(value) &&
    isId(value.version) &&
    (value.content === null ||
      (isFields(value.content) &&
        isListOf(value.content.sessions, Number.POSITIVE_INFINITY, isExternalSession) &&
        isListOf(value.content.apps, EXTERNAL_SESSION_APPS.length, isApp)))
  );
}

export function isExternalSessionTranscript(value: unknown): value is ExternalSessionTranscript {
  return (
    isFields(value) &&
    isExternalSession(value.session) &&
    isId(value.version) &&
    isTimeOrNull(value.workingSince) &&
    (value.content === null ||
      (isFields(value.content) &&
        isListOf(value.content.messages, EXTERNAL_MESSAGE_LIMIT, isExternalSessionMessage) &&
        typeof value.content.earlier === "boolean"))
  );
}

export function isContinuedThread(value: unknown): value is ContinuedThread {
  return (
    isFields(value) &&
    isText(value.workspaceRoot, PATH_LIMIT) &&
    value.workspaceRoot !== "" &&
    isText(value.threadId, THREAD_ID_LIMIT) &&
    value.threadId !== ""
  );
}

export function isExternalSessionThread(value: unknown): value is ExternalSessionThread {
  return (
    isFields(value) &&
    (value.thread === null || isContinuedThread(value.thread)) &&
    isOneOf(HOLDS, value.hold)
  );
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

export function listExternalSessions(version: string | null): Promise<ExternalSessionList> {
  return askFor(isExternalSessionList, "list", { version });
}

export async function updateExternalSession(update: ExternalSessionUpdate): Promise<void> {
  await ask("update", update);
}

export function readExternalSession(input: {
  readonly id: string;
  readonly limit: number;
  readonly version: string | null;
}): Promise<ExternalSessionTranscript> {
  return askFor(isExternalSessionTranscript, "read", input);
}

/** Opens the session as a chat. `thread` is null when only a copy can continue it. */
export function openExternalSessionThread(id: string): Promise<ExternalSessionThread> {
  return askFor(isExternalSessionThread, "thread", { id, follow: false });
}

/** Brings new messages into the chat of the session, only when Marion Code still has that chat. */
export function followExternalSession(id: string): Promise<ExternalSessionThread> {
  return askFor(isExternalSessionThread, "thread", { id, follow: true });
}

export function takeOverExternalSession(id: string): Promise<ExternalSessionThread> {
  return askFor(isExternalSessionThread, "takeOver", id);
}

export function copyExternalSession(id: string): Promise<ContinuedThread> {
  return askFor(isContinuedThread, "copy", id);
}

/** Sends the text to the chat that is the session, or to a copy when the session cannot continue. */
export function continueExternalSession(input: {
  readonly id: string;
  readonly messageId: string;
  readonly text: string;
}): Promise<ContinuedThread> {
  return askFor(isContinuedThread, "continue", input);
}

export async function openExternalSession(id: string): Promise<void> {
  await ask("open", id);
}
