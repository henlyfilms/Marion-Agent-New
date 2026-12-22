import {
  addMarionStatsSpend,
  emptyMarionStatsSpend,
  MARION_STATS_LIMITS,
  type MarionStatsAgent,
  type MarionStatsAvatar,
  type MarionStatsDay,
  type MarionStatsFolder,
  type MarionStatsModel,
  type MarionStatsProvider,
  type MarionStatsRange,
  type MarionStatsSources,
  type MarionStatsSpend,
  type MarionStatsSummary,
  type MarionStatsTokens,
} from "@marion/contracts/ipc";

const DAY_MS = 86_400_000;
const SLOT_MS = 15 * 60 * 1000;
export const LOCAL_CHAT_PROVIDER = "local";

export interface StatsIdentity {
  key: string;
  agentId: string | null;
  name: string;
  label: string;
  avatar: MarionStatsAvatar | null;
  imported: boolean;
}

type StatsTurnRole = "chat" | "reporter";

export interface StatsMessage {
  agent: string;
  chat: string | null;
  at: number;
  kind: "sent" | "reply" | "other";
  provider: string;
  model: string;
  role: StatsTurnRole;
}

export interface StatsUsage {
  agent: string;
  chat: string | null;
  at: number;
  provider: string;
  model: string;
  label: string;
  input: number;
  output: number;
  run: boolean;
  role: StatsTurnRole;
  status: string | null;
  durationMs: number | null;
  spend?: MarionStatsSpend | undefined;
}

interface StatsSkillLoad {
  agent: string;
  at: number;
  provider: string;
  model: string;
  role: StatsTurnRole;
}

export interface StatsRun {
  agent: string;
  at: number;
  provider: string;
  kind: string;
  status: string;
  folderPath: string | null;
  folderLabel: string | null;
  model: string | null;
  modelLabel: string | null;
  input: number;
  output: number;
  durationMs: number;
  endedAt: number | null;
  countTokens: boolean;
  spend?: MarionStatsSpend | undefined;
}

export interface StatsRecords {
  identities: readonly StatsIdentity[];
  messages: readonly StatsMessage[];
  usage: readonly StatsUsage[];
  runs: readonly StatsRun[];
  skillLoads: readonly StatsSkillLoad[];
  sources: MarionStatsSources;
}

export interface StatsSummaryOptions {
  range: MarionStatsRange;
  timeZone: string;
  now: number;
}

export interface When {
  day: number;
  weekday: number;
  hour: number;
}

const WEEKDAYS: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function usableTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

export function statsCalendar(timeZone: string): (at: number) => When {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: usableTimeZone(timeZone),
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  });
  const slots = new Map<number, When>();
  return (at) => {
    const slot = Math.floor(at / SLOT_MS);
    let known = slots.get(slot);
    if (!known) {
      const parts = formatter.formatToParts(new Date(slot * SLOT_MS));
      const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
      known = {
        day: Date.UTC(Number(part("year")), Number(part("month")) - 1, Number(part("day"))) / DAY_MS,
        weekday: WEEKDAYS[part("weekday")] ?? 0,
        hour: Number(part("hour")) % 24,
      };
      slots.set(slot, known);
    }
    return known;
  };
}

export function statsDateKey(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function statsStreaks(activeDays: Iterable<number>, today: number) {
  const days = [...new Set(activeDays)].sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  for (let index = 0; index < days.length; index++) {
    const day = days[index] ?? 0;
    const previous = days[index - 1];
    run = previous !== undefined && day - previous === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
  }
  const set = new Set(days);
  const activeToday = set.has(today);
  let cursor = activeToday ? today : today - 1;
  let current = 0;
  while (set.has(cursor)) {
    current++;
    cursor--;
  }
  return { current, longest, activeDays: days.length, activeToday, lastActiveDay: days.at(-1) ?? null };
}

export const noTokens = (): MarionStatsTokens => ({ input: 0, output: 0, total: 0 });

export function addTokens(to: MarionStatsTokens, input: number, output: number): void {
  to.input += input;
  to.output += output;
  to.total += input + output;
}

export function addDayProvider(day: MarionStatsDay | undefined, provider: string, tokens: number): void {
  if (!day || tokens <= 0) return;
  const entry = day.providers.find((candidate) => candidate.provider === provider);
  if (entry) entry.tokens += tokens;
  else if (day.providers.length < MARION_STATS_LIMITS.dayProviders) day.providers.push({ provider, tokens });
}

export function peak(counts: readonly number[]): number {
  const best = Math.max(...counts);
  return best > 0 ? counts.indexOf(best) : -1;
}

export const LIVE_RUN_STATUSES = new Set(["running", "waiting"]);
const PROVIDER_ORDER = ["claude", "codex", "antigravity", LOCAL_CHAT_PROVIDER];

export function providerOrder(provider: string): number {
  const index = PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? PROVIDER_ORDER.length - 1 : index;
}

function folderName(path: string, label: string | null): string {
  return label || path.split("/").filter(Boolean).pop() || path;
}

export function computeMarionStats(records: StatsRecords, options: StatsSummaryOptions): MarionStatsSummary {
  const { range, now } = options;
  const whenOf = statsCalendar(options.timeZone);
  const today = whenOf(now).day;
  const identities = new Map(records.identities.map((identity) => [identity.key, identity]));
  const messages = records.messages.filter((message) => identities.has(message.agent));
  const usage = records.usage.filter((entry) => identities.has(entry.agent));
  const runs = records.runs.filter((run) => identities.has(run.agent));

  const allActive = new Set<number>();
  const lastActive = new Map<string, number>();
  let firstSeen = Number.POSITIVE_INFINITY;
  const touch = (agent: string, at: number, day: number) => {
    if (at > (lastActive.get(agent) ?? 0)) lastActive.set(agent, at);
    if (day <= today && day < firstSeen) firstSeen = day;
  };
  for (const message of messages) {
    const day = whenOf(message.at).day;
    touch(message.agent, message.at, day);
    if (message.kind === "sent") allActive.add(day);
  }
  for (const entry of usage) touch(entry.agent, entry.at, whenOf(entry.at).day);
  for (const run of runs) {
    const day = whenOf(run.at).day;
    touch(run.agent, run.endedAt ?? run.at, day);
    allActive.add(day);
  }
  const streak = statsStreaks(allActive, today);

  const firstDay = Number.isFinite(firstSeen) ? firstSeen : today;
  const length =
    range === "7d" ? 7 : range === "30d" ? 30 : Math.min(MARION_STATS_LIMITS.days, Math.max(7, today - firstDay + 1));
  const fromDay = today - length + 1;
  const dayRows = new Map<number, MarionStatsDay>();
  for (let day = fromDay; day <= today; day++)
    dayRows.set(day, { date: statsDateKey(day), messages: 0, runs: 0, tokens: 0, providers: [] });
  const inRange = (day: number) => (range === "all" ? day <= today : day >= fromDay && day <= today);

  const agentStats = new Map<string, MarionStatsAgent & { chatKeys: Set<string> }>();
  const statFor = (key: string) => {
    let stat = agentStats.get(key);
    if (!stat) {
      const identity = identities.get(key);
      stat = {
        key,
        agentId: identity?.agentId ?? null,
        name: identity?.name ?? key,
        label: identity?.label ?? "",
        avatar: identity?.avatar ?? null,
        imported: identity?.imported ?? false,
        chats: 0,
        messages: 0,
        totalMessages: 0,
        runs: 0,
        tokens: noTokens(),
        lastActiveAt: lastActive.get(key) ?? null,
        chatKeys: new Set(),
      };
      agentStats.set(key, stat);
    }
    return stat;
  };

  const totals = { userMessages: 0, totalMessages: 0, runs: 0, completedRuns: 0, tokens: noTokens(), agentTimeMs: 0 };
  const spend = emptyMarionStatsSpend();
  const activeInRange = new Set<number>();
  const weekdayCounts = new Array<number>(7).fill(0);
  const hourCounts = new Array<number>(24).fill(0);
  const providerStats = new Map<string, MarionStatsProvider>();
  const providerFor = (provider: string) => {
    let stat = providerStats.get(provider);
    if (!stat) {
      stat = {
        provider,
        runs: 0,
        chatTurns: 0,
        builderRuns: 0,
        completed: 0,
        failed: 0,
        stopped: 0,
        completionRate: null,
        tokens: noTokens(),
        durationMs: 0,
      };
      providerStats.set(provider, stat);
    }
    return stat;
  };
  const modelStats = new Map<string, MarionStatsModel>();
  const modelFor = (provider: string, model: string, label: string) => {
    const key = JSON.stringify([provider, model]);
    let stat = modelStats.get(key);
    if (!stat) {
      stat = { provider, model, label, runs: 0, tokens: noTokens() };
      modelStats.set(key, stat);
    }
    return stat;
  };
  const folders = new Map<string, MarionStatsFolder>();
  const activity = (when: When) => {
    weekdayCounts[when.weekday] = (weekdayCounts[when.weekday] ?? 0) + 1;
    hourCounts[when.hour] = (hourCounts[when.hour] ?? 0) + 1;
  };

  for (const message of messages) {
    const when = whenOf(message.at);
    if (!inRange(when.day)) continue;
    const stat = statFor(message.agent);
    const day = dayRows.get(when.day);
    if (message.chat !== null) stat.chatKeys.add(message.chat);
    stat.totalMessages++;
    totals.totalMessages++;
    if (message.kind !== "sent") continue;
    stat.messages++;
    totals.userMessages++;
    activeInRange.add(when.day);
    if (day) day.messages++;
    activity(when);
  }

  for (const entry of usage) {
    const when = whenOf(entry.at);
    if (!inRange(when.day)) continue;
    const stat = statFor(entry.agent);
    const day = dayRows.get(when.day);
    if (entry.chat !== null) stat.chatKeys.add(entry.chat);
    addTokens(stat.tokens, entry.input, entry.output);
    addTokens(totals.tokens, entry.input, entry.output);
    if (entry.spend) addMarionStatsSpend(spend, entry.spend);
    if (day) day.tokens += entry.input + entry.output;
    if (!entry.run) continue;
    const provider = providerFor(entry.provider);
    provider.runs++;
    provider.chatTurns++;
    addTokens(provider.tokens, entry.input, entry.output);
    addDayProvider(day, entry.provider, entry.input + entry.output);
    const model = modelFor(entry.provider, entry.model, entry.label);
    model.runs++;
    addTokens(model.tokens, entry.input, entry.output);
  }

  for (const run of runs) {
    const when = whenOf(run.at);
    if (!inRange(when.day)) continue;
    const duration = LIVE_RUN_STATUSES.has(run.status) ? Math.max(0, now - run.at) : run.durationMs;
    const stat = statFor(run.agent);
    const day = dayRows.get(when.day);
    stat.runs++;
    totals.runs++;
    totals.agentTimeMs += duration;
    activeInRange.add(when.day);
    activity(when);
    if (day) day.runs++;
    if (run.countTokens) {
      addTokens(stat.tokens, run.input, run.output);
      addTokens(totals.tokens, run.input, run.output);
      if (day) day.tokens += run.input + run.output;
    }
    if (run.spend) addMarionStatsSpend(spend, run.spend);
    const provider = providerFor(run.provider);
    provider.runs++;
    provider.builderRuns++;
    provider.durationMs += duration;
    addTokens(provider.tokens, run.input, run.output);
    addDayProvider(day, run.provider, run.input + run.output);
    if (run.status === "completed") {
      provider.completed++;
      totals.completedRuns++;
    } else if (run.status === "failed") provider.failed++;
    else if (run.status === "stopped") provider.stopped++;
    const model = modelFor(run.provider, run.model ?? "", run.modelLabel || run.model || "");
    model.runs++;
    addTokens(model.tokens, run.input, run.output);
    if (run.folderPath) {
      const folder = folders.get(run.folderPath) ?? {
        path: run.folderPath,
        name: folderName(run.folderPath, run.folderLabel),
        runs: 0,
        tokens: 0,
      };
      folder.runs++;
      folder.tokens += run.input + run.output;
      folders.set(run.folderPath, folder);
    }
  }

  let finishedRuns = 0;
  for (const stat of providerStats.values()) {
    const finished = stat.completed + stat.failed + stat.stopped;
    stat.completionRate = finished > 0 ? stat.completed / finished : null;
    finishedRuns += finished;
  }

  const agents = [...agentStats.values()]
    .map(({ chatKeys, ...stat }) => ({ ...stat, chats: chatKeys.size }))
    .sort(
      (a, b) =>
        b.totalMessages + b.runs - (a.totalMessages + a.runs) ||
        b.tokens.total - a.tokens.total ||
        (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0) ||
        a.name.localeCompare(b.name),
    );
  const weekday = peak(weekdayCounts);
  const hour = peak(hourCounts);

  return {
    range,
    generatedAt: now,
    from: statsDateKey(fromDay),
    to: statsDateKey(today),
    since: Number.isFinite(firstSeen) ? statsDateKey(firstSeen) : null,
    streak: {
      current: streak.current,
      longest: streak.longest,
      activeDays: streak.activeDays,
      activeToday: streak.activeToday,
      lastActiveDate: streak.lastActiveDay === null ? null : statsDateKey(streak.lastActiveDay),
    },
    totals: {
      userMessages: totals.userMessages,
      totalMessages: totals.totalMessages,
      chats: agents.reduce((sum, agent) => sum + agent.chats, 0),
      runs: totals.runs,
      completedRuns: totals.completedRuns,
      tokens: totals.tokens,
      agentTimeMs: totals.agentTimeMs,
      activeDays: activeInRange.size,
      activeAgents: agents.length,
      spend,
    },
    days: [...dayRows.values()],
    agents: agents.slice(0, MARION_STATS_LIMITS.agents),
    providers: [...providerStats.values()].sort(
      (a, b) =>
        b.tokens.total - a.tokens.total ||
        b.runs - a.runs ||
        providerOrder(a.provider) - providerOrder(b.provider) ||
        a.provider.localeCompare(b.provider),
    ),
    models: [...modelStats.values()]
      .sort((a, b) => b.tokens.total - a.tokens.total || b.runs - a.runs)
      .slice(0, MARION_STATS_LIMITS.models),
    insights: {
      busiestWeekday: weekday >= 0 ? { day: weekday, count: weekdayCounts[weekday] ?? 0 } : null,
      peakHour: hour >= 0 ? { hour, count: hourCounts[hour] ?? 0 } : null,
      weekdayCounts,
      hourCounts,
      avgMessagesPerActiveDay: activeInRange.size
        ? Math.round((totals.userMessages / activeInRange.size) * 10) / 10
        : 0,
      agentSuccessRate: finishedRuns ? totals.completedRuns / finishedRuns : null,
      topFolders: [...folders.values()]
        .sort((a, b) => b.runs - a.runs || b.tokens - a.tokens)
        .slice(0, MARION_STATS_LIMITS.folders),
    },
    sources: records.sources,
  };
}
