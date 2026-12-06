import type { MarionStatsProvider } from "@marion/contracts/ipc";
import {
  statsBarIndex,
  statsBarLayout,
  statsProviderRows,
  statsProviderShown,
  statsShares,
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

  it("shows Ollama, not OpenCode, when OpenCode has no usage", () => {
    expect(statsProviderRows([provider("opencode", 0)]).map((row) => row.provider)).toEqual(["ollama"]);
    expect(statsProviderShown("opencode", 0, 0)).toBe(false);
    expect(statsProviderShown("opencode", 0, 1)).toBe(true);
    expect(statsProviderShown("claude", 0, 0)).toBe(true);
  });
});
