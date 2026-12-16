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
import type { MissionTurnKind } from "./mission-store";

const MISSION_TURNS_WITHOUT_PROGRESS_LIMIT = 3;
const MISSION_BACKOFF_MS = [0, 2 * 60_000, 10 * 60_000] as const;

const MISSION_SEND_RETRY_MS = [15_000, 45_000, 120_000] as const;

export function missionSendRetryMs(earlierRetries: number): number | null {
  return MISSION_SEND_RETRY_MS[earlierRetries] ?? null;
}

export type MissionStep =
  | { kind: "end"; state: MissionEndedState }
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

export function nextPlanSpent(
  spent: MissionSpent,
  baseline: number | null,
  current: number | null,
): { spent: MissionSpent; baseline: number | null } {
  if (current === null) return { spent, baseline };
  if (baseline === null) return { spent, baseline: current };
  const delta = current >= baseline ? current - baseline : current;
  return { spent: { ...spent, planPercent: spent.planPercent + delta }, baseline: current };
}

export function planWindowPercent(
  usage: AccountUsage | null,
  provider: AgentProviderId,
  accountId: string | undefined,
): number | null {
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
  return longest?.usedPercent ?? null;
}
