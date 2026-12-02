import type { AccountUsage } from "@marion/contracts/ipc";
import { formatLiveWorkElapsed, shouldRenderWorkCard } from "@marion/ui/features/conversation/AgentActivity";
import type { AgentStep } from "@marion/ui/features/conversation/AgentSteps";
import { hasWorkRunPlan, shouldShowWorkRunMeters } from "@marion/ui/features/usage/WorkRunMeters";
import { describe, expect, it } from "vitest";
import { agentSessionUsage, workRunSessionUsage } from "./work-run-session";

describe("unified agent work card helpers", () => {
  it("never renders a work card for 0-step text-only turns", () => {
    expect(shouldRenderWorkCard(undefined)).toBe(false);
    expect(shouldRenderWorkCard(null)).toBe(false);
    expect(shouldRenderWorkCard([])).toBe(false);
  });

  it("renders a work card when one or more steps are present", () => {
    const steps: AgentStep[] = [
      { id: "s1", kind: "progress", text: "Checking repository state…" },
      { id: "s2", kind: "thinking", text: "Comparing branches" },
    ];
    expect(shouldRenderWorkCard(steps)).toBe(true);
  });

  it("formats live work elapsed durations cleanly", () => {
    expect(formatLiveWorkElapsed(0)).toBe("0s");
    expect(formatLiveWorkElapsed(1_200)).toBe("1s");
    expect(formatLiveWorkElapsed(59_900)).toBe("59s");
    expect(formatLiveWorkElapsed(65_000)).toBe("1m 05s");
    expect(formatLiveWorkElapsed(125_400)).toBe("2m 05s");
  });
});

describe("dual work card usage meters", () => {
  it("shows per-session context without falling back to cumulative 5-hour plan usage", () => {
    expect(
      shouldShowWorkRunMeters({
        usage: null,
        context: { used: 42_000, window: 200_000 },
        plan: { usedPercent: 31, resetsAt: 1_800_000_000_000 },
      }),
    ).toBe(true);
    expect(
      shouldShowWorkRunMeters({
        usage: null,
        context: null,
        plan: { usedPercent: 18, resetsAt: null },
      }),
    ).toBe(false);
    expect(hasWorkRunPlan({ usedPercent: Number.NaN, resetsAt: null })).toBe(false);
  });

  it("shows per-session usage when present and hides when only cumulative plan or nothing is present", () => {
    expect(
      shouldShowWorkRunMeters({
        usage: {
          tokens: { input: 1000, cached: 0, cacheWrite: 0, output: 500, reasoning: 0 },
          costUsd: null,
          contextTokens: null,
          taskPercent: 12,
          taskBasis: "tokens",
          sessions: 1,
          limit: null,
        },
        context: null,
        plan: { usedPercent: 45, resetsAt: null },
      }),
    ).toBe(true);
    expect(shouldShowWorkRunMeters({ usage: null, context: null, plan: null })).toBe(false);
    expect(shouldShowWorkRunMeters({ usage: undefined, context: undefined, plan: undefined })).toBe(false);
  });

  it("resolves session/weekly quota for agent providers including gemini -> antigravity and account fallback", () => {
    const accountUsage: AccountUsage = {
      limits: [
        {
          id: "claude",
          primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: 1_800_000_000_000 },
          secondary: { usedPercent: 60, windowDurationMins: 10_080, resetsAt: 1_800_500_000_000 },
        },
        {
          id: "antigravity",
          primary: null,
          secondary: { usedPercent: 52, windowDurationMins: 10_080, resetsAt: 1_800_600_000_000 },
        },
        {
          id: "codex",
          primary: { usedPercent: 80, windowDurationMins: 300, resetsAt: null },
          secondary: null,
          readFailed: true,
        },
      ],
    };

    expect(agentSessionUsage(accountUsage, "claude")).toEqual({
      usedPercent: 24,
      resetsAt: 1_800_000_000_000,
    });
    expect(workRunSessionUsage(accountUsage, "gemini")).toEqual({
      usedPercent: 52,
      resetsAt: 1_800_600_000_000,
    });
    expect(agentSessionUsage(accountUsage, "codex")).toBeNull();
    expect(agentSessionUsage(null, "claude")).toBeNull();
  });
});
