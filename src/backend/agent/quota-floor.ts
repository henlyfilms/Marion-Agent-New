import { usageQuotaForModel } from "@marion/contracts/agent-providers";
import type { AccountUsage, AccountUsageLimit, AccountUsageWindow } from "@marion/contracts/ipc";

export const QUOTA_FLOOR_PROVIDER = "antigravity";

type QuotaFloorState = "off" | "unknown" | "allowed" | "paused";

export interface QuotaFloorDecision {
  readonly state: QuotaFloorState;
  readonly reservePercent: number;
  readonly remainingPercent: number | null;
  readonly resetsAt: number | null;
}

export interface QuotaFloorInput {
  readonly limit: AccountUsageLimit | null;
  readonly reservePercent: number;
  readonly now: number;
  readonly model?: string | null | undefined;
}

export interface QuotaFloorFile {
  readonly version: 1;
  readonly state: QuotaFloorState;
  readonly reservePercent: number;
  readonly remainingPercent: number | null;
  readonly resetsAt: string | null;
  readonly updatedAt: string;
}

export function quotaFloorLimit(usage: AccountUsage): AccountUsageLimit | null {
  return (
    usage.limits.find(
      (limit) => limit.id === QUOTA_FLOOR_PROVIDER && limit.accountId === undefined && limit.readFailed !== true,
    ) ?? null
  );
}

export function quotaFloorDecision(input: QuotaFloorInput): QuotaFloorDecision {
  const reservePercent = Math.max(0, input.reservePercent);
  const remaining = input.limit ? remainingQuota(input.limit, input.now, input.model ?? null) : null;
  const remainingPercent = remaining?.percent ?? null;
  const resetsAt = remaining?.resetsAt ?? null;
  if (reservePercent === 0) return { state: "off", reservePercent, remainingPercent, resetsAt };
  if (remainingPercent === null) return { state: "unknown", reservePercent, remainingPercent, resetsAt };
  return {
    state: remainingPercent < reservePercent ? "paused" : "allowed",
    reservePercent,
    remainingPercent,
    resetsAt,
  };
}

export function quotaFloorFile(decision: QuotaFloorDecision, observedAt: number): QuotaFloorFile {
  return {
    version: 1,
    state: decision.state,
    reservePercent: decision.reservePercent,
    remainingPercent: decision.remainingPercent,
    resetsAt: decision.resetsAt === null ? null : new Date(decision.resetsAt).toISOString(),
    updatedAt: new Date(observedAt).toISOString(),
  };
}

function remainingQuota(
  limit: AccountUsageLimit,
  now: number,
  model: string | null,
): { percent: number; resetsAt: number | null } | null {
  const quota = usageQuotaForModel(limit, model) ?? limit;
  const windows = [quota.primary, quota.secondary].filter(
    (window): window is AccountUsageWindow => window !== null && Number.isFinite(window.usedPercent),
  );
  let binding: { percent: number; resetsAt: number | null } | null = null;
  for (const window of windows) {
    const resetsAt = window.resetsAt === null ? null : window.resetsAt * 1_000;
    const percent = resetsAt !== null && resetsAt <= now ? 100 : clampPercent(100 - window.usedPercent);
    if (binding === null || percent < binding.percent) binding = { percent, resetsAt };
  }
  return binding;
}

function clampPercent(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}
