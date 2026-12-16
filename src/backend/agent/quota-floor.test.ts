import type { AccountUsage, AccountUsageLimit } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import {
  lowestQuotaFloorGroup,
  quotaFloorDecision,
  quotaFloorFile,
  quotaFloorGroups,
  quotaFloorLimit,
} from "./quota-floor";
import { QuotaFloorGuard } from "./quota-floor-guard";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const IN_ONE_HOUR = (NOW + 60 * 60_000) / 1_000;
const ONE_HOUR_AGO = (NOW - 60 * 60_000) / 1_000;

function limit(usedPercent: number, resetsAt: number | null = IN_ONE_HOUR): AccountUsageLimit {
  return {
    id: "antigravity",
    primary: { usedPercent, windowDurationMins: 300, resetsAt },
    secondary: { usedPercent: 10, windowDurationMins: 10_080, resetsAt: IN_ONE_HOUR + 86_400 },
  };
}

describe("quotaFloorDecision", () => {
  it("pauses below the reserve and allows at or above it", () => {
    expect(quotaFloorDecision({ limit: limit(90), reservePercent: 15, now: NOW })).toEqual({
      state: "paused",
      reservePercent: 15,
      remainingPercent: 10,
      resetsAt: IN_ONE_HOUR * 1_000,
    });
    expect(quotaFloorDecision({ limit: limit(85), reservePercent: 15, now: NOW }).state).toBe("allowed");
    expect(quotaFloorDecision({ limit: limit(20), reservePercent: 15, now: NOW }).state).toBe("allowed");
  });

  it("uses the window with the least quota left", () => {
    const tight: AccountUsageLimit = {
      id: "antigravity",
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: IN_ONE_HOUR },
      secondary: { usedPercent: 95, windowDurationMins: 10_080, resetsAt: IN_ONE_HOUR + 3_600 },
    };
    const decision = quotaFloorDecision({ limit: tight, reservePercent: 15, now: NOW });
    expect(decision.state).toBe("paused");
    expect(decision.remainingPercent).toBe(5);
    expect(decision.resetsAt).toBe((IN_ONE_HOUR + 3_600) * 1_000);
  });

  it("treats a window that already reset as full", () => {
    expect(quotaFloorDecision({ limit: limit(99, ONE_HOUR_AGO), reservePercent: 15, now: NOW }).state).toBe("allowed");
  });

  it("does not pause when the usage is unknown or the reserve is off", () => {
    expect(quotaFloorDecision({ limit: null, reservePercent: 15, now: NOW }).state).toBe("unknown");
    expect(
      quotaFloorDecision({
        limit: { id: "antigravity", primary: null, secondary: null },
        reservePercent: 15,
        now: NOW,
      }).state,
    ).toBe("unknown");
    expect(quotaFloorDecision({ limit: limit(99), reservePercent: 0, now: NOW }).state).toBe("off");
  });

  it("reads the group of the requested model", () => {
    const grouped: AccountUsageLimit = {
      ...limit(10),
      groups: [
        {
          name: "Gemini 4 Neon",
          models: ["gemini 4 neon"],
          primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: IN_ONE_HOUR },
          secondary: null,
        },
        {
          name: "Gemini 4 Flash",
          models: ["gemini 4 flash"],
          primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: IN_ONE_HOUR },
          secondary: null,
        },
      ],
    };
    expect(quotaFloorDecision({ limit: grouped, reservePercent: 15, now: NOW, model: "gemini-4-neon" }).state).toBe(
      "paused",
    );
    expect(quotaFloorDecision({ limit: grouped, reservePercent: 15, now: NOW, model: "gemini-4-flash" }).state).toBe(
      "allowed",
    );
  });
});

describe("quotaFloorLimit", () => {
  it("picks the readable default Gemini limit only", () => {
    const usage: AccountUsage = {
      limits: [
        { id: "claude", primary: null, secondary: null },
        { ...limit(50), accountId: "second" },
        { ...limit(60), readFailed: true },
        limit(70),
      ],
    };
    expect(quotaFloorLimit(usage)?.primary?.usedPercent).toBe(70);
    expect(quotaFloorLimit({ limits: [{ ...limit(60), readFailed: true }] })).toBeNull();
  });
});

describe("quotaFloorFile", () => {
  it("writes ISO times for the scripts", () => {
    const decision = quotaFloorDecision({ limit: limit(90), reservePercent: 15, now: NOW });
    expect(quotaFloorFile(decision, NOW)).toEqual({
      version: 1,
      state: "paused",
      reservePercent: 15,
      remainingPercent: 10,
      resetsAt: new Date(IN_ONE_HOUR * 1_000).toISOString(),
      updatedAt: "2026-12-15T12:00:00.000Z",
    });
  });
});

describe("QuotaFloorGuard", () => {
  const group = (name: string, usedPercent: number, resetsAt: number) => ({
    name,
    models: [name.toLowerCase()],
    primary: { usedPercent, windowDurationMins: 300, resetsAt },
    secondary: null,
  });

  it("wakes the held work of one model group when that group resets", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const guard = new QuotaFloorGuard({ reservePercent: () => 15, stateFile: null });
      const woken = vi.fn();
      guard.subscribe(woken);
      guard.observe({
        limits: [
          {
            ...limit(10),
            groups: [group("Gemini 4 Neon", 97, IN_ONE_HOUR), group("Gemini 4 Flash", 10, IN_ONE_HOUR + 3_600)],
          },
        ],
      });
      expect(guard.holds("antigravity", "gemini-4-neon")).toBe(true);
      expect(guard.holds("antigravity", "gemini-4-flash")).toBe(false);
      expect(woken).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60 * 60_000 + 2_000);
      expect(woken).toHaveBeenCalledTimes(2);
      expect(guard.holds("antigravity", "gemini-4-neon")).toBe(false);
      guard.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the lowest Gemini group, not the lowest other group", () => {
    const groups = quotaFloorGroups({
      limit: {
        ...limit(10),
        groups: [
          group("Gemini 4 Neon", 80, IN_ONE_HOUR),
          group("Gemini 4 Flash", 10, IN_ONE_HOUR),
          group("Claude and GPT models", 99, IN_ONE_HOUR),
        ],
      },
      reservePercent: 15,
      now: NOW,
    });
    expect(lowestQuotaFloorGroup(groups)).toMatchObject({ state: "allowed", remainingPercent: 20 });
  });
});
