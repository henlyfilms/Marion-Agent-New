import { MARION_STATS_WRAPPED_LIMITS } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { computeMarionAgentDetail, computeMarionWrapped } from "./marion-stats-detail";
import { computeMarionStats, type StatsRecords, type StatsRun, type StatsUsage } from "./marion-stats-summary";

const NOW = Date.parse("2026-12-03T18:00:00.000Z");
const AT = NOW - 3_600_000;

const chat = (provider: string, input: number, output: number, role: StatsUsage["role"] = "chat"): StatsUsage => ({
  agent: "agent-1",
  chat: "chat-1",
  at: AT,
  provider,
  model: `${provider}-model`,
  label: provider,
  input,
  output,
  run: true,
  role,
  status: "completed",
  durationMs: 30_000,
});

const builder = (status: string): StatsRun => ({
  agent: "agent-1",
  at: AT,
  provider: "claude",
  kind: "coder",
  status,
  folderPath: "/tmp/project",
  folderLabel: null,
  model: "claude-opus-5-5",
  modelLabel: "Claude Opus 5.5",
  input: 3000,
  output: 1000,
  durationMs: 60_000,
  endedAt: AT + 60_000,
  countTokens: true,
});

describe("stats providers", () => {
  it("splits chat turns from Builder runs and keeps the completion rate Builder-only", () => {
    const summary = computeMarionStats(
      {
        identities: [{ key: "agent-1", agentId: "agent-1", name: "Kanye", label: "", avatar: null, imported: false }],
        messages: [],
        usage: [chat("antigravity", 4000, 2000), chat("antigravity", 1000, 1000), chat("codex", 500, 500)],
        runs: [builder("completed"), builder("failed")],
        skillLoads: [],
        sources: { importedAt: null, importedMessages: 0, importedRuns: 0, localSince: null },
      },
      { range: "7d", timeZone: "UTC", now: NOW },
    );
    const gemini = summary.providers.find((provider) => provider.provider === "antigravity");
    const claude = summary.providers.find((provider) => provider.provider === "claude");
    expect(gemini).toMatchObject({ chatTurns: 2, builderRuns: 0, runs: 2, completionRate: null });
    expect(claude).toMatchObject({ chatTurns: 0, builderRuns: 2, runs: 2, completed: 1, failed: 1 });
    expect(claude?.completionRate).toBe(0.5);
    expect(summary.insights.agentSuccessRate).toBe(0.5);
    expect(summary.providers.map((provider) => provider.provider)).toEqual(["claude", "antigravity", "codex"]);
    const today = summary.days.at(-1);
    expect(today?.providers).toEqual([
      { provider: "antigravity", tokens: 8000 },
      { provider: "codex", tokens: 1000 },
      { provider: "claude", tokens: 8000 },
    ]);
    expect(summary.days.slice(0, -1).every((day) => day.providers.length === 0)).toBe(true);
  });
});

const records = (): StatsRecords => ({
  identities: [
    { key: "agent-1", agentId: "agent-1", name: "Kanye", label: "", avatar: null, imported: false },
    { key: "agent-2", agentId: "agent-2", name: "Ye", label: "", avatar: null, imported: false },
  ],
  messages: [
    { agent: "agent-1", chat: null, at: AT, kind: "sent", provider: "codex", model: "codex-model", role: "chat" },
    { agent: "agent-1", chat: null, at: AT, kind: "reply", provider: "codex", model: "codex-model", role: "chat" },
  ],
  usage: [
    chat("codex", 1000, 1000),
    chat("antigravity", 3000, 1000, "reporter"),
    { ...chat("codex", 50, 50), agent: "agent-2" },
  ],
  runs: [builder("completed"), builder("failed")],
  skillLoads: [{ agent: "agent-1", at: AT, provider: "codex", model: "codex-model", role: "chat" }],
  sources: { importedAt: null, importedMessages: 0, importedRuns: 0, localSince: null },
});

describe("stats agent detail", () => {
  it("splits one agent's work by role, provider and model", () => {
    const detail = computeMarionAgentDetail(records(), "agent-1", { range: "7d", timeZone: "UTC", now: NOW });
    expect(detail.roles.map((role) => [role.role, role.turns, role.tokens.total])).toEqual([
      ["chat", 1, 2000],
      ["reporter", 1, 4000],
      ["builder", 2, 8000],
    ]);
    expect(detail.providers.map((provider) => [provider.provider, provider.turns])).toEqual([
      ["claude", 2],
      ["antigravity", 1],
      ["codex", 1],
    ]);
    expect(detail).toMatchObject({
      turns: 4,
      userMessages: 1,
      totalMessages: 2,
      completed: 3,
      finished: 4,
      completionRate: 0.75,
      skillLoads: 1,
      activeDays: 1,
    });
    expect(detail.peakHour?.hour).toBe(17);
    expect(detail.days.at(-1)?.providers).toEqual([
      { provider: "codex", tokens: 2000 },
      { provider: "antigravity", tokens: 4000 },
      { provider: "claude", tokens: 8000 },
    ]);
  });
});

describe("stats wrapped", () => {
  it("groups each day by agent, provider, model and role", () => {
    const wrapped = computeMarionWrapped(records(), {
      from: "2026-12-01",
      to: "2026-12-03",
      timeZone: "UTC",
      now: NOW,
    });
    const builders = wrapped.rows.filter((row) => row.role === "builder");
    expect(builders).toEqual([
      expect.objectContaining({ date: "2026-12-03", agentKey: "agent-1", turns: 2, completed: 1, failed: 1 }),
    ]);
    const codex = wrapped.rows.find((row) => row.agentKey === "agent-1" && row.provider === "codex");
    expect(codex).toMatchObject({ turns: 1, messagesSent: 1, skillLoads: 1 });
    expect(wrapped.agents.map((agent) => agent.key)).toEqual(["agent-1", "agent-2"]);
    expect(wrapped.streak).toEqual({ current: 1, longest: 1, activeDays: 1 });
  });
});

const DAY = 86_400_000;

describe("stats agent detail activity", () => {
  it("counts active days and peaks only from sent messages and Builder runs, as the summary does", () => {
    const base = records();
    const detail = computeMarionAgentDetail(
      {
        ...base,
        usage: [...base.usage, { ...chat("codex", 10, 10), at: AT - 2 * DAY }],
        runs: [],
      },
      "agent-1",
      { range: "7d", timeZone: "UTC", now: NOW },
    );
    const summary = computeMarionStats({ ...base, runs: [] }, { range: "7d", timeZone: "UTC", now: NOW });
    expect(detail.activeDays).toBe(1);
    expect(detail.hourCounts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(detail.activeDays).toBe(summary.totals.activeDays);
  });
});

describe("stats wrapped limits", () => {
  it("drops the oldest rows when it truncates", () => {
    const base = records();
    const oldModels = Array.from({ length: MARION_STATS_WRAPPED_LIMITS.rows }, (_, index) => ({
      ...chat("codex", 1, 1),
      at: AT - DAY,
      model: `old-${index}`,
    }));
    const wrapped = computeMarionWrapped(
      { ...base, messages: [], runs: [], skillLoads: [], usage: [...oldModels, chat("claude", 5, 5)] },
      { from: "2026-12-01", to: "2026-12-03", timeZone: "UTC", now: NOW },
    );
    expect(wrapped.truncated).toBe(true);
    expect(wrapped.rows).toHaveLength(MARION_STATS_WRAPPED_LIMITS.rows);
    expect(wrapped.rows.at(-1)).toMatchObject({ date: "2026-12-03", provider: "claude" });
    expect(wrapped.rows[0]?.date).toBe("2026-12-02");
  });

  it("counts the current streak up to today when the range ends later", () => {
    const base = records();
    const wrapped = computeMarionWrapped(
      { ...base, runs: [{ ...builder("completed"), at: AT - DAY }] },
      { from: "2026-12-01", to: "2026-12-10", timeZone: "UTC", now: NOW },
    );
    expect(wrapped.streak).toEqual({ current: 2, longest: 2, activeDays: 2 });
  });

  it("keeps every row's agent in the capped agent list", () => {
    const count = MARION_STATS_WRAPPED_LIMITS.agents + 3;
    const identities = Array.from({ length: count }, (_, index) => ({
      key: `agent-${index}`,
      agentId: `agent-${index}`,
      name: `Agent ${String(index).padStart(4, "0")}`,
      label: "",
      avatar: null,
      imported: false,
    }));
    const wrapped = computeMarionWrapped(
      {
        ...records(),
        identities,
        messages: [],
        runs: [],
        skillLoads: [],
        usage: identities.map((identity) => ({ ...chat("codex", 1, 1), agent: identity.key })),
      },
      { from: "2026-12-01", to: "2026-12-03", timeZone: "UTC", now: NOW },
    );
    const kept = new Set(wrapped.agents.map((agent) => agent.key));
    expect(wrapped.agents).toHaveLength(MARION_STATS_WRAPPED_LIMITS.agents);
    expect(wrapped.rows.every((row) => kept.has(row.agentKey))).toBe(true);
  });
});
