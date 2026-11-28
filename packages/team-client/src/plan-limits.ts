import {
  type AccountUsageLimit,
  type AccountUsageWindow,
  type AgentProviderId,
  accountUsageCoversModel,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  usageQuotaForModel,
} from "@openbot/contracts/ipc";

export type PlanLimitTone = "neutral" | "warning" | "critical";

export type PlanLimitWindowKind =
  | { kind: "limit" | "weekly" | "monthly" | "daily" | "fiveHour" }
  | { kind: "hours"; hours: number }
  | { kind: "minutes"; minutes: number };

export function planLimitWindowKind(durationMins: number | null): PlanLimitWindowKind {
  if (durationMins === null) return { kind: "limit" };
  if (nearDuration(durationMins, 10_080)) return { kind: "weekly" };
  if (nearDuration(durationMins, 43_200) || nearDuration(durationMins, 40_320)) return { kind: "monthly" };
  if (nearDuration(durationMins, 1_440)) return { kind: "daily" };
  if (nearDuration(durationMins, 300)) return { kind: "fiveHour" };
  if (durationMins >= 60 && durationMins % 60 === 0) return { kind: "hours", hours: durationMins / 60 };
  return { kind: "minutes", minutes: Math.round(durationMins) };
}

function nearDuration(durationMins: number, targetMins: number): boolean {
  return Math.abs(durationMins - targetMins) <= targetMins * 0.05;
}

export function usageRemainingPercent(usedPercent: number): number {
  return Math.max(0, Math.round(100 - usedPercent));
}

export function usageTone(remainingPercent: number | null): PlanLimitTone {
  if (remainingPercent === null || remainingPercent >= 30) return "neutral";
  return remainingPercent < 10 ? "critical" : "warning";
}

export function usagePaceRemainingPercent(
  durationMins: number | null,
  resetsAt: number | null,
  nowMs: number,
): number | null {
  if (durationMins === null || durationMins <= 0 || resetsAt === null) return null;
  const leftMins = (resetsAt * 1_000 - nowMs) / 60_000;
  if (!(leftMins > 0) || leftMins > durationMins * 1.05) return null;
  return Math.min(100, (leftMins / durationMins) * 100);
}

export function reportedUsageWindows(
  limit: Pick<AccountUsageLimit, "primary" | "secondary" | "tertiary">,
): AccountUsageWindow[] {
  return [limit.primary, limit.secondary, limit.tertiary]
    .filter((window): window is AccountUsageWindow => window != null)
    .sort(
      (left, right) =>
        (left.windowDurationMins ?? Number.POSITIVE_INFINITY) - (right.windowDurationMins ?? Number.POSITIVE_INFINITY),
    );
}

export interface SpentUsageWindow {
  slot: "primary" | "secondary";
  window: AccountUsageWindow;
  covers: boolean;
  onCredits: boolean;
}

export function spentUsageWindow(
  limits: readonly AccountUsageLimit[] | undefined,
  provider: AgentProviderId,
  accountId: string,
  model: string | null | undefined,
  nowMs: number,
): SpentUsageWindow | null {
  for (const limit of limits ?? []) {
    if (limit.id !== provider || (limit.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) !== accountId) continue;
    const quota = usageQuotaForModel(limit, model);
    if (!quota) continue;
    let spent: SpentUsageWindow | null = null;
    for (const slot of ["primary", "secondary"] as const) {
      const window = quota[slot];
      if (!window || window.usedPercent < 100) continue;
      if (window.resetsAt !== null && window.resetsAt * 1_000 <= nowMs) continue;
      if (spent && (window.resetsAt ?? Number.POSITIVE_INFINITY) <= (spent.window.resetsAt ?? Number.POSITIVE_INFINITY))
        continue;
      spent = {
        slot,
        window,
        covers: quota !== limit || accountUsageCoversModel(provider, model),
        onCredits: limit.creditsAvailable === true,
      };
    }
    if (spent) return spent;
  }
  return null;
}
