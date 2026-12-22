import type { AccountUsage, AccountUsageLimit, AccountUsageWindow, Mission } from "@marion/contracts/ipc";
import { expect, it } from "vitest";
import {
  missionFailureKind,
  missionStepAfterFailure,
  missionStepAfterTurn,
  missionTimeUsed,
  nextPlanSpent,
  type PlanBaseline,
  readPlanWindow,
} from "./mission-rules";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const MINUTE = 60_000;

function mission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    agentId: "agent-1",
    objective: "Ship the release.",
    criteria: [{ id: "criterion-1", text: "The tests pass.", evidence: null, closedAt: null }],
    deadline: new Date(NOW + 3_600_000).toISOString(),
    budget: { kind: "tokens", limit: 1000 },
    state: "running",
    proposedBy: "owner",
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
    startedAt: "2026-06-01T10:00:00.000Z",
    endedAt: null,
    spent: { tokens: 0, planPercent: 0 },
    turns: 0,
    turnsWithoutProgress: 0,
    nextTurnAt: null,
    ending: null,
    blockedReason: null,
    lastNote: null,
    ...overrides,
  };
}

function step(overrides: Partial<Mission>, turnKind: "continue" | "reason" | "report" | null, progressed: boolean) {
  return missionStepAfterTurn({ mission: mission(overrides), turnKind, progressed, now: NOW });
}

it("continues at once after a turn that made progress and resets the counter", () => {
  expect(step({ turnsWithoutProgress: 2 }, "continue", true)).toEqual({
    step: { kind: "turn", turn: "continue", delayMs: 0 },
    turnsWithoutProgress: 0,
  });
});

it("waits longer after each turn without progress", () => {
  expect(step({ turnsWithoutProgress: 0 }, "continue", false)).toEqual({
    step: { kind: "turn", turn: "continue", delayMs: 2 * MINUTE },
    turnsWithoutProgress: 1,
  });
  expect(step({ turnsWithoutProgress: 1 }, "continue", false)).toEqual({
    step: { kind: "turn", turn: "continue", delayMs: 10 * MINUTE },
    turnsWithoutProgress: 2,
  });
});

it("asks the agent to reason at the third turn without progress", () => {
  expect(step({ turnsWithoutProgress: 2 }, "continue", false)).toEqual({
    step: { kind: "turn", turn: "reason", delayMs: 0 },
    turnsWithoutProgress: 3,
  });
  expect(step({ turnsWithoutProgress: 7 }, "continue", false).step).toEqual({
    kind: "turn",
    turn: "reason",
    delayMs: 0,
  });
});

it("blocks the mission after a reason turn that ended the criteria loop", () => {
  expect(step({ turnsWithoutProgress: 3 }, "reason", false)).toEqual({
    step: { kind: "block" },
    turnsWithoutProgress: 4,
  });
  expect(step({}, "reason", true)).toEqual({ step: { kind: "block" }, turnsWithoutProgress: 0 });
});

it("does nothing when the mission is not running", () => {
  for (const state of ["paused", "blocked", "done", "stopped", "out-of-time", "out-of-budget"] as const)
    expect(step({ state }, "continue", true).step).toEqual({ kind: "none" });
  expect(step({ state: "paused", turnsWithoutProgress: 1 }, "continue", false)).toEqual({
    step: { kind: "none" },
    turnsWithoutProgress: 2,
  });
});

it("ends with the stored ending after a report turn", () => {
  expect(step({ ending: "out-of-time" }, "report", false).step).toEqual({ kind: "end", state: "out-of-time" });
  expect(step({ ending: "out-of-budget" }, "report", true).step).toEqual({ kind: "end", state: "out-of-budget" });
  expect(step({ ending: null }, "report", true).step).toEqual({ kind: "end", state: "done" });
});

it("ends as done when no criterion is open", () => {
  const closed = [{ id: "c1", text: "Done.", evidence: "Seen.", closedAt: "2026-06-01T11:00:00.000Z" }];
  expect(step({ criteria: closed }, "continue", true).step).toEqual({ kind: "end", state: "done" });
  expect(step({ criteria: [] }, "continue", false).step).toEqual({ kind: "end", state: "done" });
  expect(step({ criteria: closed, deadline: new Date(NOW - 1).toISOString() }, null, false).step).toEqual({
    kind: "end",
    state: "done",
  });
});

it("asks for a report when the deadline is reached, at the exact millisecond", () => {
  const report = { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-time" };
  expect(step({ deadline: new Date(NOW + 1).toISOString() }, "continue", true).step).toEqual({
    kind: "turn",
    turn: "continue",
    delayMs: 0,
  });
  expect(step({ deadline: new Date(NOW).toISOString() }, "continue", true).step).toEqual(report);
  expect(step({ deadline: new Date(NOW - 1).toISOString() }, "continue", true).step).toEqual(report);
});

it("asks for a report when the token budget is used, at the exact limit", () => {
  const report = { kind: "turn", turn: "report", delayMs: 0, ending: "out-of-budget" };
  expect(step({ spent: { tokens: 999, planPercent: 0 } }, "continue", true).step).toMatchObject({ turn: "continue" });
  expect(step({ spent: { tokens: 1000, planPercent: 0 } }, "continue", true).step).toEqual(report);
  expect(step({ spent: { tokens: 1001, planPercent: 0 } }, "continue", true).step).toEqual(report);
});

it("uses the plan percent for a plan budget and ignores the tokens", () => {
  const budget: Mission["budget"] = { kind: "plan-percent", limit: 20 };
  expect(step({ budget, spent: { tokens: 99_999, planPercent: 19.9 } }, "continue", true).step).toMatchObject({
    turn: "continue",
  });
  expect(step({ budget, spent: { tokens: 0, planPercent: 20 } }, "continue", true).step).toMatchObject({
    turn: "report",
    ending: "out-of-budget",
  });
});

it("prefers the time ending over the budget ending and both over a reason turn", () => {
  const both = { deadline: new Date(NOW - 1).toISOString(), spent: { tokens: 5000, planPercent: 0 } };
  expect(step(both, "continue", true).step).toMatchObject({ ending: "out-of-time" });
  expect(step(both, "reason", false).step).toMatchObject({ turn: "report", ending: "out-of-time" });
  expect(step({ spent: { tokens: 5000, planPercent: 0 } }, "reason", false).step).toMatchObject({
    ending: "out-of-budget",
  });
});

it("treats a report turn as the end even when the budget is used up", () => {
  expect(step({ spent: { tokens: 5000, planPercent: 0 }, ending: "out-of-budget" }, "report", true).step).toEqual({
    kind: "end",
    state: "out-of-budget",
  });
});

it("handles a turn without a kind like a normal turn", () => {
  expect(step({}, null, true).step).toEqual({ kind: "turn", turn: "continue", delayMs: 0 });
});

it("reports the time as used from the deadline on", () => {
  const deadline = new Date(NOW).toISOString();
  expect(missionTimeUsed({ deadline }, NOW - 1)).toBe(false);
  expect(missionTimeUsed({ deadline }, NOW)).toBe(true);
  expect(missionTimeUsed({ deadline }, NOW + 1)).toBe(true);
});

it("adds the plan use of a new turn to the spent value", () => {
  const spent = { tokens: 50, planPercent: 10 };
  expect(nextPlanSpent(spent, reading(30), reading(34))).toEqual({
    spent: { tokens: 50, planPercent: 14 },
    baseline: reading(34),
  });
  expect(nextPlanSpent(spent, reading(30), reading(30))).toEqual({ spent, baseline: reading(30) });
});

it("takes the first reading as the baseline and adds nothing", () => {
  const spent = { tokens: 0, planPercent: 0 };
  expect(nextPlanSpent(spent, null, reading(12))).toEqual({ spent, baseline: reading(12) });
});

it("keeps the old baseline when the plan cannot be read", () => {
  const spent = { tokens: 1, planPercent: 2 };
  expect(nextPlanSpent(spent, reading(40), null)).toEqual({ spent, baseline: reading(40) });
  expect(nextPlanSpent(spent, null, null)).toEqual({ spent, baseline: null });
});

it("counts the new reading as use when the plan window was reset", () => {
  expect(nextPlanSpent({ tokens: 0, planPercent: 5 }, reading(90), reading(3))).toEqual({
    spent: { tokens: 0, planPercent: 8 },
    baseline: reading(3),
  });
  expect(nextPlanSpent({ tokens: 0, planPercent: 5 }, reading(90), reading(0))).toEqual({
    spent: { tokens: 0, planPercent: 5 },
    baseline: reading(0),
  });
});

it("does not charge the plan again when two readings of the same use differ by a rounding", () => {
  const spent = { tokens: 0, planPercent: 5 };
  const pushed = reading(0.57 * 100);
  expect(pushed.percent).toBeLessThan(57);
  expect(nextPlanSpent(spent, reading(57), pushed)).toEqual({ spent, baseline: reading(57) });
  expect(nextPlanSpent(spent, reading(57), reading(56.4))).toEqual({ spent, baseline: reading(57) });
  expect(nextPlanSpent(spent, reading(57), reading(58)).spent.planPercent).toBe(6);
  expect(nextPlanSpent(spent, { percent: 57, source: null }, pushed)).toEqual({ spent, baseline: reading(57) });
});

it("starts from the new reading, without a charge, when only another window can be read", () => {
  const spent = { tokens: 0, planPercent: 5 };
  const five = readPlanWindow(usage(limit({ primary: window(80, 300) })), "claude", undefined);
  const week = readPlanWindow(
    usage(limit({ primary: window(81, 300), secondary: window(20, 10_080) })),
    "claude",
    undefined,
  );
  expect(nextPlanSpent(spent, five, week)).toEqual({ spent, baseline: week });
  expect(nextPlanSpent(spent, week, five)).toEqual({ spent, baseline: five });
});

it("starts from the new reading, without a charge, when the provider or the account changes", () => {
  const spent = { tokens: 0, planPercent: 5 };
  const gemini = { percent: 80, source: "gemini" };
  expect(nextPlanSpent(spent, reading(95), gemini)).toEqual({ spent, baseline: gemini });
  expect(nextPlanSpent(spent, gemini, { ...gemini, percent: 83 }).spent.planPercent).toBe(8);
});

it("goes on from the baseline of a mission that has no saved account", () => {
  const spent = { tokens: 0, planPercent: 5 };
  expect(nextPlanSpent(spent, { percent: 30, source: null }, reading(34))).toEqual({
    spent: { tokens: 0, planPercent: 9 },
    baseline: reading(34),
  });
});

function reading(percent: number) {
  return { percent, source: "codex" } satisfies PlanBaseline;
}

function planPercent(...input: Parameters<typeof readPlanWindow>): number | null {
  return readPlanWindow(...input)?.percent ?? null;
}

it("names the provider and the account of the limit it read", () => {
  const read = usage(
    limit({ accountId: "work", primary: window(70, 300) }),
    limit({ accountId: "home", primary: window(20, 300) }),
    limit({ id: "codex", accountId: "work", primary: window(20, 300) }),
  );
  const sources = [
    readPlanWindow(read, "claude", "work")?.source,
    readPlanWindow(read, "claude", "home")?.source,
    readPlanWindow(read, "codex", "work")?.source,
  ];
  expect(new Set(sources).size).toBe(3);
  expect(sources).not.toContain(undefined);
});

function window(usedPercent: number, windowDurationMins: number | null): AccountUsageWindow {
  return { usedPercent, windowDurationMins, resetsAt: null };
}

function limit(overrides: Partial<AccountUsageLimit>): AccountUsageLimit {
  return { id: "claude", primary: null, secondary: null, ...overrides };
}

function usage(...limits: AccountUsageLimit[]): AccountUsage {
  return { limits };
}

it("returns null without usage data or a matching provider", () => {
  expect(planPercent(null, "claude", undefined)).toBeNull();
  expect(planPercent(usage(), "claude", undefined)).toBeNull();
  expect(planPercent(usage(limit({ id: "codex", primary: window(5, 300) })), "claude", undefined)).toBeNull();
  expect(planPercent(usage(limit({})), "claude", undefined)).toBeNull();
});

it("reads the window with the longest duration", () => {
  const read = usage(limit({ primary: window(80, 300), secondary: window(30, 10_080) }));
  expect(planPercent(read, "claude", undefined)).toBe(30);
  const third = usage(limit({ primary: window(80, 300), secondary: window(30, 10_080), tertiary: window(55, 20_000) }));
  expect(planPercent(third, "claude", undefined)).toBe(55);
});

it("keeps the first window when two windows have the same duration and treats no duration as zero", () => {
  expect(planPercent(usage(limit({ primary: window(10, 60), secondary: window(90, 60) })), "claude", undefined)).toBe(
    10,
  );
  expect(planPercent(usage(limit({ primary: window(10, null), secondary: window(90, 1) })), "claude", undefined)).toBe(
    90,
  );
  expect(
    planPercent(usage(limit({ primary: window(10, null), secondary: window(90, null) })), "claude", undefined),
  ).toBe(10);
});

it("skips a window with a percent that is not a number", () => {
  const read = usage(limit({ primary: window(Number.NaN, 10_000), secondary: window(40, 300) }));
  expect(planPercent(read, "claude", undefined)).toBe(40);
  expect(planPercent(usage(limit({ primary: window(Number.POSITIVE_INFINITY, 300) })), "claude", undefined)).toBeNull();
});

it("ignores a limit that could not be read", () => {
  const read = usage(limit({ readFailed: true, primary: window(99, 300) }), limit({ primary: window(12, 300) }));
  expect(planPercent(read, "claude", undefined)).toBe(12);
  expect(planPercent(usage(limit({ readFailed: true, primary: window(99, 300) })), "claude", undefined)).toBeNull();
});

it("picks the limit of the named account and falls back to the limit without an account", () => {
  const read = usage(
    limit({ accountId: "work", primary: window(70, 300) }),
    limit({ accountId: "home", primary: window(20, 300) }),
    limit({ primary: window(5, 300) }),
  );
  expect(planPercent(read, "claude", "home")).toBe(20);
  expect(planPercent(read, "claude", "work")).toBe(70);
  expect(planPercent(read, "claude", "unknown")).toBe(5);
  expect(planPercent(read, "claude", undefined)).toBe(5);
});

it("returns null when only other accounts have a limit", () => {
  const read = usage(limit({ accountId: "work", primary: window(70, 300) }));
  expect(planPercent(read, "claude", undefined)).toBeNull();
  expect(planPercent(read, "claude", "home")).toBeNull();
});

it("returns a used percent of zero as a value, not as missing", () => {
  expect(planPercent(usage(limit({ primary: window(0, 300) })), "claude", undefined)).toBe(0);
});

it("sorts a failed turn into temporary, lasting and quota", () => {
  expect(missionFailureKind(null)).toBe("temporary");
  expect(missionFailureKind("fetch failed")).toBe("temporary");
  expect(missionFailureKind("503 Service Unavailable")).toBe("temporary");
  expect(missionFailureKind("401 Unauthorized")).toBe("lasting");
  expect(missionFailureKind("You've hit your usage limit. Try again later.")).toBe("quota");
});

it("doubles the wait after each failure up to 15 minutes, and blocks at the cap", () => {
  const failed = (failedTurns: number, failure: "temporary" | "lasting" | "quota" = "temporary") =>
    missionStepAfterFailure({
      mission: mission(),
      turnKind: "continue",
      failure,
      ran: true,
      progressed: false,
      failedTurns,
      failedReports: 0,
      now: NOW,
    });
  const waits = [0, 1, 2, 3, 4, 5, 15].map((count) => {
    const { step: next } = failed(count);
    return next.kind === "turn" ? next.delayMs : next.kind;
  });
  expect(waits).toEqual([30_000, 60_000, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE, 15 * MINUTE]);
  expect(failed(16).step).toEqual({ kind: "block" });
  expect(failed(2, "lasting").step).toEqual({ kind: "block" });
  expect(failed(16, "quota")).toEqual({
    step: { kind: "turn", turn: "continue", delayMs: 15 * MINUTE },
    failedTurns: 16,
    failedReports: 0,
  });
});
