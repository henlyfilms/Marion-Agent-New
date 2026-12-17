import { DatabaseSync } from "node:sqlite";
import type { ConversationWorkRun, ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { estimateUsageCost } from "../agent/usage-pricing";
import { migrateMarionDatabase } from "../marion-database-schema";
import { readUsageReport } from "./usage-report";

const START = "2026-12-01T10:00:00.000Z";
const USAGE: ConversationWorkRunUsage = {
  tokens: { input: 100_000, cached: 2_000_000, cacheWrite: 50_000, output: 40_000, reasoning: 0 },
  costUsd: null,
  limit: null,
  taskPercent: 10,
  taskBasis: "tokens",
  sessions: 1,
  contextTokens: 120_000,
};

function workRun(id: string, overrides: Partial<ConversationWorkRun> = {}): ConversationWorkRun {
  return {
    id,
    kind: "coder",
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    title: "Fix the chart",
    folder: "/tmp/project",
    url: null,
    status: "completed",
    startedAt: START,
    endedAt: "2026-12-01T10:20:00.000Z",
    steps: [],
    error: null,
    usage: USAGE,
    ...overrides,
  };
}

function messageJson(id: string, run: { id: string; title?: string; startedAt?: string }): string {
  return JSON.stringify({
    id,
    turnId: "turn-1",
    author: "system",
    source: "system",
    status: "completed",
    createdAt: run.startedAt ?? START,
    itemType: "work_run",
    text: run.title ?? "",
    workRun: run,
  });
}

describe("usage report Builder runs", () => {
  let db: DatabaseSync;
  let ordinal = 0;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    migrateMarionDatabase(db);
    db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)").run(
      "thread-1",
      "agent-1",
      "Main",
      START,
      START,
    );
    db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)").run(
      "thread-2",
      "agent-2",
      "Other",
      START,
      START,
    );
  });

  afterEach(() => db.close());

  const putRun = (threadId: string, run: { id: string }, createdAt = START) => {
    ordinal += 1;
    db.prepare(
      "INSERT OR REPLACE INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence) VALUES (?, ?, NULL, 'assistant', 'completed', 'work_run', ?, ?, ?, 0)",
    ).run(threadId, `work-run:${run.id}`, createdAt, ordinal, messageJson(`work-run:${run.id}`, run));
  };

  const putChatRecord = () => {
    db.prepare(
      `INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(
      "agent-1",
      "chat-1",
      "session-1",
      "turn-1",
      "antigravity",
      "gemini-4-neon",
      START,
      JSON.stringify({ uncachedInput: 1000, cachedInput: 0, cacheCreation: 0, output: 500 }),
      0.01,
      START,
    );
  };

  const report = (agentId?: string) =>
    readUsageReport(db, {
      startDate: "2026-11-30",
      endDate: "2026-12-02",
      timeZone: "UTC",
      ...(agentId ? { agentId } : {}),
    });

  it("adds Claude Builder tokens and a priced estimate to totals, days, models and agents", () => {
    putChatRecord();
    putRun("thread-1", workRun("run-1"));
    const result = report();
    const expected = estimateUsageCost(
      "claude",
      "claude-opus-5-5",
      { uncachedInput: 100_000, cachedInput: 2_000_000, cacheCreation: 50_000, output: 40_000 },
      null,
    ).cost;
    expect(expected).toBeCloseTo(2, 6);
    expect(result.totals.processedTokens).toBe(1500 + 2_190_000);
    expect(result.totals.estimatedCostUsd).toBeCloseTo(0.01 + 2, 6);
    expect(result.totals.unpricedRecords).toBe(0);
    const claude = result.models.find((model) => model.provider === "claude");
    expect(claude).toMatchObject({ model: "claude-opus-5-5", processedTokens: 2_190_000, cachedInput: 2_000_000 });
    expect(claude?.estimatedCostUsd).toBeCloseTo(2, 6);
    expect(result.agents.find((agent) => agent.agentId === "agent-1")?.processedTokens).toBe(2_191_500);
    expect(result.daily.find((day) => day.date === "2026-12-01")?.estimatedCostUsd).toBeCloseTo(2.01, 6);
    expect(result.providerDaily.find((cell) => cell.provider === "claude")?.processedTokens).toBe(2_190_000);
  });

  it("prefers the reported Builder cost and counts an updated run once", () => {
    putRun("thread-1", workRun("run-1", { status: "running", endedAt: null }));
    putRun("thread-1", workRun("run-1", { usage: { ...USAGE, costUsd: 2.5 } }));
    const result = report();
    expect(result.models).toHaveLength(1);
    expect(result.totals.processedTokens).toBe(2_190_000);
    expect(result.totals.estimatedCostUsd).toBeCloseTo(2.5, 6);
    expect(readUsageReport(db, { startDate: "2026-11-30", endDate: "2026-12-02", timeZone: "UTC" })).toEqual(result);
  });

  it("counts a run copied into a second message once and keeps the agent filter", () => {
    putRun("thread-1", workRun("run-1"));
    db.prepare(
      "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence) VALUES ('thread-1', 'copy', NULL, 'assistant', 'completed', 'work_run', ?, 99, ?, 0)",
    ).run(START, messageJson("copy", workRun("run-1")));
    putRun("thread-2", workRun("run-2", { provider: "gemini", model: "gemini-4-neon" }));
    expect(report().totals.processedTokens).toBe(2 * 2_190_000);
    expect(report("agent-1").totals.processedTokens).toBe(2_190_000);
    expect(report("agent-2").models[0]).toMatchObject({ provider: "antigravity", model: "gemini-4-neon" });
  });

  it("skips runs without usage and runs outside the range", () => {
    const { usage: _usage, ...bare } = workRun("run-1");
    putRun("thread-1", bare);
    putRun(
      "thread-1",
      workRun("run-old", { startedAt: "2026-10-01T10:00:00.000Z", endedAt: "2026-10-01T11:00:00.000Z" }),
      "2026-10-01T10:00:00.000Z",
    );
    const result = report();
    expect(result.totals.processedTokens).toBe(0);
    expect(result.models).toEqual([]);
  });
});

describe("usage report rolling window", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    migrateMarionDatabase(db);
    const insert = db.prepare(
      `INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    );
    const put = (id: string, provider: string, model: string, at: string, cost: number) =>
      insert.run(
        "agent-1",
        id,
        `session-${id}`,
        `turn-${id}`,
        provider,
        model,
        at,
        JSON.stringify({ uncachedInput: 1000, cachedInput: 0, cacheCreation: 0, output: 500 }),
        cost,
        at,
      );
    put("early", "claude", "claude-opus-5-5", "2026-12-01T08:00:00.000Z", 1);
    put("late-claude", "claude", "claude-opus-5-5", "2026-12-01T20:10:00.000Z", 2);
    put("late-codex", "codex", "gpt-5.5", "2026-12-01T20:40:00.000Z", 3);
  });

  afterEach(() => db.close());

  const report = (since?: string) =>
    readUsageReport(db, {
      startDate: "2026-11-30",
      endDate: "2026-12-01",
      timeZone: "UTC",
      ...(since === undefined ? {} : { since }),
    });

  it("leaves out use before the start time in every total, table and session count", () => {
    const all = report();
    expect(all.totals.sessions).toBe(3);
    expect(all.spend?.totals.costUsd).toBeCloseTo(6, 6);
    const recent = report("2026-12-01T12:00:00.000Z");
    expect(recent.since).toBe("2026-12-01T12:00:00.000Z");
    expect(recent.totals.sessions).toBe(2);
    expect(recent.spend?.totals.costUsd).toBeCloseTo(5, 6);
    expect(recent.spend?.providers.find((row) => row.provider === "claude")?.costUsd).toBeCloseTo(2, 6);
    expect(recent.models.find((row) => row.provider === "claude")?.sessions).toBe(1);
  });

  it("splits hour rows by provider", () => {
    const hours = report("2026-12-01T12:00:00.000Z").spend?.hours ?? [];
    expect(hours.map((row) => [row.hour, row.provider, row.costUsd])).toEqual([
      ["2026-12-01T20", "claude", 2],
      ["2026-12-01T20", "codex", 3],
    ]);
  });

  it("refuses a start time far outside the chosen days", () => {
    expect(() => report("2026-10-01T00:00:00.000Z")).toThrow();
  });
});
