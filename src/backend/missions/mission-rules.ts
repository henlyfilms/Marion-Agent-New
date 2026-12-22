import {
  type AccountUsage,
  type AccountUsageWindow,
  type AgentProviderId,
  type Mission,
  type MissionEndedState,
  type MissionEnding,
  type MissionSpent,
  openMissionCriteria,
} from "@marion/contracts/ipc";
import { type CauseCode, classifyFailure } from "@marion/user-errors/failure-cause";
import type { MissionTurnKind } from "./mission-store";

const MISSION_TURNS_WITHOUT_PROGRESS_LIMIT = 3;
const MISSION_BACKOFF_MS = [0, 2 * 60_000, 10 * 60_000] as const;

const MISSION_SEND_RETRY_MS = [15_000, 45_000, 120_000] as const;
const MISSION_REPORT_RETRY_MS = [30_000, 120_000] as const;
const MISSION_FAILURE_BASE_MS = 30_000;
const MISSION_FAILURE_MAX_MS = 15 * 60_000;
const MISSION_FAILURE_RETRIES = { temporary: 16, lasting: 2 } as const;
const MISSION_QUOTA_WAIT_MS = 15 * 60_000;
export const MISSION_REPORT_START_LIMIT_MS = 6 * 60 * 60_000;

const PLAN_CORRECTION_POINTS = 1;

type MissionFailureKind = "temporary" | "lasting" | "quota";

const QUOTA_CAUSES: ReadonlySet<CauseCode> = new Set(["usage_limit", "billing"]);
const LASTING_CAUSES: ReadonlySet<CauseCode> = new Set([
  "attachment_too_large",
  "attachment_type_unsupported",
  "authentication",
  "content_blocked",
  "invalid_request",
  "invalid_upload_request",
  "model_not_found",
  "permission",
]);

export function missionFailureKind(error: string | null): MissionFailureKind {
  const cause = classifyFailure(error);
  if (QUOTA_CAUSES.has(cause)) return "quota";
  return LASTING_CAUSES.has(cause) ? "lasting" : "temporary";
}

function missionFailureRetryMs(earlierFailures: number, failure: "temporary" | "lasting"): number | null {
  if (earlierFailures >= MISSION_FAILURE_RETRIES[failure]) return null;
  return Math.min(MISSION_FAILURE_BASE_MS * 2 ** earlierFailures, MISSION_FAILURE_MAX_MS);
}

export function missionSendRetryMs(earlierRetries: number): number | null {
  return MISSION_SEND_RETRY_MS[earlierRetries] ?? null;
}

export type MissionStep =
  | { kind: "end"; state: MissionEndedState; reportMissing?: true }
  | { kind: "turn"; turn: MissionTurnKind; delayMs: number; ending?: MissionEnding }
  | { kind: "block" }
  | { kind: "none" };

function missionBudgetUsed(mission: Pick<Mission, "budget" | "spent">): boolean {
  return mission.budget.kind === "tokens"
    ? mission.spent.tokens >= mission.budget.limit
    : mission.spent.planPercent >= mission.budget.limit;
}

export function missionTimeUsed(mission: Pick<Mission, "deadline">, now: number): boolean {
  return now >= Date.parse(mission.deadline);
}

function missionBackoffMs(turnsWithoutProgress: number): number {
  const index = Math.min(Math.max(0, turnsWithoutProgress), MISSION_BACKOFF_MS.length - 1);
  return MISSION_BACKOFF_MS[index] ?? 0;
}

export interface MissionTurnResult {
  mission: Mission;
  turnKind: MissionTurnKind | null;
  progressed: boolean;
  now: number;
}

export function missionStepAfterTurn(input: MissionTurnResult): { step: MissionStep; turnsWithoutProgress: number } {
  const { mission, turnKind, progressed, now } = input;
  const turnsWithoutProgress = progressed ? 0 : mission.turnsWithoutProgress + 1;
  if (mission.state !== "running") return { step: { kind: "none" }, turnsWithoutProgress };
  if (turnKind === "report") return { step: { kind: "end", state: mission.ending ?? "done" }, turnsWithoutProgress };
  if (openMissionCriteria(mission).length === 0) return { step: { kind: "end", state: "done" }, turnsWithoutProgress };
  if (missionTimeUsed(mission, now))
    return { step: { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-time" }, turnsWithoutProgress };
  if (missionBudgetUsed(mission))
    return { step: { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-budget" }, turnsWithoutProgress };
  if (turnKind === "reason") return { step: { kind: "block" }, turnsWithoutProgress };
  if (turnsWithoutProgress >= MISSION_TURNS_WITHOUT_PROGRESS_LIMIT)
    return { step: { kind: "turn", turn: "reason", delayMs: 0 }, turnsWithoutProgress };
  return {
    step: { kind: "turn", turn: "continue", delayMs: missionBackoffMs(turnsWithoutProgress) },
    turnsWithoutProgress,
  };
}

interface MissionFailedTurn {
  mission: Mission;
  turnKind: MissionTurnKind | null;
  failure: MissionFailureKind;
  ran: boolean;
  progressed: boolean;
  failedTurns: number;
  failedReports: number;
  now: number;
}

interface MissionFailureStep {
  step: MissionStep;
  failedTurns: number;
  failedReports: number;
}

function retryKind(turnKind: MissionTurnKind | null, ran: boolean, progressed: boolean): MissionTurnKind {
  if (turnKind === "reason") return "reason";
  if (turnKind === "answer" && !progressed) return "answer";
  return turnKind === "start" && !ran ? "start" : "continue";
}

export function missionStepAfterFailure(input: MissionFailedTurn): MissionFailureStep {
  const { mission, turnKind, failure, ran, progressed, failedReports, now } = input;
  const failedTurns = progressed ? 0 : input.failedTurns;
  const same = { failedTurns, failedReports };
  if (mission.state !== "running") return { step: { kind: "none" }, ...same };
  if (turnKind === "report") {
    if (mission.ending !== "out-of-time") return { step: { kind: "end", state: mission.ending ?? "done" }, ...same };
    const delayMs = failure === "lasting" ? undefined : MISSION_REPORT_RETRY_MS[failedReports];
    if (delayMs === undefined) return { step: { kind: "end", state: "out-of-time", reportMissing: true }, ...same };
    return { step: { kind: "turn", turn: "report", delayMs }, failedTurns, failedReports: failedReports + 1 };
  }
  if (openMissionCriteria(mission).length === 0) return { step: { kind: "end", state: "done" }, ...same };
  if (missionTimeUsed(mission, now))
    return { step: { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-time" }, ...same };
  if (missionBudgetUsed(mission))
    return { step: { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-budget" }, ...same };
  const turn = retryKind(turnKind, ran, progressed);
  if (failure === "quota") return { step: { kind: "turn", turn, delayMs: MISSION_QUOTA_WAIT_MS }, ...same };
  const delayMs = missionFailureRetryMs(failedTurns, failure);
  if (delayMs === null) return { step: { kind: "block" }, ...same };
  return { step: { kind: "turn", turn, delayMs }, failedTurns: failedTurns + 1, failedReports };
}

export interface PlanReading {
  percent: number;
  source: string;
}

export interface PlanBaseline {
  percent: number;
  source: string | null;
}

export function nextPlanSpent(
  spent: MissionSpent,
  baseline: PlanBaseline | null,
  current: PlanReading | null,
): { spent: MissionSpent; baseline: PlanBaseline | null } {
  if (current === null) return { spent, baseline };
  if (baseline === null || (baseline.source !== null && baseline.source !== current.source))
    return { spent, baseline: current };
  const change = current.percent - baseline.percent;
  if (change < 0 && change >= -PLAN_CORRECTION_POINTS)
    return { spent, baseline: { percent: baseline.percent, source: current.source } };
  const delta = change >= 0 ? change : current.percent;
  return { spent: { ...spent, planPercent: spent.planPercent + delta }, baseline: current };
}

export function readPlanWindow(
  usage: AccountUsage | null,
  provider: AgentProviderId,
  accountId: string | undefined,
): PlanReading | null {
  if (!usage) return null;
  const readable = usage.limits.filter((limit) => limit.id === provider && !limit.readFailed);
  const limit =
    (accountId ? readable.find((candidate) => candidate.accountId === accountId) : undefined) ??
    readable.find((candidate) => candidate.accountId === undefined);
  if (!limit) return null;
  const windows = [limit.primary, limit.secondary, limit.tertiary ?? null].filter(
    (window): window is AccountUsageWindow => window !== null && Number.isFinite(window.usedPercent),
  );
  const longest = windows.reduce<AccountUsageWindow | null>(
    (best, window) =>
      best === null || (window.windowDurationMins ?? 0) > (best.windowDurationMins ?? 0) ? window : best,
    null,
  );
  return longest
    ? {
        percent: longest.usedPercent,
        source: JSON.stringify([provider, limit.accountId ?? null, longest.windowDurationMins]),
      }
    : null;
}
