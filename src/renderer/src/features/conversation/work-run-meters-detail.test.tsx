import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { WorkRunMetersDetail } from "@marion/ui/features/usage/WorkRunMeters";
import { resolveFiveHourSessionDetail } from "@marion/ui/features/usage/work-run-five-hour";
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";

const RESETS_AT = 1_800_000_000_000;

function usage(overrides: Partial<ConversationWorkRunUsage> = {}): ConversationWorkRunUsage {
  return {
    tokens: { input: 50_000, cached: 3_800_000, cacheWrite: 0, output: 50_000, reasoning: 0 },
    costUsd: null,
    contextTokens: 72_300,
    taskPercent: 20,
    taskBasis: "tokens",
    sessions: 1,
    limit: null,
    ...overrides,
  };
}

describe("5-hour session detail", () => {
  it("reports the run delta and the current window when the run moved the 5-hour limit", () => {
    expect(
      resolveFiveHourSessionDetail(
        usage({ limit: { kind: "five-hour", startPercent: 5, usedPercent: 7, resetsAt: RESETS_AT } }),
        null,
      ),
    ).toEqual({ usedPercent: 7, startPercent: 5, deltaPercent: 2, resetsAt: RESETS_AT });
  });

  it("falls back to the plan when the run has no 5-hour limit", () => {
    expect(resolveFiveHourSessionDetail(usage(), { usedPercent: 31, resetsAt: RESETS_AT })).toEqual({
      usedPercent: 31,
      startPercent: null,
      deltaPercent: null,
      resetsAt: RESETS_AT,
    });
  });

  it("uses the plan reset time when the run limit has none", () => {
    expect(
      resolveFiveHourSessionDetail(
        usage({ limit: { kind: "five-hour", startPercent: 9, usedPercent: 9, resetsAt: null } }),
        {
          usedPercent: 9,
          resetsAt: RESETS_AT,
        },
      ),
    ).toEqual({ usedPercent: 9, startPercent: null, deltaPercent: null, resetsAt: RESETS_AT });
  });

  it("ignores weekly limits and missing data", () => {
    expect(
      resolveFiveHourSessionDetail(
        usage({ limit: { kind: "weekly", startPercent: 1, usedPercent: 4, resetsAt: RESETS_AT } }),
        null,
      ),
    ).toBeNull();
    expect(resolveFiveHourSessionDetail(null, { usedPercent: Number.NaN, resetsAt: null })).toBeNull();
  });
});

describe("work run meters detail", () => {
  it("shows the current active context next to the cumulative total and cache read", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={usage()}
        context={{ used: 72_300, window: 1_000_000 }}
        live
        showFiveHourPercent={false}
      />
    ));
    expect(screen.getByText("Current active context")).toBeTruthy();
    expect(screen.getByText(/^72\.3K of 1M tokens/)).toBeTruthy();
    expect(screen.getByText("Cumulative usage · live")).toBeTruthy();
    expect(screen.getByText("3.9M total · 3.8M cache read")).toBeTruthy();
    expect(screen.queryByText("5-hour session")).toBeNull();
  });

  it("shows the run impact, the current 5-hour window and the reset time", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={usage({ limit: { kind: "five-hour", startPercent: 5, usedPercent: 7, resetsAt: RESETS_AT } })}
        context={null}
        live={false}
        showFiveHourPercent
      />
    ));
    expect(screen.getByText("5-hour session")).toBeTruthy();
    expect(screen.getByText("This run: +2% (5% to 7%)")).toBeTruthy();
    expect(screen.getByText("Window now: 7% used")).toBeTruthy();
    expect(screen.getByText(/^Resets /)).toBeTruthy();
    expect(screen.queryByText(/^5-hour limit:/)).toBeNull();
  });

  it("shows the plan 5-hour window when the run has no limit snapshot", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={null}
        context={{ used: 42_000, window: 200_000 }}
        live={false}
        plan={{ usedPercent: 31, resetsAt: RESETS_AT }}
        showFiveHourPercent
      />
    ));
    expect(screen.getByText("Window now: 31% used")).toBeTruthy();
    expect(screen.queryByText(/^This run:/)).toBeNull();
    expect(screen.getByText(/^Resets /)).toBeTruthy();
  });
});
