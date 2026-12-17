import { integerInRange, isBoundedString, isFiniteNumber, isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord, isString } from "./runtime-values";

const MISSION_STATES = [
  "draft",
  "running",
  "paused",
  "blocked",
  "done",
  "stopped",
  "out-of-time",
  "out-of-budget",
] as const;

export type MissionState = (typeof MISSION_STATES)[number];

const MISSION_ENDED_STATES = ["done", "stopped", "out-of-time", "out-of-budget"] as const;

export type MissionEndedState = (typeof MISSION_ENDED_STATES)[number];

const MISSION_BUDGET_KINDS = ["tokens", "plan-percent"] as const;

export type MissionBudgetKind = (typeof MISSION_BUDGET_KINDS)[number];

const MISSION_ACTIONS = ["start", "pause", "resume", "stop"] as const;

export type MissionAction = (typeof MISSION_ACTIONS)[number];

const MISSION_MESSAGE_KINDS = ["start", "continue", "reason", "report", "answer"] as const;

export type MissionMessageKind = (typeof MISSION_MESSAGE_KINDS)[number];

export const MISSION_MESSAGE_ITEM_TYPE = "mission";

export interface MissionMessageMark {
  missionId: string;
  kind: MissionMessageKind;
}

export function isMissionMessageKind(value: unknown): value is MissionMessageKind {
  return MISSION_MESSAGE_KINDS.some((kind) => kind === value);
}

export function isMissionMessageMark(value: unknown): value is MissionMessageMark {
  return isDynamicRecord(value) && isIdentifier(value.missionId) && isMissionMessageKind(value.kind);
}

export const MISSION_LIMITS = {
  objective: 2_000,
  criterion: 500,
  criteria: 20,
  evidence: 2_000,
  reason: 1_000,
  note: 1_000,
  answer: 4_000,
  maxTokens: 1_000_000_000,
  minTokens: 1_000,
  maxPlanPercent: 100,
  minPlanPercent: 1,
  maxDurationMs: 7 * 24 * 60 * 60 * 1000,
} as const;

export interface MissionBudget {
  kind: MissionBudgetKind;
  limit: number;
}

export interface MissionCriterion {
  id: string;
  text: string;
  evidence: string | null;
  closedAt: string | null;
}

export interface MissionSpent {
  tokens: number;
  planPercent: number;
}

export type MissionEnding = "out-of-time" | "out-of-budget";

export interface Mission {
  id: string;
  agentId: string;
  objective: string;
  criteria: MissionCriterion[];
  deadline: string;
  budget: MissionBudget;
  state: MissionState;
  proposedBy: "owner" | "agent";
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  spent: MissionSpent;
  turns: number;
  turnsWithoutProgress: number;
  nextTurnAt: string | null;
  ending: MissionEnding | null;
  blockedReason: string | null;
  lastNote: string | null;
  reportMissing?: true;
}

export interface MissionCriterionInput {
  id?: string | undefined;
  text: string;
}

export interface CreateMissionInput {
  agentId: string;
  objective: string;
  criteria: string[];
  deadline: string;
  budget: MissionBudget;
}

export interface UpdateMissionInput {
  missionId: string;
  objective?: string | undefined;
  criteria?: MissionCriterionInput[] | undefined;
  deadline?: string | undefined;
  budget?: MissionBudget | undefined;
}

export interface MissionActionInput {
  missionId: string;
  action: MissionAction;
}

export interface AnswerMissionInput {
  missionId: string;
  answer: string;
}

export interface MissionAlert {
  kind: "blocked" | "done";
  missionId: string;
  agentId: string;
  threadId: string | null;
  state: MissionState;
  objective: string;
  reason: string | null;
}

function isMissionState(value: unknown): value is MissionState {
  return MISSION_STATES.some((state) => state === value);
}

export function missionEnded(state: MissionState): state is MissionEndedState {
  return MISSION_ENDED_STATES.some((ended) => ended === state);
}

export function openMissionCriteria(mission: Pick<Mission, "criteria">): MissionCriterion[] {
  return mission.criteria.filter((criterion) => criterion.closedAt === null);
}

function isIsoTime(value: unknown): value is string {
  return isString(value) && value.length <= 64 && Number.isFinite(Date.parse(value));
}

function isNullableIsoTime(value: unknown): value is string | null {
  return value === null || isIsoTime(value);
}

function isNullableText(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedString(value, maximum);
}

function trimmedText(value: unknown, maximum: number): string | null {
  if (!isString(value)) return null;
  const text = value.trim();
  return text.length > 0 && text.length <= maximum ? text : null;
}

function isMissionBudget(value: unknown): value is MissionBudget {
  if (!isDynamicRecord(value) || !isFiniteNumber(value.limit)) return false;
  if (value.kind === "tokens") return integerInRange(value.limit, MISSION_LIMITS.minTokens, MISSION_LIMITS.maxTokens);
  if (value.kind === "plan-percent")
    return value.limit >= MISSION_LIMITS.minPlanPercent && value.limit <= MISSION_LIMITS.maxPlanPercent;
  return false;
}

function isMissionCriterion(value: unknown): value is MissionCriterion {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isBoundedString(value.text, MISSION_LIMITS.criterion) &&
    isNullableText(value.evidence, MISSION_LIMITS.evidence) &&
    isNullableIsoTime(value.closedAt)
  );
}

function isMissionSpent(value: unknown): value is MissionSpent {
  return isDynamicRecord(value) && isFiniteNumber(value.tokens) && isFiniteNumber(value.planPercent);
}

export function isMission(value: unknown): value is Mission {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    isIdentifier(value.agentId) &&
    isBoundedString(value.objective, MISSION_LIMITS.objective) &&
    Array.isArray(value.criteria) &&
    value.criteria.length <= MISSION_LIMITS.criteria &&
    value.criteria.every(isMissionCriterion) &&
    isIsoTime(value.deadline) &&
    isMissionBudget(value.budget) &&
    isMissionState(value.state) &&
    (value.proposedBy === "owner" || value.proposedBy === "agent") &&
    isIsoTime(value.createdAt) &&
    isIsoTime(value.updatedAt) &&
    isNullableIsoTime(value.startedAt) &&
    isNullableIsoTime(value.endedAt) &&
    isMissionSpent(value.spent) &&
    integerInRange(value.turns, 0, Number.MAX_SAFE_INTEGER) &&
    integerInRange(value.turnsWithoutProgress, 0, Number.MAX_SAFE_INTEGER) &&
    isNullableIsoTime(value.nextTurnAt) &&
    (value.ending === null || value.ending === "out-of-time" || value.ending === "out-of-budget") &&
    isNullableText(value.blockedReason, MISSION_LIMITS.reason) &&
    isNullableText(value.lastNote, MISSION_LIMITS.note) &&
    (value.reportMissing === undefined || value.reportMissing === true)
  );
}

export function isMissionList(value: unknown): value is Mission[] {
  return Array.isArray(value) && value.every(isMission);
}

export function isMissionAlert(value: unknown): value is MissionAlert {
  return (
    isDynamicRecord(value) &&
    (value.kind === "blocked" || value.kind === "done") &&
    isIdentifier(value.missionId) &&
    isIdentifier(value.agentId) &&
    (value.threadId === null || isIdentifier(value.threadId)) &&
    isMissionState(value.state) &&
    isBoundedString(value.objective, MISSION_LIMITS.objective) &&
    isNullableText(value.reason, MISSION_LIMITS.reason)
  );
}

function decodeCriteriaTexts(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MISSION_LIMITS.criteria) return null;
  const texts: string[] = [];
  for (const item of value) {
    const text = trimmedText(item, MISSION_LIMITS.criterion);
    if (text === null) return null;
    texts.push(text);
  }
  return texts;
}

function decodeCriterionInputs(value: unknown): MissionCriterionInput[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MISSION_LIMITS.criteria) return null;
  const items: MissionCriterionInput[] = [];
  for (const item of value) {
    if (!isDynamicRecord(item)) return null;
    const text = trimmedText(item.text, MISSION_LIMITS.criterion);
    if (text === null || (item.id !== undefined && !isIdentifier(item.id))) return null;
    items.push(item.id === undefined ? { text } : { id: item.id, text });
  }
  return items;
}

export function decodeCreateMissionInput(value: unknown): CreateMissionInput | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.agentId)) return null;
  const objective = trimmedText(value.objective, MISSION_LIMITS.objective);
  const criteria = decodeCriteriaTexts(value.criteria);
  if (objective === null || criteria === null || !isIsoTime(value.deadline) || !isMissionBudget(value.budget))
    return null;
  return {
    agentId: value.agentId,
    objective,
    criteria,
    deadline: value.deadline,
    budget: { kind: value.budget.kind, limit: value.budget.limit },
  };
}

export function decodeUpdateMissionInput(value: unknown): UpdateMissionInput | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.missionId)) return null;
  const input: UpdateMissionInput = { missionId: value.missionId };
  if (value.objective !== undefined) {
    const objective = trimmedText(value.objective, MISSION_LIMITS.objective);
    if (objective === null) return null;
    input.objective = objective;
  }
  if (value.criteria !== undefined) {
    const criteria = decodeCriterionInputs(value.criteria);
    if (criteria === null) return null;
    input.criteria = criteria;
  }
  if (value.deadline !== undefined) {
    if (!isIsoTime(value.deadline)) return null;
    input.deadline = value.deadline;
  }
  if (value.budget !== undefined) {
    if (!isMissionBudget(value.budget)) return null;
    input.budget = { kind: value.budget.kind, limit: value.budget.limit };
  }
  return input;
}

export function decodeMissionActionInput(value: unknown): MissionActionInput | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.missionId)) return null;
  const action = MISSION_ACTIONS.find((candidate) => candidate === value.action);
  return action ? { missionId: value.missionId, action } : null;
}

export function decodeAnswerMissionInput(value: unknown): AnswerMissionInput | null {
  if (!isDynamicRecord(value) || !isIdentifier(value.missionId)) return null;
  const answer = trimmedText(value.answer, MISSION_LIMITS.answer);
  return answer === null ? null : { missionId: value.missionId, answer };
}

export function decodeMissionId(value: unknown): string | null {
  return isIdentifier(value) ? value : null;
}
