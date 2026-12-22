import { type AgentReasoningEffort, isReasoningEffort } from "./ipc-agent-identity";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import { type ConversationCouncil, isConversationCouncil } from "./ipc-conversation-council";
import { type ConversationPlan, isConversationPlan } from "./ipc-conversation-plan";
import { isDynamicRecord, isNumber, isOneOf } from "./runtime-values";

export const CONVERSATION_WORK_RUN_ITEM_TYPE = "work_run";

const WORK_RUN_KINDS = ["coder", "cloud", "council"] as const;
export type ConversationWorkRunKind = (typeof WORK_RUN_KINDS)[number];

const WORK_RUN_PROVIDERS = ["claude", "codex", "gemini", "antigravity", "opencode", "ollama"] as const;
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

const WORK_RUN_ACTIVITY_KINDS = ["note", "command", "read", "edit", "search", "web", "agent", "plan", "other"] as const;
export type ConversationWorkRunActivityKind = (typeof WORK_RUN_ACTIVITY_KINDS)[number];

const WORK_RUN_ACTIVITY_STATUSES = ["running", "done", "failed", "stopped"] as const;
export type ConversationWorkRunActivityStatus = (typeof WORK_RUN_ACTIVITY_STATUSES)[number];

export interface ConversationWorkRunActivity {
  id: string;
  kind: ConversationWorkRunActivityKind;
  detail: string;
  status: ConversationWorkRunActivityStatus;
}

export const WORK_RUN_ACTIVITY_LIMIT = 300;
export const WORK_RUN_ACTIVITY_DETAIL_LIMIT = 400;
const WORK_RUN_ACTIVITY_ID_LIMIT = 200;

export interface ConversationWorkRunContext {
  used: number;
  window: number;
}

export interface ConversationWorkRunTokens {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

const WORK_RUN_LIMIT_KINDS = ["five-hour", "weekly", "weekly-opus", "weekly-sonnet", "other"] as const;
export type ConversationWorkRunLimitKind = (typeof WORK_RUN_LIMIT_KINDS)[number];

interface ConversationWorkRunLimit {
  kind: ConversationWorkRunLimitKind;
  startPercent: number;
  usedPercent: number;
  resetsAt: number | null;
}

const WORK_RUN_TASK_BASES = ["limit", "tokens"] as const;
type ConversationWorkRunTaskBasis = (typeof WORK_RUN_TASK_BASES)[number];

export interface ConversationWorkRunUsage {
  tokens: ConversationWorkRunTokens;
  costUsd: number | null;
  limit: ConversationWorkRunLimit | null;
  taskPercent: number;
  taskBasis: ConversationWorkRunTaskBasis;
  sessions: number;
  contextTokens: number | null;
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
  marionCodeThreadId?: string | undefined;
  waitingForOwner?: string | undefined;
  status: ConversationWorkRunStatus;
  startedAt: string;
  endedAt: string | null;
  steps: ConversationWorkRunStep[];
  activity?: ConversationWorkRunActivity[] | undefined;
  plan?: ConversationPlan | undefined;
  council?: ConversationCouncil | undefined;
  error: string | null;
  context?: ConversationWorkRunContext | undefined;
  usage?: ConversationWorkRunUsage | undefined;
}

export const WORK_RUN_TITLE_LIMIT = 300;
export const WORK_RUN_DETAIL_LIMIT = 500;
export const WORK_RUN_STEP_LIMIT = 20;
const MODEL_LIMIT = 120;
const PATH_LIMIT = 4096;
const URL_LIMIT = 2048;
const THREAD_ID_LIMIT = 300;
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
    (value.marionCodeThreadId === undefined || isBoundedString(value.marionCodeThreadId, THREAD_ID_LIMIT)) &&
    (value.waitingForOwner === undefined || isBoundedString(value.waitingForOwner, WORK_RUN_DETAIL_LIMIT)) &&
    isOneOf(WORK_RUN_STATUSES, value.status) &&
    isBoundedString(value.startedAt, TIME_LIMIT) &&
    isNullableBoundedString(value.endedAt, TIME_LIMIT) &&
    Array.isArray(value.steps) &&
    value.steps.length <= WORK_RUN_STEP_LIMIT &&
    value.steps.every(isConversationWorkRunStep) &&
    (value.activity === undefined ||
      (Array.isArray(value.activity) &&
        value.activity.length <= WORK_RUN_ACTIVITY_LIMIT &&
        value.activity.every(isConversationWorkRunActivity))) &&
    (value.plan === undefined || isConversationPlan(value.plan)) &&
    (value.council === undefined || isConversationCouncil(value.council)) &&
    isNullableBoundedString(value.error, WORK_RUN_DETAIL_LIMIT) &&
    (value.context === undefined || isConversationWorkRunContext(value.context)) &&
    (value.usage === undefined || isConversationWorkRunUsage(value.usage))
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

function isConversationWorkRunActivity(value: unknown): value is ConversationWorkRunActivity {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, WORK_RUN_ACTIVITY_ID_LIMIT) &&
    value.id !== "" &&
    isOneOf(WORK_RUN_ACTIVITY_KINDS, value.kind) &&
    isBoundedString(value.detail, WORK_RUN_ACTIVITY_DETAIL_LIMIT) &&
    isOneOf(WORK_RUN_ACTIVITY_STATUSES, value.status)
  );
}

export function isConversationWorkRunContext(value: unknown): value is ConversationWorkRunContext {
  return isDynamicRecord(value) && isTokenCount(value.used) && isTokenCount(value.window) && value.window > 0;
}

function isTokenCount(value: unknown): value is number {
  return isNumber(value) && Number.isSafeInteger(value) && value >= 0;
}

const SESSION_LIMIT = 1000;
const COST_LIMIT_USD = 1_000_000;

function isPercent(value: unknown): value is number {
  return isNumber(value) && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isConversationWorkRunTokens(value: unknown): value is ConversationWorkRunTokens {
  return (
    isDynamicRecord(value) &&
    isTokenCount(value.input) &&
    isTokenCount(value.cached) &&
    isTokenCount(value.cacheWrite) &&
    isTokenCount(value.output) &&
    isTokenCount(value.reasoning)
  );
}

function isConversationWorkRunLimit(value: unknown): value is ConversationWorkRunLimit {
  return (
    isDynamicRecord(value) &&
    isOneOf(WORK_RUN_LIMIT_KINDS, value.kind) &&
    isPercent(value.startPercent) &&
    isPercent(value.usedPercent) &&
    (value.resetsAt === null || isTokenCount(value.resetsAt))
  );
}

export function isConversationWorkRunUsage(value: unknown): value is ConversationWorkRunUsage {
  return (
    isDynamicRecord(value) &&
    isConversationWorkRunTokens(value.tokens) &&
    (value.costUsd === null ||
      (isNumber(value.costUsd) &&
        Number.isFinite(value.costUsd) &&
        value.costUsd >= 0 &&
        value.costUsd <= COST_LIMIT_USD)) &&
    (value.limit === null || isConversationWorkRunLimit(value.limit)) &&
    isPercent(value.taskPercent) &&
    isOneOf(WORK_RUN_TASK_BASES, value.taskBasis) &&
    isTokenCount(value.sessions) &&
    value.sessions <= SESSION_LIMIT &&
    (value.contextTokens === null || isTokenCount(value.contextTokens))
  );
}

export function workRunTokenTotal(tokens: ConversationWorkRunTokens): number {
  return tokens.input + tokens.cached + tokens.cacheWrite + tokens.output;
}
