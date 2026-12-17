import { describe, expect, it } from "vite-plus/test";

import {
  usagePanelElapsedShare,
  usagePanelFigures,
  usagePanelPaceOf,
  usagePanelPeriodDays,
  usagePanelPeriodOfDays,
  usagePanelPool,
  type UsagePanelTotals,
} from "./usagePanel.ts";

const HOUR = 3_600_000;

function totals(overrides: Partial<UsagePanelTotals> = {}): UsagePanelTotals {
  return {
    costUsd: 12,
    uncachedInputTokens: 1_000,
    cachedInputTokens: 6_000,
    cacheCreationTokens: 1_000,
    outputTokens: 2_000,
    cacheSavingsUsd: 3,
    unpricedTokens: 2_000,
    sessions: 4,
    billing: {
      api: { costUsd: 5, tokens: 3_000 },
      subscription: { costUsd: 7, tokens: 4_000 },
      free: { costUsd: 0, tokens: 1_000 },
      unknown: { costUsd: 0, tokens: 2_000 },
    },
    ...overrides,
  };
}

describe("the usage panel figures", () => {
  it("splits real API spend from subscription value", () => {
    const figures = usagePanelFigures(totals());
    expect(figures.apiSpendUsd).toBe(5);
    expect(figures.subscriptionValueUsd).toBe(7);
    expect(figures.freeTokens).toBe(1_000);
    expect(figures.unknownTokens).toBe(2_000);
  });

  it("counts cached and uncached tokens the same way in both apps", () => {
    const figures = usagePanelFigures(totals());
    expect(figures.cachedTokens).toBe(6_000);
    expect(figures.uncachedTokens).toBe(4_000);
    expect(figures.processedTokens).toBe(10_000);
    expect(figures.cacheHitShare).toBe(0.75);
    expect(figures.unpricedShare).toBe(0.2);
    expect(figures.costPerMillionUsd).toBe(1_500);
    expect(figures.costPerSessionUsd).toBe(3);
  });

  it("shows no rate when nothing has a price or nothing was used", () => {
    const empty = usagePanelFigures(
      totals({
        costUsd: 0,
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        unpricedTokens: 0,
        sessions: 0,
      }),
    );
    expect(empty.cacheHitShare).toBeNull();
    expect(empty.costPerMillionUsd).toBeNull();
    expect(empty.costPerSessionUsd).toBeNull();
    expect(empty.unpricedShare).toBe(0);
  });
});

describe("the usage panel periods", () => {
  it("maps each period to its days and back", () => {
    expect(usagePanelPeriodDays("24h")).toBe(1);
    expect(usagePanelPeriodDays("1y")).toBe(365);
    expect(usagePanelPeriodOfDays(90)).toBe("90d");
    expect(usagePanelPeriodOfDays(14)).toBeNull();
  });
});

describe("the limit pace", () => {
  it("compares use with the time that has gone", () => {
    expect(usagePanelPaceOf(60, 0.4)).toBe("ahead");
    expect(usagePanelPaceOf(42, 0.4)).toBe("on");
    expect(usagePanelPaceOf(20, 0.4)).toBe("under");
  });

  it("knows the share of the window that has gone", () => {
    const now = 10 * HOUR;
    expect(usagePanelElapsedShare({ usedPercent: 0, resetsAtMs: now + 3 * HOUR, durationMins: 300 }, now)).toBe(0.4);
    expect(usagePanelElapsedShare({ usedPercent: 0, resetsAtMs: null, durationMins: 300 }, now)).toBeNull();
  });

  it("pools accounts with equal weight and an even-pace mark", () => {
    const now = 10 * HOUR;
    const pool = usagePanelPool(
      [
        { usedPercent: 80, resetsAtMs: now + 3 * HOUR, durationMins: 300 },
        { usedPercent: 20, resetsAtMs: now + 1 * HOUR, durationMins: 300 },
      ],
      now,
    );
    expect(pool).toEqual({
      usedPercent: 50,
      remainingPercent: 50,
      pace: "under",
      paceRemainingPercent: 40,
      nextResetMs: now + HOUR,
    });
    expect(usagePanelPool([], now)).toBeNull();
  });
});
