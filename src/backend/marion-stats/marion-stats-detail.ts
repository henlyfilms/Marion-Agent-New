import {
  MARION_STATS_LIMITS,
  MARION_STATS_ROLES,
  MARION_STATS_WRAPPED_LIMITS,
  type MarionStatsAgentDetail,
  type MarionStatsAgentModel,
  type MarionStatsAgentProvider,
  type MarionStatsDay,
  type MarionStatsRole,
  type MarionStatsTokens,
  type MarionStatsUse,
  type MarionStatsWrapped,
  type MarionStatsWrappedAgent,
  type MarionStatsWrappedInput,
  type MarionStatsWrappedRow,
} from "@marion/contracts/ipc";
import {
  addDayProvider,
  addTokens,
  LIVE_RUN_STATUSES,
  noTokens,
  peak,
  providerOrder,
  type StatsRecords,
  type StatsSummaryOptions,
  statsCalendar,
  statsDateKey,
  statsStreaks,
} from "./marion-stats-summary";

const DAY_MS = 86_400_000;

type FactOutcome = "completed" | "failed" | "stopped" | null;

interface StatsFact {
  agent: string;
  at: number;
  provider: string;
  model: string;
  label: string;
  role: MarionStatsRole;
  turns: number;
  sent: number;
  received: number;
  skillLoads: number;
  input: number;
  output: number;
  durationMs: number;
  outcome: FactOutcome;
}

const TURN_OUTCOMES: Readonly<Record<string, FactOutcome>> = {
  completed: "completed",
  failed: "failed",
  error: "failed",
  stopped: "stopped",
  interrupted: "stopped",
  cancelled: "stopped",
};

function blankFact(agent: string, at: number, provider: string, model: string, role: MarionStatsRole): StatsFact {
  return {
    agent,
    at,
    provider,
    model,
    label: model,
    role,
    turns: 0,
    sent: 0,
    received: 0,
    skillLoads: 0,
    input: 0,
    output: 0,
    durationMs: 0,
    outcome: null,
  };
}

export function marionStatsFacts(records: StatsRecords, now: number): StatsFact[] {
  const facts: StatsFact[] = [];
  for (const message of records.messages) {
    const fact = blankFact(message.agent, message.at, message.provider, message.model, message.role);
    if (message.kind === "sent") fact.sent = 1;
    else fact.received = 1;
    facts.push(fact);
  }
  for (const entry of records.usage)
    facts.push({
      ...blankFact(entry.agent, entry.at, entry.provider, entry.model, entry.role),
      label: entry.label || entry.model,
      turns: entry.run ? 1 : 0,
      input: entry.input,
      output: entry.output,
      durationMs: entry.durationMs ?? 0,
      outcome: entry.status === null ? null : (TURN_OUTCOMES[entry.status] ?? null),
    });
  for (const run of records.runs)
    facts.push({
      ...blankFact(run.agent, run.at, run.provider, run.model ?? "", "builder"),
      label: run.modelLabel || run.model || "",
      turns: 1,
      input: run.countTokens ? run.input : 0,
      output: run.countTokens ? run.output : 0,
      durationMs: LIVE_RUN_STATUSES.has(run.status) ? Math.max(0, now - run.at) : run.durationMs,
      outcome: TURN_OUTCOMES[run.status] ?? null,
    });
  for (const load of records.skillLoads)
    facts.push({ ...blankFact(load.agent, load.at, load.provider, load.model, load.role), skillLoads: 1 });
  return facts;
}

function noUse(): MarionStatsUse {
  return { turns: 0, tokens: noTokens(), durationMs: 0 };
}

function addUse(use: MarionStatsUse, fact: StatsFact): void {
  use.turns += fact.turns;
  addTokens(use.tokens, fact.input, fact.output);
  use.durationMs += fact.durationMs;
}

function byUse(a: MarionStatsUse, b: MarionStatsUse): number {
  return b.tokens.total - a.tokens.total || b.turns - a.turns;
}

function active(fact: StatsFact): boolean {
  return fact.sent > 0 || fact.role === "builder";
}

export function computeMarionAgentDetail(
  records: StatsRecords,
  key: string,
  options: StatsSummaryOptions,
): MarionStatsAgentDetail {
  const { range, now } = options;
  const whenOf = statsCalendar(options.timeZone);
  const today = whenOf(now).day;
  const facts = marionStatsFacts(records, now).filter((fact) => fact.agent === key);
  let firstDay = today;
  for (const fact of facts) {
    const day = whenOf(fact.at).day;
    if (day < firstDay) firstDay = day;
  }
  const length =
    range === "7d" ? 7 : range === "30d" ? 30 : Math.min(MARION_STATS_LIMITS.days, Math.max(7, today - firstDay + 1));
  const fromDay = today - length + 1;
  const days = new Map<number, MarionStatsDay>();
  for (let day = fromDay; day <= today; day++)
    days.set(day, { date: statsDateKey(day), messages: 0, runs: 0, tokens: 0, providers: [] });

  const roles = new Map<MarionStatsRole, MarionStatsUse>(MARION_STATS_ROLES.map((role) => [role, noUse()]));
  const providers = new Map<string, MarionStatsAgentProvider>();
  const models = new Map<string, MarionStatsAgentModel>();
  const weekdayCounts = new Array<number>(7).fill(0);
  const hourCounts = new Array<number>(24).fill(0);
  const activeDays = new Set<number>();
  const tokens: MarionStatsTokens = noTokens();
  let turns = 0;
  let userMessages = 0;
  let totalMessages = 0;
  let durationMs = 0;
  let completed = 0;
  let finished = 0;
  let skillLoads = 0;
  let firstActiveAt: number | null = null;
  let lastActiveAt: number | null = null;

  for (const fact of facts) {
    const when = whenOf(fact.at);
    if (when.day < fromDay || when.day > today) continue;
    const day = days.get(when.day);
    if (firstActiveAt === null || fact.at < firstActiveAt) firstActiveAt = fact.at;
    if (lastActiveAt === null || fact.at > lastActiveAt) lastActiveAt = fact.at;
    userMessages += fact.sent;
    totalMessages += fact.sent + fact.received;
    skillLoads += fact.skillLoads;
    turns += fact.turns;
    durationMs += fact.durationMs;
    addTokens(tokens, fact.input, fact.output);
    if (fact.outcome) {
      finished++;
      if (fact.outcome === "completed") completed++;
    }
    if (day) {
      day.messages += fact.sent;
      day.runs += fact.turns;
      day.tokens += fact.input + fact.output;
      addDayProvider(day, fact.provider, fact.input + fact.output);
    }
    if (active(fact)) {
      activeDays.add(when.day);
      weekdayCounts[when.weekday] = (weekdayCounts[when.weekday] ?? 0) + 1;
      hourCounts[when.hour] = (hourCounts[when.hour] ?? 0) + 1;
    }
    if (fact.turns === 0 && fact.input + fact.output === 0) continue;
    const role = roles.get(fact.role);
    if (role) addUse(role, fact);
    const provider = providers.get(fact.provider) ?? { provider: fact.provider, ...noUse() };
    addUse(provider, fact);
    providers.set(fact.provider, provider);
    const modelKey = JSON.stringify([fact.provider, fact.model]);
    const model = models.get(modelKey) ?? {
      provider: fact.provider,
      model: fact.model,
      label: fact.label,
      ...noUse(),
    };
    addUse(model, fact);
    models.set(modelKey, model);
  }

  const weekday = peak(weekdayCounts);
  const hour = peak(hourCounts);
  return {
    key,
    range,
    from: statsDateKey(fromDay),
    to: statsDateKey(today),
    generatedAt: now,
    turns,
    userMessages,
    totalMessages,
    tokens,
    durationMs,
    completed,
    finished,
    completionRate: finished > 0 ? completed / finished : null,
    skillLoads,
    activeDays: activeDays.size,
    longestStreak: statsStreaks(activeDays, today).longest,
    firstActiveAt,
    lastActiveAt,
    busiestWeekday: weekday >= 0 ? { day: weekday, count: weekdayCounts[weekday] ?? 0 } : null,
    peakHour: hour >= 0 ? { hour, count: hourCounts[hour] ?? 0 } : null,
    weekdayCounts,
    hourCounts,
    roles: MARION_STATS_ROLES.map((role) => ({ role, ...(roles.get(role) ?? noUse()) })),
    providers: [...providers.values()]
      .sort((a, b) => byUse(a, b) || providerOrder(a.provider) - providerOrder(b.provider))
      .slice(0, MARION_STATS_LIMITS.agents),
    models: [...models.values()].sort(byUse).slice(0, MARION_STATS_LIMITS.agents),
    days: [...days.values()],
  };
}

function dayOfKey(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

export function computeMarionWrapped(
  records: StatsRecords,
  options: MarionStatsWrappedInput & { now: number },
): MarionStatsWrapped {
  const whenOf = statsCalendar(options.timeZone);
  const fromDay = dayOfKey(options.from);
  const toDay = dayOfKey(options.to);
  const identities = new Map(records.identities.map((identity) => [identity.key, identity]));
  const rows = new Map<string, MarionStatsWrappedRow>();
  const agentDays = new Map<string, Set<number>>();
  const allDays = new Set<number>();
  const weekdayCounts = new Array<number>(7).fill(0);
  const hourCounts = new Array<number>(24).fill(0);

  for (const fact of marionStatsFacts(records, options.now)) {
    if (!identities.has(fact.agent)) continue;
    const when = whenOf(fact.at);
    if (when.day < fromDay || when.day > toDay) continue;
    if (fact.turns === 0 && fact.sent === 0 && fact.skillLoads === 0 && fact.input + fact.output === 0) continue;
    const date = statsDateKey(when.day);
    const key = JSON.stringify([date, fact.agent, fact.provider, fact.model, fact.role]);
    const row = rows.get(key) ?? {
      date,
      agentKey: fact.agent,
      provider: fact.provider,
      model: fact.model,
      role: fact.role,
      turns: 0,
      messagesSent: 0,
      tokens: noTokens(),
      durationMs: 0,
      completed: 0,
      failed: 0,
      stopped: 0,
      skillLoads: 0,
    };
    row.turns += fact.turns;
    row.messagesSent += fact.sent;
    addTokens(row.tokens, fact.input, fact.output);
    row.durationMs += fact.durationMs;
    row.skillLoads += fact.skillLoads;
    if (fact.outcome) row[fact.outcome]++;
    rows.set(key, row);
    if (!active(fact)) continue;
    allDays.add(when.day);
    const days = agentDays.get(fact.agent) ?? new Set<number>();
    days.add(when.day);
    agentDays.set(fact.agent, days);
    weekdayCounts[when.weekday] = (weekdayCounts[when.weekday] ?? 0) + 1;
    hourCounts[when.hour] = (hourCounts[when.hour] ?? 0) + 1;
  }

  const agents: MarionStatsWrappedAgent[] = [...new Set([...rows.values()].map((row) => row.agentKey))]
    .map((key) => {
      const identity = identities.get(key);
      const days = agentDays.get(key) ?? new Set<number>();
      return {
        key,
        agentId: identity?.agentId ?? null,
        name: identity?.name ?? key,
        imported: identity?.imported ?? false,
        activeDays: days.size,
        longestStreak: statsStreaks(days, toDay).longest,
      };
    })
    .sort((a, b) => b.activeDays - a.activeDays || a.name.localeCompare(b.name))
    .slice(0, MARION_STATS_WRAPPED_LIMITS.agents);
  const kept = new Set(agents.map((agent) => agent.key));
  const sorted = [...rows.values()]
    .filter((row) => kept.has(row.agentKey))
    .sort((a, b) => a.date.localeCompare(b.date) || a.agentKey.localeCompare(b.agentKey) || byUse(a, b));
  const streak = statsStreaks(allDays, Math.min(toDay, whenOf(options.now).day));
  return {
    from: options.from,
    to: options.to,
    timeZone: options.timeZone,
    generatedAt: options.now,
    rows: sorted.slice(-MARION_STATS_WRAPPED_LIMITS.rows),
    truncated: sorted.length > MARION_STATS_WRAPPED_LIMITS.rows,
    agents,
    hourCounts,
    weekdayCounts,
    streak: { current: streak.current, longest: streak.longest, activeDays: streak.activeDays },
  };
}
