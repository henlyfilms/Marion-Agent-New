import type { AccountUsage, HostAnalytics, MarionStatsProvider, MarionStatsSummary } from "@marion/contracts/ipc";
import { accountUsageProviderRows } from "@marion/ui/features/account/account-usage-view";
import { statsProviderRows, statsShownSummary } from "@marion/ui/features/stats/stats-view";
import { usageShownResult } from "@marion/ui/features/usage/usage-visibility";
import { describe, expect, it } from "vitest";
import stages from "./provider-visibility-stages.json";

const fakeUsage: AccountUsage = {
  limits: (["claude", "opencode", "ollama"] as const).map((id) => ({
    id,
    primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null },
    secondary: null,
  })),
};

const statsProvider = (provider: string, total: number): MarionStatsProvider => ({
  provider,
  runs: 1,
  chatTurns: 1,
  builderRuns: 0,
  completed: 1,
  failed: 0,
  stopped: 0,
  completionRate: 1,
  tokens: { input: total, output: 0, total },
  durationMs: 0,
});

const statsSummaryFixture: MarionStatsSummary = {
  range: "7d",
  generatedAt: 0,
  from: "2026-12-01",
  to: "2026-12-01",
  since: null,
  streak: { current: 1, longest: 1, activeDays: 1, activeToday: false, lastActiveDate: "2026-12-01" },
  totals: {
    userMessages: 3,
    totalMessages: 3,
    chats: 3,
    runs: 3,
    completedRuns: 3,
    tokens: { input: 30, output: 0, total: 30 },
    agentTimeMs: 0,
    activeDays: 1,
    activeAgents: 1,
  },
  agents: [],
  providers: [statsProvider("claude", 10), statsProvider("opencode", 10), statsProvider("ollama", 10)],
  models: (["claude", "opencode", "ollama"] as const).map((provider) => ({
    provider,
    model: `${provider}-model`,
    label: provider,
    runs: 1,
    tokens: { input: 10, output: 0, total: 10 },
  })),
  days: [
    {
      date: "2026-12-01",
      messages: 3,
      runs: 3,
      tokens: 30,
      providers: (["claude", "opencode", "ollama"] as const).map((provider) => ({ provider, tokens: 10 })),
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

const fakeAnalytics: HostAnalytics = {
  startDate: "2026-12-01",
  endDate: "2026-12-07",
  timeZone: "UTC",
  collectionStartedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: null,
  totals: {
    processedTokens: 600,
    estimatedCostUsd: 6,
    uncachedInput: 600,
    cachedInput: 0,
    cacheCreation: 0,
    output: 0,
    sessions: 3,
    userMessages: 3,
    assistantMessages: 3,
    turns: 3,
    missingUsageTurns: 0,
    unpricedRecords: 0,
    incompleteRecords: 0,
  },
  daily: [],
  agents: [],
  models: (["claude", "opencode", "ollama"] as const).map((provider) => ({
    provider,
    model: `${provider}-model`,
    share: 1 / 3,
    processedTokens: 200,
    estimatedCostUsd: 2,
    uncachedInput: 200,
    cachedInput: 0,
    cacheCreation: 0,
    output: 0,
    sessions: 1,
    userMessages: 1,
    assistantMessages: 1,
    turns: 1,
    missingUsageTurns: 0,
    unpricedRecords: 0,
    incompleteRecords: 0,
  })),
  providerDaily: (["claude", "opencode", "ollama"] as const).map((provider) => ({
    date: "2026-12-01",
    provider,
    processedTokens: 200,
    estimatedCostUsd: 2,
  })),
};

function surfaces(stageRows: (typeof stages)[keyof typeof stages]) {
  const rows = stageRows.map((row) => ({ ...row, state: "not-started" }));
  const stats = statsShownSummary(statsSummaryFixture, rows);
  const usage = usageShownResult(fakeAnalytics, rows);
  return {
    planRows: accountUsageProviderRows(fakeUsage, rows).map((planRow) => planRow.provider),
    statsRows: statsProviderRows(stats.providers, rows).map((statsRow) => statsRow.provider),
    statsModels: stats.models.map((model) => model.provider),
    statsDays: stats.days.flatMap((day) => day.providers.map((provider) => provider.provider)),
    statsTotal: stats.totals.tokens.total,
    statsProviderTotal: stats.providers.reduce((sum, provider) => sum + provider.tokens.total, 0),
    usageModels: usage.models.map((model) => model.provider),
    usageDaily: usage.providerDaily.map((day) => day.provider),
    usageTotal: usage.totals.processedTokens,
    usageModelTokens: usage.models.reduce((sum, model) => sum + model.processedTokens, 0),
  };
}

const cases = [
  { stage: "start", shown: ["opencode", "ollama"], gone: ["claude"] },
  { stage: "opencodeOff", shown: ["ollama"], gone: ["claude", "opencode"] },
  { stage: "opencodeHidden", shown: ["ollama"], gone: ["claude", "opencode"] },
  { stage: "bothHidden", shown: [], gone: ["claude", "opencode", "ollama"] },
] as const;

describe("provider visibility on the usage surfaces", () => {
  it.each(cases)("the $stage stage shows only providers that are on and shown", ({ stage, shown, gone }) => {
    const seen = surfaces(stages[stage]);
    const named = [
      ...seen.planRows,
      ...seen.statsRows,
      ...seen.statsModels,
      ...seen.statsDays,
      ...seen.usageModels,
      ...seen.usageDaily,
    ];
    for (const provider of gone) expect(named).not.toContain(provider);
    expect(seen.planRows).toEqual(shown);
    expect(seen.statsRows).toEqual(["other", ...shown]);
    expect(seen.usageModels).toEqual(["other", ...shown]);
    expect(seen.statsProviderTotal).toBe(seen.statsTotal);
    expect(seen.statsTotal).toBe(statsSummaryFixture.totals.tokens.total);
    expect(seen.usageModelTokens).toBe(seen.usageTotal);
    expect(seen.usageTotal).toBe(fakeAnalytics.totals.processedTokens);
  });
});
