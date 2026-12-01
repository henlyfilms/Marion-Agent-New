import type { AccountUsageProviderRow } from "@marion/ui/features/account/account-usage-view";
import { planLimitUsedPercent, visiblePlanLimitRows } from "@marion/ui/features/usage/PlanLimitsBreakdown";
import { describe, expect, it } from "vitest";

function providerRow(overrides: Partial<AccountUsageProviderRow> = {}): AccountUsageProviderRow {
  return {
    provider: "codex",
    accountId: null,
    name: "Codex",
    remainingPercent: 68,
    tone: "neutral",
    windows: [
      {
        label: "5-hour window",
        remainingPercent: 68,
        tone: "neutral",
        durationMins: 300,
        resetsAt: Date.now() + 3_600_000,
        resetsAtLabel: null,
      },
    ],
    ringWindows: [],
    reportsUsage: true,
    sharedQuotaWith: null,
    readFailed: false,
    ...overrides,
  };
}

describe("PlanLimitsBreakdown helpers", () => {
  it("computes clamped used percent from remaining percent", () => {
    expect(planLimitUsedPercent(100)).toBe(0);
    expect(planLimitUsedPercent(68)).toBe(32);
    expect(planLimitUsedPercent(0)).toBe(100);
    expect(planLimitUsedPercent(-10)).toBe(100);
    expect(planLimitUsedPercent(120)).toBe(0);
    expect(planLimitUsedPercent(Number.NaN)).toBe(0);
  });

  it("filters to rows that report usage and have windows or a read failure", () => {
    const populated = providerRow({ provider: "codex" });
    const heldZero = providerRow({
      provider: "antigravity",
      name: "Gemini",
      remainingPercent: 0,
      tone: "critical",
      windows: [
        {
          label: "Gemini 4 Neon",
          remainingPercent: 0,
          tone: "critical",
          durationMins: null,
          resetsAt: null,
          resetsAtLabel: "in 2h",
        },
      ],
    });
    const failed = providerRow({ provider: "claude", name: "Claude", windows: [], readFailed: true });
    const silent = providerRow({ provider: "codex", accountId: "empty", windows: [], readFailed: false });
    const nonReporting = providerRow({ provider: "claude", accountId: "api", reportsUsage: false });

    const visible = visiblePlanLimitRows([populated, heldZero, failed, silent, nonReporting]);
    expect(visible.map((row) => row.provider)).toEqual(["codex", "antigravity", "claude"]);
  });
});
