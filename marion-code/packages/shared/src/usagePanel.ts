import type { UsageBillingKind } from "./usagePricing.ts";

export const USAGE_PANEL_PERIODS = [
  { id: "24h", days: 1 },
  { id: "7d", days: 7 },
  { id: "30d", days: 30 },
  { id: "90d", days: 90 },
  { id: "1y", days: 365 },
] as const;

export type UsagePanelPeriod = (typeof USAGE_PANEL_PERIODS)[number]["id"];

export const USAGE_PANEL_VIEWS = ["overview", "limits"] as const;

export type UsagePanelView = (typeof USAGE_PANEL_VIEWS)[number];

export function usagePanelPeriodDays(period: UsagePanelPeriod): number {
  return USAGE_PANEL_PERIODS.find((option) => option.id === period)?.days ?? 30;
}

export function usagePanelPeriodOfDays(days: number): UsagePanelPeriod | null {
  return USAGE_PANEL_PERIODS.find((option) => option.days === days)?.id ?? null;
}

export interface UsagePanelBilling {
  readonly costUsd: number;
  readonly tokens: number;
}

export interface UsagePanelTotals {
  readonly costUsd: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly cacheSavingsUsd: number;
  readonly unpricedTokens: number;
  readonly sessions: number;
  readonly billing: Readonly<Record<UsageBillingKind, UsagePanelBilling>>;
}

export interface UsagePanelFigures {
  readonly apiSpendUsd: number;
  readonly subscriptionValueUsd: number;
  readonly unknownCostUsd: number;
  readonly unknownTokens: number;
  readonly freeTokens: number;
  readonly totalCostUsd: number;
  readonly processedTokens: number;
  readonly cachedTokens: number;
  readonly uncachedTokens: number;
  readonly outputTokens: number;
  readonly cacheSavingsUsd: number;
  readonly unpricedTokens: number;
  readonly unpricedShare: number;
  readonly cacheHitShare: number | null;
  readonly costPerMillionUsd: number | null;
  readonly costPerSessionUsd: number | null;
  readonly sessions: number;
}

export function usagePanelFigures(totals: UsagePanelTotals): UsagePanelFigures {
  const cachedTokens = totals.cachedInputTokens;
  const uncachedTokens =
    totals.uncachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;
  const processedTokens = cachedTokens + uncachedTokens;
  const input = totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
  const pricedTokens = processedTokens - totals.unpricedTokens;
  return {
    apiSpendUsd: totals.billing.api.costUsd,
    subscriptionValueUsd: totals.billing.subscription.costUsd,
    unknownCostUsd: totals.billing.unknown.costUsd,
    unknownTokens: totals.billing.unknown.tokens,
    freeTokens: totals.billing.free.tokens,
    totalCostUsd: totals.costUsd,
    processedTokens,
    cachedTokens,
    uncachedTokens,
    outputTokens: totals.outputTokens,
    cacheSavingsUsd: totals.cacheSavingsUsd,
    unpricedTokens: totals.unpricedTokens,
    unpricedShare: processedTokens > 0 ? totals.unpricedTokens / processedTokens : 0,
    cacheHitShare: input > 0 ? totals.cachedInputTokens / input : null,
    costPerMillionUsd:
      pricedTokens > 0 && totals.costUsd > 0 ? (totals.costUsd / pricedTokens) * 1_000_000 : null,
    costPerSessionUsd:
      totals.sessions > 0 && totals.costUsd > 0 ? totals.costUsd / totals.sessions : null,
    sessions: totals.sessions,
  };
}

export type UsagePanelPace = "ahead" | "on" | "under";

export interface UsagePanelWindow {
  readonly usedPercent: number;
  readonly resetsAtMs: number | null;
  readonly durationMins: number | null;
}

export function usagePanelElapsedShare(window: UsagePanelWindow, now: number): number | null {
  if (window.resetsAtMs === null || window.durationMins === null) return null;
  const length = window.durationMins * 60_000;
  if (!(length > 0)) return null;
  return Math.max(0, Math.min(1, (length - (window.resetsAtMs - now)) / length));
}

export function usagePanelPaceOf(usedPercent: number, elapsedShare: number): UsagePanelPace {
  const gap = usedPercent - elapsedShare * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

export interface UsagePanelPool {
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly pace: UsagePanelPace | null;
  readonly paceRemainingPercent: number | null;
  readonly nextResetMs: number | null;
}

function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

export function usagePanelPool(
  windows: readonly UsagePanelWindow[],
  now: number,
): UsagePanelPool | null {
  if (windows.length === 0) return null;
  const used = windows.reduce((sum, window) => sum + clampPercent(window.usedPercent), 0);
  const usedPercent = used / windows.length;
  const timed = windows.flatMap((window) => {
    const elapsed = usagePanelElapsedShare(window, now);
    return elapsed === null ? [] : [{ used: clampPercent(window.usedPercent), elapsed }];
  });
  const timedUsed = timed.reduce((sum, entry) => sum + entry.used, 0) / (timed.length || 1);
  const elapsed =
    timed.length > 0 ? timed.reduce((sum, entry) => sum + entry.elapsed, 0) / timed.length : null;
  const resets = windows
    .map((window) => window.resetsAtMs)
    .filter((at): at is number => at !== null && at > now);
  return {
    usedPercent: Math.round(usedPercent),
    remainingPercent: Math.round(100 - usedPercent),
    pace: elapsed === null ? null : usagePanelPaceOf(timedUsed, elapsed),
    paceRemainingPercent: elapsed === null ? null : Math.round((1 - elapsed) * 100),
    nextResetMs: resets.length > 0 ? Math.min(...resets) : null,
  };
}
