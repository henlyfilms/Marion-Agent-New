import { describe, expect, it } from "vitest";
import { computeMarionStats, type StatsRun, type StatsUsage } from "./marion-stats-summary";

const NOW = Date.parse("2026-12-03T18:00:00.000Z");
const AT = NOW - 3_600_000;

const chat = (provider: string, input: number, output: number): StatsUsage => ({
  agent: "agent-1",
  chat: "chat-1",
  at: AT,
  provider,
  model: `${provider}-model`,
  label: provider,
  input,
  output,
  run: true,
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
    expect(summary.providers.map((provider) => provider.tokens.total)).toEqual([8000, 1000, 8000]);
  });
});
