import type { ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { WorkRunMeters, WorkRunMetersDetail } from "@marion/ui/features/usage/WorkRunMeters";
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
        true,
      ),
    ).toEqual({ usedPercent: 7, startPercent: 5, deltaPercent: 2, resetsAt: RESETS_AT, account: "account-now" });
  });

  it("falls back to the live plan only while the run is live", () => {
    expect(resolveFiveHourSessionDetail(usage(), { usedPercent: 31, resetsAt: RESETS_AT }, true)).toEqual({
      usedPercent: 31,
      startPercent: null,
      deltaPercent: null,
      resetsAt: RESETS_AT,
      account: "account-now",
    });
    expect(resolveFiveHourSessionDetail(usage(), { usedPercent: 31, resetsAt: RESETS_AT }, false)).toBeNull();
  });

  it("uses the plan reset time when the run limit has none", () => {
    expect(
      resolveFiveHourSessionDetail(
        usage({ limit: { kind: "five-hour", startPercent: 9, usedPercent: 9, resetsAt: null } }),
        {
          usedPercent: 9,
          resetsAt: RESETS_AT,
        },
        true,
      ),
    ).toEqual({ usedPercent: 9, startPercent: null, deltaPercent: null, resetsAt: RESETS_AT, account: "account-now" });
  });

  it("ignores weekly limits and missing data", () => {
    expect(
      resolveFiveHourSessionDetail(
        usage({ limit: { kind: "weekly", startPercent: 1, usedPercent: 4, resetsAt: RESETS_AT } }),
        null,
        true,
      ),
    ).toBeNull();
    expect(resolveFiveHourSessionDetail(null, { usedPercent: Number.NaN, resetsAt: null }, true)).toBeNull();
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
    expect(screen.getByText("Run total, cumulative · live")).toBeTruthy();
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
    expect(screen.getByText("5-hour limit")).toBeTruthy();
    expect(screen.getByText("This run: +2% (5% to 7%)")).toBeTruthy();
    expect(screen.getByText("Account window when this run ended: 7% used by all work")).toBeTruthy();
    expect(screen.getByText(/^Reset time then: /)).toBeTruthy();
    expect(screen.queryByText(/^5-hour limit:/)).toBeNull();
  });

  it("shows the live account 5-hour window, apart from the run, when the run has no limit snapshot", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={null}
        context={{ used: 42_000, window: 200_000 }}
        live
        plan={{ usedPercent: 31, resetsAt: RESETS_AT }}
        showFiveHourPercent
      />
    ));
    expect(screen.getByText("Account window now: 31% used by all work")).toBeTruthy();
    expect(screen.queryByText(/^This run:/)).toBeNull();
    expect(screen.getByText(/^Resets /)).toBeTruthy();
  });

  it("shows no live account value on a finished card", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={usage()}
        context={{ used: 42_000, window: 200_000 }}
        live={false}
        plan={{ usedPercent: 31, resetsAt: RESETS_AT }}
        showFiveHourPercent
      />
    ));
    expect(screen.queryByText("5-hour limit")).toBeNull();
    expect(screen.queryByText(/31%/)).toBeNull();
  });

  it("says that a run with no 5-hour movement did not use the account share", () => {
    render(() => (
      <WorkRunMetersDetail
        usage={usage({ limit: { kind: "five-hour", startPercent: 11, usedPercent: 11, resetsAt: RESETS_AT } })}
        context={null}
        live
        showFiveHourPercent
      />
    ));
    expect(screen.getByText("This run: no change seen")).toBeTruthy();
    expect(screen.getByText("Account window now: 11% used by all work")).toBeTruthy();
  });
});

describe("work run meters", () => {
  it("names cumulative cache reads, the active context and the account 5-hour window apart", () => {
    render(() => (
      <WorkRunMeters
        usage={usage()}
        context={{ used: 72_300, window: 1_000_000 }}
        live
        plan={{ usedPercent: 11, resetsAt: RESETS_AT }}
        showFiveHourPercent
      />
    ));
    const meters = screen.getByLabelText(/^Run total, cumulative:/u);
    const label = meters.getAttribute("aria-label") ?? "";
    expect(label).toContain("Run total, cumulative: 3,900,000 tokens, with 3,800,000 cache reads");
    expect(label).toContain("Active context now: 72,300 of 1,000,000 tokens");
    expect(label).toContain("Account 5-hour window now: 11% used by all work, not by this run alone");
    expect(screen.getByText("run total")).toBeTruthy();
    expect(screen.getByText("context")).toBeTruthy();
    expect(screen.getByText("5h acct")).toBeTruthy();
  });

  it("shows the run share of the 5-hour limit as a delta with its own caption", () => {
    render(() => (
      <WorkRunMeters
        usage={usage({ limit: { kind: "five-hour", startPercent: 9, usedPercent: 11, resetsAt: RESETS_AT } })}
        context={null}
        live={false}
        plan={{ usedPercent: 40, resetsAt: RESETS_AT }}
        showFiveHourPercent
      />
    ));
    expect(screen.getByText("+2%")).toBeTruthy();
    expect(screen.getByText("5h run")).toBeTruthy();
    expect(screen.queryByText("40%")).toBeNull();
  });

  it("does not call a share of the limit a run total", () => {
    render(() => (
      <WorkRunMeters
        usage={usage({
          taskPercent: 13,
          taskBasis: "limit",
          limit: { kind: "weekly", startPercent: 20, usedPercent: 33, resetsAt: RESETS_AT },
        })}
        context={null}
        live={false}
        plan={null}
      />
    ));
    expect(screen.getByText("+13%")).toBeTruthy();
    expect(screen.getByText("run share")).toBeTruthy();
    expect(screen.queryByText("run total")).toBeNull();
  });
});
