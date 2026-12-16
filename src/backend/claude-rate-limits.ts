import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import type {
  AccountRateLimitModelWindowResult,
  AccountRateLimitResult,
  AccountRateLimitsReadResult,
  AccountRateLimitWindowResult,
} from "./protocol";

const CLAUDE_FAMILY_WINDOWS = { seven_day_opus: "Opus", seven_day_sonnet: "Sonnet" } as const;
const CLAUDE_SCOPED_WINDOW_EVENT = "seven_day_overage_included";

export function claudeRateLimits(value: unknown): AccountRateLimitsReadResult {
  if (!isDynamicRecord(value) || value.rate_limits_available !== true || !isDynamicRecord(value.rate_limits)) {
    return { rateLimits: null, rateLimitsByLimitId: null };
  }
  const rateLimits = value.rate_limits;
  const primary = claudeUsageWindow(rateLimits.five_hour, 300);
  const secondary = claudeUsageWindow(rateLimits.seven_day, 10_080);
  const scoped = claudeScopedWindows(rateLimits);
  const families = Object.entries(CLAUDE_FAMILY_WINDOWS).flatMap(([key, name]) => {
    const window = claudeUsageWindow(rateLimits[key], 10_080);
    return window && !scoped?.some((item) => item.name === name) ? [{ name, window }] : [];
  });
  const modelWindows = [...families, ...(scoped ?? [])];
  if (!primary && !secondary && modelWindows.length === 0) return { rateLimits: null, rateLimitsByLimitId: null };
  return {
    rateLimits: {
      limitId: "claude",
      primary,
      secondary,
      modelWindows,
      ...(scoped ? {} : { modelWindowsPartial: true }),
    },
    rateLimitsByLimitId: null,
  };
}

export function claudeScopedWindows(rateLimits: DynamicRecord): AccountRateLimitModelWindowResult[] | null {
  if (!Array.isArray(rateLimits.model_scoped)) return null;
  return rateLimits.model_scoped.flatMap((entry) => {
    const window = claudeUsageWindow(entry, 10_080);
    const name = isDynamicRecord(entry) ? stringValue(entry.display_name) : null;
    return window && name ? [{ name, window }] : [];
  });
}

export function claudePushedWindows(
  info: DynamicRecord,
  scopedModelName: string | null,
): Pick<AccountRateLimitResult, "primary" | "secondary" | "modelWindows" | "modelWindowsPartial"> | null {
  const windows = isDynamicRecord(info.unifiedWindows)
    ? info.unifiedWindows
    : isString(info.rateLimitType)
      ? { [info.rateLimitType]: info }
      : {};
  const primary = claudePushedWindow(windows.five_hour, 300);
  const secondary = claudePushedWindow(windows.seven_day, 10_080);
  const names = [...Object.entries(CLAUDE_FAMILY_WINDOWS), [CLAUDE_SCOPED_WINDOW_EVENT, scopedModelName] as const];
  const modelWindows = names.flatMap(([key, name]) => {
    const window = claudePushedWindow(windows[key], 10_080);
    return window && name ? [{ name, window }] : [];
  });
  if (!primary && !secondary && modelWindows.length === 0) return null;
  return {
    ...(primary && { primary }),
    ...(secondary && { secondary }),
    modelWindows,
    modelWindowsPartial: true,
  };
}

function claudePushedWindow(value: unknown, windowDurationMins: number): AccountRateLimitWindowResult | null {
  if (!isDynamicRecord(value)) return null;
  const utilization = numberValue(value.utilization);
  if (utilization === null || utilization < 0) return null;
  return { usedPercent: utilization * 100, windowDurationMins, resetsAt: claudeResetSeconds(value.resetsAt) };
}

function claudeUsageWindow(value: unknown, windowDurationMins: number): AccountRateLimitWindowResult | null {
  if (!isDynamicRecord(value)) return null;
  const usedPercent = numberValue(value.utilization) ?? numberValue(value.percent);
  if (usedPercent === null) return null;
  const reset = stringValue(value.resets_at) ?? stringValue(value.resetsAt);
  const resetMilliseconds = reset ? Date.parse(reset) : Number.NaN;
  return {
    usedPercent,
    windowDurationMins,
    resetsAt: Number.isFinite(resetMilliseconds) ? resetMilliseconds / 1_000 : null,
  };
}

export function claudeResetSeconds(value: unknown): number | null {
  if (!isNumber(value) || !Number.isFinite(value) || value <= 0) return null;
  return value > 100_000_000_000 ? value / 1_000 : value;
}

function stringValue(value: unknown): string | null {
  return isString(value) && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  return isNumber(value) && Number.isFinite(value) ? value : null;
}
