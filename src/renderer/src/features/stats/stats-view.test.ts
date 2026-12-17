import type { MarionStatsProvider, MarionStatsSummary } from "@marion/contracts/ipc";
import {
  statsBarIndex,
  statsBarLayout,
  statsProviderRows,
  statsShares,
  statsShownSummary,
} from "@marion/ui/features/stats/stats-view";
import { describe, expect, it } from "vitest";

describe("stats provider shares", () => {
  it("rounds every share and sums to 100", () => {
    expect(statsShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(statsShares([8000, 1000, 8000]).reduce((sum, value) => sum + value, 0)).toBe(100);
    expect(statsShares([0, 0])).toEqual([0, 0]);
  });
});

describe("stats bar layout", () => {
  it("uses whole pixels for every bar and gap", () => {
    for (const width of [301.6, 517, 733.4, 1023]) {
      const layout = statsBarLayout(width, 30);
      expect(layout).not.toBeNull();
      if (!layout) continue;
      expect(Number.isInteger(layout.bar) && Number.isInteger(layout.gap) && Number.isInteger(layout.offset)).toBe(
        true,
      );
      expect(layout.offset * 2 + layout.bar * 30 + layout.gap * 29).toBeLessThanOrEqual(Math.floor(width));
    }
  });

  it("maps pointer positions to the bar under them", () => {
    const layout = statsBarLayout(300, 30);
    expect(layout).toEqual({ bar: 7, gap: 3, offset: 1 });
    expect(statsBarIndex(1, 300, 30, layout)).toBe(0);
    expect(statsBarIndex(299, 300, 30, layout)).toBe(29);
    expect(statsBarIndex(-20, 300, 30, layout)).toBe(0);
    expect(statsBarIndex(150, 300, 30, null)).toBe(15);
  });
});

const provider = (id: string, total: number): MarionStatsProvider => ({
  provider: id,
  runs: total ? 1 : 0,
  chatTurns: total ? 1 : 0,
  builderRuns: 0,
  completed: 0,
  failed: 0,
  stopped: 0,
  completionRate: null,
  tokens: { input: total, output: 0, total },
  durationMs: 0,
});

describe("stats provider rows", () => {
  const providers = [
    provider("claude", 39),
    provider("codex", 27),
    provider("antigravity", 34),
    provider("opencode", 1),
  ];

  it("sorts by share of tokens and shows OpenCode when it has usage", () => {
    expect(statsProviderRows(providers).map((row) => row.provider)).toEqual([
      "claude",
      "antigravity",
      "codex",
      "opencode",
      "ollama",
    ]);
  });

  it("leaves out an empty Ollama row when Ollama is hidden or off", () => {
    expect(
      statsProviderRows([provider("claude", 1)], [{ id: "ollama", hidden: true }]).map((row) => row.provider),
    ).toEqual(["claude"]);
    expect(
      statsProviderRows([provider("claude", 1)], [{ id: "ollama", off: true }]).map((row) => row.provider),
    ).toEqual(["claude"]);
  });

  it("folds hidden and off providers into one unnamed row and keeps the totals", () => {
    const summary: MarionStatsSummary = {
      range: "7d",
      generatedAt: 0,
      from: "2026-12-01",
      to: "2026-12-01",
      since: null,
      streak: { current: 1, longest: 1, activeDays: 1, activeToday: false, lastActiveDate: "2026-12-01" },
      totals: {
        userMessages: 1,
        totalMessages: 1,
        chats: 1,
        runs: 1,
        completedRuns: 0,
        tokens: { input: 22, output: 0, total: 22 },
        agentTimeMs: 0,
        activeDays: 1,
        activeAgents: 1,
      },
      agents: [],
      providers: [provider("claude", 10), provider("opencode", 5), provider("ollama", 7)],
      models: [
        { provider: "claude", model: "opus", label: "Opus", runs: 1, tokens: { input: 10, output: 0, total: 10 } },
        { provider: "ollama", model: "qwen", label: "Qwen", runs: 1, tokens: { input: 7, output: 0, total: 7 } },
      ],
      days: [
        {
          date: "2026-12-01",
          messages: 1,
          runs: 1,
          tokens: 22,
          providers: [
            { provider: "claude", tokens: 10 },
            { provider: "opencode", tokens: 5 },
            { provider: "ollama", tokens: 7 },
          ],
        },
      ],
      insights: {
        busiestWeekday: null,
        peakHour: null,
        weekdayCounts: [],
        hourCounts: [],
        avgMessagesPerActiveDay: 0,
        agentSuccessRate: null,
        topFolders: [],
      },
      sources: { importedAt: null, importedMessages: 0, importedRuns: 0, localSince: null },
    };
    const shown = statsShownSummary(summary, [
      { id: "opencode", hidden: true },
      { id: "ollama", off: true },
    ]);
    expect(shown.providers.map((row) => [row.provider, row.tokens.total])).toEqual([
      ["claude", 10],
      ["other", 12],
    ]);
    expect(shown.models.map((model) => model.provider)).toEqual(["claude"]);
    expect(shown.days[0]?.providers).toEqual([
      { provider: "claude", tokens: 10 },
      { provider: "other", tokens: 12 },
    ]);
    expect(shown.days[0]?.tokens).toBe(22);
    expect(shown.totals.tokens.total).toBe(22);
  });
});
