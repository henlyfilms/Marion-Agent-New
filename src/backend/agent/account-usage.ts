import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AccountUsage,
  type AccountUsageGroup,
  type AccountUsageLimit,
  type AccountUsageWindow,
  type AgentProviderId,
  accountUsageCoversModel,
  MAX_USAGE_GROUPS,
  usageModelWindow,
  usageQuotaForModel,
} from "@marion/contracts/ipc";
import { isNumber } from "@marion/contracts/runtime-values";
import type { AccountRateLimitGroupResult, AccountRateLimitResult, AccountRateLimitsReadResult } from "../protocol";

export function normalizeAccountUsage(
  rateLimits: AccountRateLimitsReadResult | null,
  model?: string,
  reservation = false,
): AccountUsage {
  const entries = rateLimits?.rateLimitsByLimitId
    ? Object.entries(rateLimits.rateLimitsByLimitId).filter((entry): entry is [string, AccountRateLimitResult] =>
        Boolean(entry[1]),
      )
    : [];
  const fallback: [string, AccountRateLimitResult] | null = rateLimits?.rateLimits
    ? [rateLimits.rateLimits.limitId ?? "codex", rateLimits.rateLimits]
    : null;
  const selectedEntries = model
    ? selectModelRateLimits(entries, model, fallback, reservation)
    : fallback
      ? [fallback]
      : entries;
  const limits = selectedEntries.map(([id, limit]) => normalizeAccountLimit(id, limit));
  const groups = rateLimits?.groups?.slice(0, MAX_USAGE_GROUPS).map(normalizeUsageGroup);
  if (groups?.length && limits.length === 1 && limits[0]) limits[0] = { ...limits[0], groups };
  if (rateLimits?.sharedQuotaWith && limits.length === 1 && limits[0])
    limits[0] = { ...limits[0], sharedQuotaWith: rateLimits.sharedQuotaWith };
  const tertiary = normalizeUsageWindow(rateLimits?.tertiary);
  if (tertiary && limits.length === 1 && limits[0]) limits[0] = { ...limits[0], tertiary };

  return { limits };
}

function normalizeUsageGroup(group: AccountRateLimitGroupResult): AccountUsageGroup {
  return {
    name: group.name.slice(0, INPUT_LIMITS.identifier),
    models: group.models.slice(0, MAX_USAGE_GROUPS).map((model) => model.slice(0, INPUT_LIMITS.identifier)),
    primary: normalizeUsageWindow(group.primary),
    secondary: normalizeUsageWindow(group.secondary),
  };
}

export function usageWindowHasReset(limit: AccountUsageLimit): boolean {
  const now = Date.now() / 1_000;
  return allUsageWindows(limit).some((window) => window?.resetsAt != null && window.resetsAt <= now);
}

export function usageWindowResetSince(limit: AccountUsageLimit, sinceMs: number): boolean {
  const now = Date.now() / 1_000;
  const since = sinceMs / 1_000;
  return allUsageWindows(limit).some(
    (window) => window?.resetsAt != null && window.resetsAt > since && window.resetsAt <= now,
  );
}

function allUsageWindows(limit: AccountUsageLimit) {
  return [
    ...[limit, ...(limit.groups ?? [])].flatMap(usageWindows),
    ...(limit.modelWindows ?? []).map(({ window }) => window),
  ];
}

function usageWindows(limit: Pick<AccountUsageLimit, "primary" | "secondary" | "tertiary">) {
  return [limit.primary, limit.secondary, limit.tertiary];
}

function selectModelRateLimits(
  entries: Array<[string, AccountRateLimitResult]>,
  model: string,
  fallback: [string, AccountRateLimitResult] | null,
  reservation: boolean,
): Array<[string, AccountRateLimitResult]> {
  const normalizedModel = model.trim().toLowerCase();
  const modelSpecific = entries.filter(([, limit]) =>
    [limit.limitName, limit.normalModelSlug].some((candidate) => candidate?.trim().toLowerCase() === normalizedModel),
  );
  if (modelSpecific.length > 0) {
    if (!reservation) return modelSpecific;
    const common = entries.find(([id, limit]) => (limit.limitId ?? id) === "codex") ?? fallback;
    if (!common || modelSpecific.some(([id, limit]) => (limit.limitId ?? id) === (common[1].limitId ?? common[0])))
      return modelSpecific;
    return [common, ...modelSpecific];
  }
  if (fallback) return [fallback];
  return entries.filter(([id, limit]) => id === "codex" || limit.limitId === "codex");
}

function normalizeAccountLimit(id: string, limit: AccountRateLimitResult): AccountUsageLimit {
  const modelWindows = limit.modelWindows?.slice(0, MAX_USAGE_GROUPS).flatMap(({ name, window }) => {
    const normalized = normalizeUsageWindow(window);
    return normalized ? [{ name: name.slice(0, INPUT_LIMITS.identifier), window: normalized }] : [];
  });
  return {
    id: limit.limitId ?? id,
    primary: normalizeUsageWindow(limit.primary),
    secondary: normalizeUsageWindow(limit.secondary),
    ...(modelWindows === undefined ? {} : { modelWindows }),
    ...(limit.modelWindowsPartial ? { modelWindowsPartial: true } : {}),
    ...(limit.credits === undefined ? {} : { creditsAvailable: limit.credits?.available ?? false }),
  };
}

function normalizeUsageWindow(window: AccountRateLimitResult["primary"]): AccountUsageWindow | null {
  const usedPercent = finiteNumberOrNull(window?.usedPercent);
  if (usedPercent === null) return null;
  return {
    usedPercent: Math.max(0, Math.min(100, usedPercent)),
    windowDurationMins: finiteNumberOrNull(window?.windowDurationMins),
    resetsAt: finiteNumberOrNull(window?.resetsAt),
  };
}

export function finiteNumberOrNull(value: unknown): number | null {
  return isNumber(value) && Number.isFinite(value) ? value : null;
}

export interface QuotaWindow extends AccountUsageWindow {
  bucket: string;
  shared: boolean;
}

export function quotaWindows(
  usage: AccountUsage,
  provider: AgentProviderId,
  model: string,
  accountId: string,
): { windows: QuotaWindow[]; complete: boolean } {
  if (!accountUsageCoversModel(provider, model)) return { windows: [], complete: false };
  const applicable = usage.limits.filter((limit) => limit.accountId === undefined || limit.accountId === accountId);
  const windows: QuotaWindow[] = [];
  let complete = applicable.length > 0;
  for (const limit of applicable) {
    if (limit.readFailed) {
      complete = false;
      continue;
    }
    const groups = (limit.groups ?? []).filter(
      (group) => group.models.length === 0 || usageQuotaForModel({ ...limit, groups: [group] }, model),
    );
    const buckets = groups.map((group) => ({
      id: ["group", limit.id, group.name],
      windows: usageWindows(group),
      shared: group.models.length === 0,
    }));
    const own = (limit.modelWindows ?? []).filter(({ name, window }) =>
      usageModelWindow({ modelWindows: [{ name, window }] }, model),
    );
    for (const { name, window } of own)
      buckets.push({ id: ["group", limit.id, name.toLowerCase()], windows: [null, window], shared: false });
    if (provider !== "antigravity" || !limit.groups?.length)
      buckets.push({ id: ["limit", limit.id], windows: usageWindows(limit), shared: limit.id === provider });
    for (const bucket of buckets) {
      if (bucket.id[0] === "group" && !bucket.windows.some(Boolean)) complete = false;
      for (const [index, window] of bucket.windows.entries()) {
        if (!window) continue;
        if (provider === "antigravity" && window.resetsAt === 0) {
          complete = false;
          continue;
        }
        windows.push({ ...window, bucket: JSON.stringify([...bucket.id, index]), shared: bucket.shared });
      }
    }
  }
  return { windows, complete: complete && windows.length > 0 };
}
