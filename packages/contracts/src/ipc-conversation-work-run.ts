import { type AgentReasoningEffort, isReasoningEffort } from "./ipc-agent-identity";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isNumber, isOneOf } from "./runtime-values";

export const CONVERSATION_WORK_RUN_ITEM_TYPE = "work_run";

const WORK_RUN_KINDS = ["coder", "cloud"] as const;
export type ConversationWorkRunKind = (typeof WORK_RUN_KINDS)[number];

const WORK_RUN_PROVIDERS = ["claude", "codex", "gemini"] as const;
export type ConversationWorkRunProvider = (typeof WORK_RUN_PROVIDERS)[number];

const WORK_RUN_STATUSES = ["running", "completed", "failed", "stopped"] as const;
export type ConversationWorkRunStatus = (typeof WORK_RUN_STATUSES)[number];

const WORK_RUN_STEP_KINDS = ["start", "launch-repo", "launch-folder", "link", "finish", "stop", "error"] as const;
export type ConversationWorkRunStepKind = (typeof WORK_RUN_STEP_KINDS)[number];

export interface ConversationWorkRunStep {
  id: string;
  kind: ConversationWorkRunStepKind;
  detail: string;
}

export interface ConversationWorkRunContext {
  used: number;
  window: number;
}

export interface ConversationWorkRun {
  id: string;
  kind: ConversationWorkRunKind;
  provider: ConversationWorkRunProvider;
  model: string | null;
  effort: AgentReasoningEffort | null;
  title: string;
  folder: string | null;
  url: string | null;
  status: ConversationWorkRunStatus;
  startedAt: string;
  endedAt: string | null;
  steps: ConversationWorkRunStep[];
  error: string | null;
  context?: ConversationWorkRunContext | undefined;
}

export const WORK_RUN_TITLE_LIMIT = 300;
export const WORK_RUN_DETAIL_LIMIT = 500;
export const WORK_RUN_STEP_LIMIT = 20;
const MODEL_LIMIT = 120;
const PATH_LIMIT = 4096;
const URL_LIMIT = 2048;
const TIME_LIMIT = 160;

export function workRunText(value: string, limit: number): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, limit);
}

export function isConversationWorkRun(value: unknown): value is ConversationWorkRun {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isOneOf(WORK_RUN_KINDS, value.kind) &&
    isOneOf(WORK_RUN_PROVIDERS, value.provider) &&
    isNullableBoundedString(value.model, MODEL_LIMIT) &&
    (value.effort === null || isReasoningEffort(value.effort)) &&
    isBoundedString(value.title, WORK_RUN_TITLE_LIMIT) &&
    isNullableBoundedString(value.folder, PATH_LIMIT) &&
    isNullableBoundedString(value.url, URL_LIMIT) &&
    isOneOf(WORK_RUN_STATUSES, value.status) &&
    isBoundedString(value.startedAt, TIME_LIMIT) &&
    isNullableBoundedString(value.endedAt, TIME_LIMIT) &&
    Array.isArray(value.steps) &&
    value.steps.length <= WORK_RUN_STEP_LIMIT &&
    value.steps.every(isConversationWorkRunStep) &&
    isNullableBoundedString(value.error, WORK_RUN_DETAIL_LIMIT) &&
    (value.context === undefined || isConversationWorkRunContext(value.context))
  );
}

function isConversationWorkRunStep(value: unknown): value is ConversationWorkRunStep {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isOneOf(WORK_RUN_STEP_KINDS, value.kind) &&
    isBoundedString(value.detail, WORK_RUN_DETAIL_LIMIT)
  );
}

function isConversationWorkRunContext(value: unknown): value is ConversationWorkRunContext {
  return isDynamicRecord(value) && isTokenCount(value.used) && isTokenCount(value.window) && value.window > 0;
}

function isTokenCount(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value) && value >= 0;
}
