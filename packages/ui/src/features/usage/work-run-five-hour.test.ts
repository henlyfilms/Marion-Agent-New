import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { resolveFiveHourSessionDetail, resolveFiveHourSessionMeter } from "./work-run-five-hour";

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

const ACCOUNT = { usedPercent: 11, resetsAt: 1_800_000_000_000 };

describe("resolveFiveHourSessionMeter", () => {
  it("shows the run delta when the run moved the five-hour limit", () => {
    const usage = baseUsage({
      taskBasis: "tokens",
      limit: { kind: "five-hour", startPercent: 20, usedPercent: 26, resetsAt: null },
    });
    expect(resolveFiveHourSessionMeter(usage, null, true)).toEqual({ percent: 6, kind: "run-delta" });
    expect(resolveFiveHourSessionMeter(usage, null, false)).toEqual({ percent: 6, kind: "run-delta" });
  });

  it("marks the total as the account window when the usage meter already shows the delta", () => {
    const usage = baseUsage({
      taskBasis: "limit",
      limit: { kind: "five-hour", startPercent: 20, usedPercent: 26, resetsAt: null },
    });
    expect(resolveFiveHourSessionMeter(usage, null, true)).toEqual({ percent: 26, kind: "account-now" });
    expect(resolveFiveHourSessionMeter(usage, null, false)).toEqual({ percent: 26, kind: "account-at-end" });
  });

  it("never shows the account 11% as the use of one run", () => {
    expect(resolveFiveHourSessionMeter(baseUsage(), ACCOUNT, true)).toEqual({ percent: 11, kind: "account-now" });
  });

  it("never paints a finished card with the live account value", () => {
    expect(resolveFiveHourSessionMeter(baseUsage(), ACCOUNT, false)).toBeNull();
    expect(resolveFiveHourSessionDetail(baseUsage(), ACCOUNT, false)).toBeNull();
  });

  it("keeps the run's own snapshot on a finished card and labels it as the account window at the end", () => {
    const usage = baseUsage({ limit: { kind: "five-hour", startPercent: 9, usedPercent: 9, resetsAt: null } });
    expect(resolveFiveHourSessionMeter(usage, ACCOUNT, false)).toEqual({ percent: 9, kind: "account-at-end" });
    expect(resolveFiveHourSessionDetail(usage, ACCOUNT, false)).toEqual({
      usedPercent: 9,
      startPercent: null,
      deltaPercent: null,
      resetsAt: null,
      account: "account-at-end",
    });
  });

  it("returns null when neither five-hour limit nor plan usage is available", () => {
    expect(resolveFiveHourSessionMeter(null, null, true)).toBeNull();
  });
});
