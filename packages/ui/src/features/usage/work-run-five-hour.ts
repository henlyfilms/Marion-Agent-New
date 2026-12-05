import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";

export interface FiveHourPlanSnapshot {
  usedPercent: number;
  resetsAt: number | null;
}

export type FiveHourMeterKind = "run-delta" | "account-now" | "account-at-end";

export interface FiveHourSessionMeter {
  percent: number;
  kind: FiveHourMeterKind;
}

function accountKind(live: boolean): FiveHourMeterKind {
  return live ? "account-now" : "account-at-end";
}

function livePlan(plan: FiveHourPlanSnapshot | null | undefined, live: boolean): FiveHourPlanSnapshot | null {
  return live && plan && Number.isFinite(plan.usedPercent) ? plan : null;
}

export function resolveFiveHourSessionMeter(
  usage: ConversationWorkRunUsage | null | undefined,
  plan: FiveHourPlanSnapshot | null | undefined,
  live: boolean,
): FiveHourSessionMeter | null {
  const limit = usage?.limit;
  if (limit && limit.kind === "five-hour" && Number.isFinite(limit.usedPercent)) {
    const delta = limit.usedPercent - limit.startPercent;
    const alreadyShownAsUsageDelta = usage?.taskBasis === "limit";
    if (!alreadyShownAsUsageDelta && Number.isFinite(delta) && delta > 0) return { percent: delta, kind: "run-delta" };
    return { percent: Math.max(0, limit.usedPercent), kind: accountKind(live) };
  }
  const account = livePlan(plan, live);
  return account ? { percent: Math.max(0, account.usedPercent), kind: "account-now" } : null;
}

export interface FiveHourSessionDetail {
  usedPercent: number;
  startPercent: number | null;
  deltaPercent: number | null;
  resetsAt: number | null;
  account: Exclude<FiveHourMeterKind, "run-delta">;
}

export function resolveFiveHourSessionDetail(
  usage: ConversationWorkRunUsage | null | undefined,
  plan: FiveHourPlanSnapshot | null | undefined,
  live: boolean,
): FiveHourSessionDetail | null {
  const limit = usage?.limit;
  const account = livePlan(plan, live);
  if (limit && limit.kind === "five-hour" && Number.isFinite(limit.usedPercent)) {
    const delta = limit.usedPercent - limit.startPercent;
    const moved = Number.isFinite(delta) && delta > 0;
    return {
      usedPercent: Math.max(0, limit.usedPercent),
      startPercent: moved ? limit.startPercent : null,
      deltaPercent: moved ? delta : null,
      resetsAt: limit.resetsAt ?? account?.resetsAt ?? null,
      account: live ? "account-now" : "account-at-end",
    };
  }
  if (account) {
    return {
      usedPercent: Math.max(0, account.usedPercent),
      startPercent: null,
      deltaPercent: null,
      resetsAt: account.resetsAt,
      account: "account-now",
    };
  }
  return null;
}
