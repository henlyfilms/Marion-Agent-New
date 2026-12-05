import {
  DEFAULT_WORKLOAD_SETTINGS,
  type LocalMemorySnapshot,
  type MarionDesktopApi,
  type MarionStatsAgent,
  type MarionStatsDay,
  type MarionStatsInput,
  type MarionStatsProvider,
  type MarionStatsSummary,
  parseWorkloadSettings,
  ramCeilingPaused,
  type WorkloadSettings,
} from "@marion/contracts/ipc";

interface MockStatsAgent {
  id: string;
  name: string;
  title: string;
}

const DAY_MS = 86_400_000;
const GIB = 1024 ** 3;
const MOCK_TOTAL_BYTES = 32 * GIB;
const MOCK_MEMORY_TICK_MS = 5000;
const HISTORY_DAYS = 420;
const IMPORTED_UNTIL_DAY = 12;

interface MockDay {
  offset: number;
  messages: number;
  runs: number;
  tokens: number;
  weekday: number;
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function dateKey(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function history(today: number): MockDay[] {
  const next = random(17);
  const days: MockDay[] = [];
  for (let offset = HISTORY_DAYS - 1; offset >= 0; offset--) {
    const day = today - offset;
    const weekday = new Date(day * DAY_MS).getUTCDay();
    const quiet = offset > 6 && (weekday === 0 || next() < 0.14);
    const messages = quiet ? 0 : Math.round(next() * (weekday === 2 ? 34 : 22) + (offset < 30 ? 6 : 2));
    const runs = quiet || offset < IMPORTED_UNTIL_DAY ? 0 : Math.round(next() * 6);
    days.push({ offset, messages, runs, tokens: messages * 14_200 + runs * 61_000, weekday });
  }
  return days;
}

function streak(days: readonly MockDay[]) {
  let current = 0;
  for (const day of [...days].reverse()) {
    if (day.messages + day.runs === 0) break;
    current++;
  }
  let longest = 0;
  let run = 0;
  for (const day of days) {
    run = day.messages + day.runs > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return { current, longest, activeDays: days.filter((day) => day.messages + day.runs > 0).length };
}

const IMPORTED_AGENTS = [
  { key: "imported:bot_quinn", name: "Quinn", label: "Old helper", color: "#f05b93", share: 0.08 },
  { key: "imported:bot_otto", name: "Otto", label: "Research", color: "#0eafa2", share: 0.05 },
] as const;

const PROVIDER_SHARES = [
  { provider: "claude", share: 0.48, rate: 0.93 },
  { provider: "codex", share: 0.34, rate: 0.88 },
  { provider: "antigravity", share: 0.12, rate: 0.81 },
  { provider: "local", share: 0.06, rate: null },
] as const;

export function mockStatsSummary(input: MarionStatsInput, agents: readonly MockStatsAgent[]): MarionStatsSummary {
  const now = Date.now();
  const today = Math.floor(now / DAY_MS);
  const all = history(today);
  const length = input.range === "7d" ? 7 : input.range === "30d" ? 30 : HISTORY_DAYS;
  const window = all.slice(-length);
  const sum = (pick: (day: MockDay) => number) => window.reduce((total, day) => total + pick(day), 0);
  const messages = sum((day) => day.messages);
  const runs = sum((day) => day.runs);
  const tokens = sum((day) => day.tokens);
  const completedRuns = Math.round(runs * 0.9);
  const active = window.filter((day) => day.messages + day.runs > 0).length;
  const days: MarionStatsDay[] = window.map((day) => ({
    date: dateKey(today - day.offset),
    messages: day.messages,
    runs: day.runs,
    tokens: day.tokens,
  }));
  const local = agents.slice(0, 5);
  const localShare = 1 - IMPORTED_AGENTS.reduce((total, agent) => total + agent.share, 0);
  const weights = local.map((_, index) => 1 / (index + 1.4));
  const weightTotal = weights.reduce((total, weight) => total + weight, 0) || 1;
  const rows: MarionStatsAgent[] = [
    ...local.map((agent, index) => {
      const share = ((weights[index] ?? 0) / weightTotal) * localShare;
      return {
        key: agent.id,
        agentId: agent.id,
        name: agent.name,
        label: agent.title,
        avatar: null,
        imported: false,
        chats: Math.max(1, Math.round(share * active * 0.7)),
        messages: Math.round(messages * share),
        totalMessages: Math.round(messages * share * 2.1),
        runs: Math.round(runs * share),
        tokens: {
          input: Math.round(tokens * share * 0.78),
          output: Math.round(tokens * share * 0.22),
          total: Math.round(tokens * share),
        },
        lastActiveAt: now - index * 3_600_000 * 7,
      };
    }),
    ...(input.range === "all"
      ? IMPORTED_AGENTS.map((agent, index) => ({
          key: agent.key,
          agentId: null,
          name: agent.name,
          label: agent.label,
          avatar: { shape: null, color: agent.color, stemColor: null, glow: true },
          imported: true,
          chats: 9 + index * 4,
          messages: Math.round(messages * agent.share),
          totalMessages: Math.round(messages * agent.share * 2),
          runs: Math.round(runs * agent.share),
          tokens: {
            input: Math.round(tokens * agent.share * 0.8),
            output: Math.round(tokens * agent.share * 0.2),
            total: Math.round(tokens * agent.share),
          },
          lastActiveAt: (today - IMPORTED_UNTIL_DAY - index * 9) * DAY_MS,
        }))
      : []),
  ].sort((a, b) => b.totalMessages + b.runs - (a.totalMessages + a.runs));
  const providers: MarionStatsProvider[] = PROVIDER_SHARES.map((entry) => {
    const builderRuns = entry.rate === null ? 0 : Math.round(runs * entry.share);
    const chatTurns = Math.round(messages * entry.share * 0.9);
    const finished = builderRuns;
    const completed = entry.rate === null ? 0 : Math.round(finished * entry.rate);
    return {
      provider: entry.provider,
      runs: chatTurns + builderRuns,
      chatTurns,
      builderRuns,
      completed,
      failed: entry.rate === null ? 0 : Math.max(0, finished - completed - 1),
      stopped: entry.rate === null ? 0 : Math.min(1, finished - completed),
      completionRate: entry.rate === null || finished === 0 ? null : entry.rate,
      tokens: {
        input: Math.round(tokens * entry.share * 0.78),
        output: Math.round(tokens * entry.share * 0.22),
        total: Math.round(tokens * entry.share),
      },
      durationMs: Math.round(runs * entry.share * 420_000),
    };
  });
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  for (const day of window) weekdayCounts[day.weekday] = (weekdayCounts[day.weekday] ?? 0) + day.messages + day.runs;
  const hourCounts = Array.from({ length: 24 }, (_, hour) =>
    hour < 7 ? 0 : Math.round(((messages + runs) / 14) * Math.exp(-((hour - 14) ** 2) / 18)),
  );
  const busiest = weekdayCounts.indexOf(Math.max(...weekdayCounts));
  const peak = hourCounts.indexOf(Math.max(...hourCounts));
  const allStreak = streak(all);
  const firstActive = all.find((day) => day.messages + day.runs > 0);
  return {
    range: input.range,
    generatedAt: now,
    from: dateKey(today - length + 1),
    to: dateKey(today),
    since: firstActive ? dateKey(today - firstActive.offset) : null,
    streak: {
      current: allStreak.current,
      longest: allStreak.longest,
      activeDays: allStreak.activeDays,
      activeToday: true,
      lastActiveDate: dateKey(today),
    },
    totals: {
      userMessages: messages,
      totalMessages: Math.round(messages * 2.1),
      chats: rows.reduce((total, row) => total + row.chats, 0),
      runs,
      completedRuns,
      tokens: { input: Math.round(tokens * 0.78), output: Math.round(tokens * 0.22), total: tokens },
      agentTimeMs: runs * 420_000,
      activeDays: active,
      activeAgents: rows.length,
    },
    days,
    agents: rows,
    providers: providers.filter((provider) => provider.runs > 0),
    models: [
      {
        provider: "claude",
        model: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        runs: Math.round(runs * 0.4) + 12,
        tokens: { input: 0, output: 0, total: Math.round(tokens * 0.41) },
      },
      {
        provider: "codex",
        model: "gpt-6.2-sol",
        label: "GPT-6.2 Sol",
        runs: Math.round(runs * 0.3) + 9,
        tokens: { input: 0, output: 0, total: Math.round(tokens * 0.32) },
      },
    ],
    insights: {
      busiestWeekday: busiest >= 0 ? { day: busiest, count: weekdayCounts[busiest] ?? 0 } : null,
      peakHour: peak >= 0 ? { hour: peak, count: hourCounts[peak] ?? 0 } : null,
      weekdayCounts,
      hourCounts,
      avgMessagesPerActiveDay: active ? Math.round((messages / active) * 10) / 10 : 0,
      agentSuccessRate: runs ? completedRuns / runs : null,
      topFolders:
        runs > 0
          ? [
              {
                path: "/Users/henly/Code/marion-agent",
                name: "marion-agent",
                runs: Math.ceil(runs * 0.46),
                tokens: Math.round(tokens * 0.2),
              },
              {
                path: "/Users/henly/Code/marion-life",
                name: "marion-life",
                runs: Math.ceil(runs * 0.31),
                tokens: Math.round(tokens * 0.12),
              },
              {
                path: "/Users/henly/Notes",
                name: "Notes",
                runs: Math.ceil(runs * 0.12),
                tokens: Math.round(tokens * 0.04),
              },
            ]
          : [],
    },
    sources: {
      importedAt: new Date(now - 2 * DAY_MS).toISOString(),
      importedMessages: 18_342,
      importedRuns: 1_206,
      localSince: dateKey(today - IMPORTED_UNTIL_DAY),
    },
  };
}

export function mockLocalMemory(
  usedPercent: number,
  settings: WorkloadSettings = DEFAULT_WORKLOAD_SETTINGS,
  options: { paused?: boolean; pressure?: LocalMemorySnapshot["pressure"]; models?: boolean } = {},
): LocalMemorySnapshot {
  const usedBytes = Math.round((MOCK_TOTAL_BYTES * usedPercent) / 100);
  const pressure = options.pressure ?? (usedPercent >= 90 ? "critical" : usedPercent >= 80 ? "warning" : "normal");
  const paused = options.paused ?? ramCeilingPaused(false, { usedPercent, pressure }, settings);
  const models = options.models ?? true;
  return {
    totalBytes: MOCK_TOTAL_BYTES,
    availableBytes: MOCK_TOTAL_BYTES - usedBytes,
    usedBytes,
    usedPercent,
    pressure,
    modelServer: "running",
    models: models
      ? [
          { name: "qwen3:8b", sizeBytes: Math.round(6.2 * GIB), gpuBytes: Math.round(5.8 * GIB), expiresAt: null },
          { name: "nomic-embed-text", sizeBytes: Math.round(0.6 * GIB), gpuBytes: 0, expiresAt: null },
        ]
      : [],
    paused,
    pausedSince: paused ? new Date(Date.now() - 90_000).toISOString() : null,
    ceilingPercent: settings.ramCeilingPercent,
    resumePercent: settings.ramResumePercent,
    checkedAt: new Date().toISOString(),
  };
}

function mockMemorySource(): Pick<
  MarionDesktopApi["marionStats"],
  "memory" | "workloadSettings" | "setWorkloadSettings" | "onMemoryChanged"
> {
  let settings = DEFAULT_WORKLOAD_SETTINGS;
  let step = 0;
  let paused = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<(snapshot: LocalMemorySnapshot) => void>();
  const read = () => {
    const usedPercent = Math.round((61 + Math.sin(step / 3) * 4) * 10) / 10;
    const pressure = usedPercent >= 90 ? "critical" : usedPercent >= 80 ? "warning" : "normal";
    paused = ramCeilingPaused(paused, { usedPercent, pressure }, settings);
    return mockLocalMemory(usedPercent, settings, { paused, pressure });
  };
  const publish = () => {
    const snapshot = read();
    for (const listener of listeners) listener(snapshot);
  };
  return {
    memory: async () => read(),
    workloadSettings: async () => settings,
    setWorkloadSettings: async (next) => {
      settings = parseWorkloadSettings(next);
      publish();
      return settings;
    },
    onMemoryChanged: (listener) => {
      listeners.add(listener);
      timer ??= setInterval(() => {
        step += 1;
        publish();
      }, MOCK_MEMORY_TICK_MS);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || timer === null) return;
        clearInterval(timer);
        timer = null;
      };
    },
  };
}

export function mockMarionStats(agents: () => readonly MockStatsAgent[]): MarionDesktopApi["marionStats"] {
  return {
    ...mockMemorySource(),
    importStats: async () => ({
      source: "database",
      fileName: "marion-agent.db",
      exportedAt: new Date().toISOString(),
      read: { agents: 9, messages: 18_342, runs: 1_206 },
      added: { agents: 9, messages: 18_342, runs: 1_206 },
      linkedAgents: 7,
      downloadFile: `/Users/henly/Downloads/Marion Agent stats ${new Date().toISOString().slice(0, 10)}.json`,
    }),
    summary: async (input: MarionStatsInput) => mockStatsSummary(input, agents()),
  };
}
