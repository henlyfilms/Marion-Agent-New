import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { resolveFiveHourSessionMeter } from "./work-run-five-hour";

function baseUsage(overrides: Partial<ConversationWorkRunUsage> = {}): ConversationWorkRunUsage {
  return {
    tokens: { input: 1000, cached: 0, cacheWrite: 0, output: 200, reasoning: 0 },
    costUsd: 0.02,
    contextTokens: 1200,
    sessions: 1,
    taskPercent: 4,
    taskBasis: "tokens",
    limit: null,
    ...overrides,
  };
}

describe("resolveFiveHourSessionMeter", () => {
  it("returns incremental delta when five-hour limit moved and taskBasis is not limit", () => {
    const usage = baseUsage({
      taskBasis: "tokens",
      limit: { kind: "five-hour", startPercent: 20, usedPercent: 26, resetsAt: null },
    });
    expect(resolveFiveHourSessionMeter(usage, null)).toEqual({ percent: 6, isDelta: true });
  });

  it("returns total five-hour used percent when taskBasis already displays the delta", () => {
    const usage = baseUsage({
      taskBasis: "limit",
      limit: { kind: "five-hour", startPercent: 20, usedPercent: 26, resetsAt: null },
    });
    expect(resolveFiveHourSessionMeter(usage, null)).toEqual({ percent: 26, isDelta: false });
  });

  it("falls back to provider 5-hour plan usage when run has no five-hour limit", () => {
    expect(resolveFiveHourSessionMeter(baseUsage(), { usedPercent: 34, resetsAt: null })).toEqual({
      percent: 34,
      isDelta: false,
    });
  });

  it("returns null when neither five-hour limit nor plan usage is available", () => {
    expect(resolveFiveHourSessionMeter(null, null)).toBeNull();
  });
});
