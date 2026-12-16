import { type AccountUsageLimit, keepModelWindows, usageQuotaForModel } from "@marion/contracts/ipc";
import { spentUsageWindow } from "@marion/team-client/plan-limits";
import { describe, expect, it } from "vitest";
import { normalizeAccountUsage, quotaWindows } from "./agent/account-usage";
import { claudePushedWindows, claudeRateLimits } from "./claude-rate-limits";
import { decodeAccountRateLimitsReadResult, decodeAccountRateLimitsUpdated } from "./protocol";

const NOW = Date.parse("2026-12-15T20:00:00Z");
const RESET = "2099-12-20T07:00:00.945Z";

const RECORDED_ANSWER = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 62, resets_at: "2099-12-16T01:00:00.945Z" },
    seven_day: { utilization: 69, resets_at: RESET },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: null,
    model_scoped: [{ display_name: "Fable", utilization: 100, resets_at: RESET }],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
  },
  behaviors: null,
};

interface ChangedLimits {
  seven_day_opus?: { utilization: number; resets_at: string | null };
  model_scoped?: (typeof RECORDED_ANSWER.rate_limits)["model_scoped"] | undefined;
}

function withLimits(rateLimits: ChangedLimits) {
  return { ...RECORDED_ANSWER, rate_limits: { ...RECORDED_ANSWER.rate_limits, ...rateLimits } };
}

function readLimit(answer: unknown): AccountUsageLimit {
  const [limit] = normalizeAccountUsage(decodeAccountRateLimitsReadResult(claudeRateLimits(answer))).limits;
  if (!limit) throw new Error("Expected a Claude limit.");
  return limit;
}

describe("claudeRateLimits", () => {
  it("reads one weekly window for each model-scoped limit", () => {
    const limit = readLimit(RECORDED_ANSWER);
    expect(limit).toMatchObject({ primary: { usedPercent: 62 }, secondary: { usedPercent: 69 } });
    expect(limit.modelWindows).toEqual([
      { name: "Fable", window: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: Date.parse(RESET) / 1_000 } },
    ]);
  });

  it("lists the Opus and Sonnet weeks when the account has them", () => {
    const limit = readLimit(withLimits({ seven_day_opus: { utilization: 12, resets_at: null } }));
    expect(limit.secondary?.usedPercent).toBe(69);
    expect(limit.modelWindows?.map(({ name }) => name)).toEqual(["Opus", "Fable"]);
  });

  it("stops only the models of a spent model limit", () => {
    const limit = readLimit(RECORDED_ANSWER);
    const limits = [limit];
    const spent = (model: string) => spentUsageWindow(limits, "claude", "default", model, NOW);
    expect(spent("claude-opus-5-5")).toBeNull();
    expect(spent("claude-fable-5")?.window.usedPercent).toBe(100);
    expect(usageQuotaForModel(limit, "claude-opus-5-5")?.secondary?.usedPercent).toBe(69);
    const buckets = (model: string) =>
      quotaWindows({ limits }, "claude", model, "default").windows.map(({ usedPercent }) => usedPercent);
    expect(buckets("claude-opus-5-5")).toEqual([62, 69]);
    expect(buckets("claude-fable-5")).toEqual([100, 62, 69]);
  });

  it("keeps the last model limit when an answer does not name any, and drops it when none exists", () => {
    const first = readLimit(RECORDED_ANSWER);
    const unknown = readLimit(withLimits({ model_scoped: undefined }));
    expect(keepModelWindows(first, unknown, NOW).modelWindows).toEqual(first.modelWindows);
    expect(keepModelWindows(first, unknown, Date.parse(RESET) + 1).modelWindows).toBeUndefined();
    const none = readLimit(withLimits({ model_scoped: [] }));
    expect(keepModelWindows(first, none, NOW).modelWindows).toBeUndefined();
  });

  it("updates the model row from a pushed limit and keeps the plan rows", () => {
    const pushed = claudePushedWindows(
      { status: "allowed", rateLimitType: "seven_day_overage_included", utilization: 0.4, resetsAt: 4_102_444_800 },
      "Fable",
    );
    const [limit] = normalizeAccountUsage({
      rateLimits: decodeAccountRateLimitsUpdated({ rateLimits: { limitId: "claude", ...pushed } }),
    }).limits;
    expect(limit).toMatchObject({ primary: null, secondary: null, modelWindowsPartial: true });
    expect(limit?.modelWindows?.[0]).toMatchObject({ name: "Fable", window: { usedPercent: 40 } });
    expect(claudePushedWindows({ rateLimitType: "seven_day_overage_included", utilization: 0.4 }, null)).toBeNull();
  });
});
