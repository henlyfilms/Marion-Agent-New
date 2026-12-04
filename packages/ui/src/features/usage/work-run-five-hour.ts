import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";

export interface FiveHourPlanSnapshot {
  usedPercent: number;
  resetsAt: number | null;
}

export interface FiveHourSessionMeter {
  percent: number;
  isDelta: boolean;
}

/**
 * Resolves the 5-hour session usage percentage for Advanced Mode Work Cards.
 * Prefers the run's live 5-hour limit snapshot when present; falls back to the
 * provider's current 5-hour plan usage snapshot.
 */
export function resolveFiveHourSessionMeter(
  usage: ConversationWorkRunUsage | null | undefined,
  plan: FiveHourPlanSnapshot | null | undefined,
): FiveHourSessionMeter | null {
  const limit = usage?.limit;
  if (limit && limit.kind === "five-hour" && Number.isFinite(limit.usedPercent)) {
    const delta = limit.usedPercent - limit.startPercent;
    const alreadyShownAsUsageDelta = usage?.taskBasis === "limit";
    if (!alreadyShownAsUsageDelta && Number.isFinite(delta) && delta > 0) {
      return { percent: delta, isDelta: true };
    }
    return { percent: Math.max(0, limit.usedPercent), isDelta: false };
  }
  if (plan && Number.isFinite(plan.usedPercent)) {
    return { percent: Math.max(0, plan.usedPercent), isDelta: false };
  }
  return null;
}

export interface FiveHourSessionDetail {
  usedPercent: number;
  startPercent: number | null;
  deltaPercent: number | null;
  resetsAt: number | null;
}

export function resolveFiveHourSessionDetail(
  usage: ConversationWorkRunUsage | null | undefined,
  plan: FiveHourPlanSnapshot | null | undefined,
): FiveHourSessionDetail | null {
  const limit = usage?.limit;
  if (limit && limit.kind === "five-hour" && Number.isFinite(limit.usedPercent)) {
    const delta = limit.usedPercent - limit.startPercent;
    const moved = Number.isFinite(delta) && delta > 0;
    return {
      usedPercent: Math.max(0, limit.usedPercent),
      startPercent: moved ? limit.startPercent : null,
      deltaPercent: moved ? delta : null,
      resetsAt: limit.resetsAt ?? plan?.resetsAt ?? null,
    };
  }
  if (plan && Number.isFinite(plan.usedPercent)) {
    return {
      usedPercent: Math.max(0, plan.usedPercent),
      startPercent: null,
      deltaPercent: null,
      resetsAt: plan.resetsAt,
    };
  }
  return null;
}
