import {
  type AnalyticsSkill,
  analyticsDate,
  analyticsTokens,
  emptyUsageSpendTotals,
  type HostAnalytics,
  type UsageSpend,
  type UsageSpendTotals,
} from "@marion/contracts/ipc";
import {
  type UsagePanelFigures,
  type UsagePanelPeriod,
  type UsagePanelTotals,
  usagePanelFigures,
  usagePanelPeriodDays,
} from "@marion/contracts/usage-panel";
import { USAGE_BILLING_KINDS } from "@marion/contracts/usage-pricing";

export type UsagePanelMetric = "cost" | "tokens";
export type UsageBucket = "day" | "week" | "month";
function usageBucket(days: number): UsageBucket {
  if (days <= 45) return "day";
  return days <= 120 ? "week" : "month";
}

interface UsagePanelProvider {
  provider: string;
  costUsd: number;
  tokens: number;
  sessions: number;
  costShare: number;
  tokenShare: number;
  unpricedTokens: number;
}

export interface UsagePanelModel extends UsageSpendTotals {
  provider: string;
  model: string;
  sessions: number;
  costShare: number;
  tokenShare: number;
  unpriced: boolean;
}

interface UsagePanelAgent extends UsageSpendTotals {
  agentId: string;
  sessions: number;
  costShare: number;
  tokenShare: number;
}

export interface UsagePanelPoint {
  key: string;
  costUsd: number;
  tokens: number;
  values: Record<string, { costUsd: number; tokens: number }>;
}

export interface UsagePanelReport {
  figures: UsagePanelFigures;
  totals: UsageSpendTotals;
  providers: UsagePanelProvider[];
  models: UsagePanelModel[];
  agents: UsagePanelAgent[];
  skills: AnalyticsSkill[] | null;
  points: UsagePanelPoint[];
  pointProviders: string[];
  resolution: "day" | "hour";
  bucket: UsageBucket;
  unpricedModels: { provider: string; model: string; tokens: number }[];
  providerOptions: string[];
  rowsCoverAllProviders: boolean;
  empty: boolean;
}

export function addUsageSpendTotals(target: UsageSpendTotals, source: UsageSpendTotals): UsageSpendTotals {
  target.processedTokens += source.processedTokens;
  target.cachedTokens += source.cachedTokens;
  target.uncachedTokens += source.uncachedTokens;
  target.tokens.uncachedInput += source.tokens.uncachedInput;
  target.tokens.cachedInput += source.tokens.cachedInput;
  target.tokens.cacheCreation += source.tokens.cacheCreation;
  target.tokens.output += source.tokens.output;
  target.costUsd += source.costUsd;
  target.costByType.input += source.costByType.input;
  target.costByType.cacheRead += source.costByType.cacheRead;
  target.costByType.cacheWrite += source.costByType.cacheWrite;
  target.costByType.output += source.costByType.output;
  target.costByType.unsplit += source.costByType.unsplit;
  target.cacheSavingsUsd += source.cacheSavingsUsd;
  target.estimatedCostUsd += source.estimatedCostUsd;
  for (const kind of USAGE_BILLING_KINDS) {
    target.billing[kind].costUsd += source.billing[kind].costUsd;
    target.billing[kind].processedTokens += source.billing[kind].processedTokens;
    target.billing[kind].records += source.billing[kind].records;
  }
  target.unpricedRecords += source.unpricedRecords;
  target.unpricedTokens += source.unpricedTokens;
  target.records += source.records;
  return target;
}

function sumSpend(rows: readonly UsageSpendTotals[]): UsageSpendTotals {
  const total = emptyUsageSpendTotals();
  for (const row of rows) addUsageSpendTotals(total, row);
  return total;
}

function totalsFromAnalytics(row: {
  processedTokens: number;
  estimatedCostUsd: number | null;
  uncachedInput: number | null;
  cachedInput: number | null;
  cacheCreation: number | null;
  output: number | null;
  unpricedRecords: number;
  turns: number;
}): UsageSpendTotals {
  const totals = emptyUsageSpendTotals();
  const cached = row.cachedInput ?? 0;
  totals.tokens = {
    uncachedInput: row.uncachedInput ?? Math.max(0, row.processedTokens - cached),
    cachedInput: cached,
    cacheCreation: row.cacheCreation ?? 0,
    output: row.output ?? 0,
  };
  totals.cachedTokens = cached;
  totals.uncachedTokens = Math.max(0, row.processedTokens - cached);
  totals.processedTokens = row.processedTokens;
  const cost = row.estimatedCostUsd ?? 0;
  totals.costUsd = cost;
  totals.costByType.unsplit = cost;
  totals.estimatedCostUsd = cost;
  totals.records = Math.max(row.turns, row.unpricedRecords);
  totals.unpricedRecords = row.unpricedRecords;
  totals.unpricedTokens = row.estimatedCostUsd === null ? row.processedTokens : 0;
  totals.billing.unknown = { costUsd: cost, processedTokens: row.processedTokens, records: totals.records };
  return totals;
}

export function usageSpendOf(result: HostAnalytics): UsageSpend {
  if (result.spend) return result.spend;
  const providers = new Map<string, UsageSpendTotals & { provider: string }>();
  for (const model of result.models) {
    const row = providers.get(model.provider) ?? { ...emptyUsageSpendTotals(), provider: model.provider };
    addUsageSpendTotals(row, totalsFromAnalytics(model));
    providers.set(model.provider, row);
  }
  return {
    totals: totalsFromAnalytics(result.totals),
    unpriced: result.models
      .filter((model) => model.estimatedCostUsd === null)
      .map((model) => ({
        provider: model.provider,
        model: model.model,
        processedTokens: model.processedTokens,
        records: model.unpricedRecords,
      })),
    providers: [...providers.values()],
    models: result.models.map((model) => ({
      ...totalsFromAnalytics(model),
      provider: model.provider,
      model: model.model,
    })),
    agents: result.agents.map((agent) => ({ ...totalsFromAnalytics(agent), agentId: agent.agentId })),
    skills: [],
    days: result.daily.map((day) => ({ ...totalsFromAnalytics(day), date: day.date })),
    hours: [],
  };
}

function usagePanelTotals(totals: UsageSpendTotals, sessions: number): UsagePanelTotals {
  const billing = (kind: (typeof USAGE_BILLING_KINDS)[number]) => ({
    costUsd: totals.billing[kind].costUsd,
    tokens: totals.billing[kind].processedTokens,
  });
  return {
    costUsd: totals.costUsd,
    uncachedInputTokens: totals.tokens.uncachedInput,
    cachedInputTokens: totals.tokens.cachedInput,
    cacheCreationTokens: totals.tokens.cacheCreation,
    outputTokens: totals.tokens.output,
    cacheSavingsUsd: totals.cacheSavingsUsd,
    unpricedTokens: totals.unpricedTokens,
    sessions,
    billing: {
      api: billing("api"),
      subscription: billing("subscription"),
      free: billing("free"),
      unknown: billing("unknown"),
    },
  };
}

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

export function usagePanelSince(now: number): string {
  return new Date(Math.floor(now / MINUTE_MS) * MINUTE_MS - 24 * HOUR_MS).toISOString();
}

function hourKey(time: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(time));
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}`;
}

function usagePanelHourKeys(now: number, timeZone: string): string[] {
  const keys: string[] = [];
  for (let step = 24; step >= 0; step -= 1) {
    const key = hourKey(now - step * HOUR_MS, timeZone);
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

function collectedDates(result: HostAnalytics): string[] {
  const dates = result.daily.map((day) => day.date);
  const started = new Date(result.collectionStartedAt);
  if (Number.isNaN(started.getTime())) return dates;
  const firstUse = result.daily.find((day) => analyticsTokens(day) > 0)?.date;
  const opened = analyticsDate(started, result.timeZone);
  const since = firstUse !== undefined && firstUse < opened ? firstUse : opened;
  const collected = dates.filter((date) => date >= since);
  return collected.length > 0 ? collected : dates;
}

function bucketStart(date: string, bucket: UsageBucket): string {
  if (bucket === "day") return date;
  if (bucket === "month") return `${date.slice(0, 7)}-01`;
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function dayPoints(
  result: HostAnalytics,
  shown: (provider: string) => boolean,
  bucket: UsageBucket,
): { points: UsagePanelPoint[]; providers: string[] } {
  const points = new Map<string, UsagePanelPoint>();
  for (const date of collectedDates(result)) {
    const key = bucketStart(date, bucket);
    if (!points.has(key)) points.set(key, { key, costUsd: 0, tokens: 0, values: {} });
  }
  const totals = new Map<string, number>();
  for (const cell of result.providerDaily) {
    if (!shown(cell.provider)) continue;
    const point = points.get(bucketStart(cell.date, bucket));
    if (!point) continue;
    const tokens = analyticsTokens(cell);
    const costUsd = cell.estimatedCostUsd ?? 0;
    const value = point.values[cell.provider] ?? { costUsd: 0, tokens: 0 };
    value.costUsd += costUsd;
    value.tokens += tokens;
    point.values[cell.provider] = value;
    point.costUsd += costUsd;
    point.tokens += tokens;
    totals.set(cell.provider, (totals.get(cell.provider) ?? 0) + tokens + costUsd);
  }
  const providers = [...totals.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([provider]) => provider);
  return { points: [...points.values()], providers };
}

function hourPoints(
  rows: UsageSpend["hours"],
  keys: readonly string[],
  shown: (provider: string) => boolean,
): { points: UsagePanelPoint[]; providers: string[] } {
  const points = new Map<string, UsagePanelPoint>(keys.map((key) => [key, { key, costUsd: 0, tokens: 0, values: {} }]));
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (!shown(row.provider)) continue;
    const point = points.get(row.hour);
    if (!point) continue;
    const value = point.values[row.provider] ?? { costUsd: 0, tokens: 0 };
    value.costUsd += row.costUsd;
    value.tokens += row.processedTokens;
    point.values[row.provider] = value;
    point.costUsd += row.costUsd;
    point.tokens += row.processedTokens;
    totals.set(row.provider, (totals.get(row.provider) ?? 0) + row.processedTokens + row.costUsd);
  }
  const providers = [...totals.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([provider]) => provider);
  return { points: [...points.values()], providers };
}

function share(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

export function usagePanelReport(input: {
  result: HostAnalytics;
  providers: ReadonlySet<string> | null;
  period: UsagePanelPeriod;
  metric: UsagePanelMetric;
  now: number;
}): UsagePanelReport {
  const { result } = input;
  const spend = usageSpendOf(result);
  const providerOptions = [...new Set(spend.providers.map((row) => row.provider))];
  const chosen = input.providers;
  const shown = (provider: string) => chosen === null || chosen.has(provider);
  const filtered = chosen !== null && providerOptions.some((provider) => !chosen.has(provider));
  const hourly = input.period === "24h";
  const sessionsByProvider = new Map<string, number>();
  const sessionsByModel = new Map<string, number>();
  for (const model of result.models) {
    sessionsByProvider.set(model.provider, (sessionsByProvider.get(model.provider) ?? 0) + model.sessions);
    sessionsByModel.set(`${model.provider}\n${model.model}`, model.sessions);
  }
  const shownProviders = spend.providers.filter((row) => shown(row.provider));
  const totals = filtered ? sumSpend(shownProviders) : spend.totals;
  const sessions = filtered
    ? shownProviders.reduce((sum, row) => sum + (sessionsByProvider.get(row.provider) ?? 0), 0)
    : result.totals.sessions;
  const figures = usagePanelFigures(usagePanelTotals(totals, sessions));
  const rowCost = shownProviders.reduce((sum, row) => sum + row.costUsd, 0);
  const rowTokens = shownProviders.reduce((sum, row) => sum + row.processedTokens, 0);
  const providers = shownProviders
    .map((row) => ({
      provider: row.provider,
      costUsd: row.costUsd,
      tokens: row.processedTokens,
      sessions: sessionsByProvider.get(row.provider) ?? 0,
      costShare: share(row.costUsd, rowCost),
      tokenShare: share(row.processedTokens, rowTokens),
      unpricedTokens: row.unpricedTokens,
    }))
    .filter((row) => row.tokens > 0 || row.costUsd > 0)
    .sort((a, b) =>
      input.metric === "cost"
        ? b.costUsd - a.costUsd || b.tokens - a.tokens
        : b.tokens - a.tokens || b.costUsd - a.costUsd,
    );
  const models = spend.models
    .filter((row) => shown(row.provider) && (row.processedTokens > 0 || row.costUsd > 0))
    .map((row) => ({
      ...row,
      sessions: sessionsByModel.get(`${row.provider}\n${row.model}`) ?? 0,
      costShare: share(row.costUsd, rowCost),
      tokenShare: share(row.processedTokens, rowTokens),
      unpriced: row.records > 0 && row.unpricedRecords >= row.records,
    }))
    .sort((a, b) =>
      input.metric === "cost"
        ? b.costUsd - a.costUsd || b.processedTokens - a.processedTokens
        : b.processedTokens - a.processedTokens || b.costUsd - a.costUsd,
    );
  const sessionsByAgent = new Map(result.agents.map((agent) => [agent.agentId, agent.sessions]));
  const agentCost = spend.agents.reduce((sum, row) => sum + row.costUsd, 0);
  const agentTokens = spend.agents.reduce((sum, row) => sum + row.processedTokens, 0);
  const agents = spend.agents
    .filter((row) => row.processedTokens > 0 || row.costUsd > 0)
    .map((row) => ({
      ...row,
      sessions: sessionsByAgent.get(row.agentId) ?? 0,
      costShare: share(row.costUsd, agentCost),
      tokenShare: share(row.processedTokens, agentTokens),
    }))
    .sort((a, b) =>
      input.metric === "cost"
        ? b.costUsd - a.costUsd || b.processedTokens - a.processedTokens
        : b.processedTokens - a.processedTokens || b.costUsd - a.costUsd,
    );
  const bucket = usageBucket(hourly ? 1 : usagePanelPeriodDays(input.period));
  const chart = hourly
    ? hourPoints(spend.hours, usagePanelHourKeys(input.now, result.timeZone), shown)
    : dayPoints(result, shown, bucket);
  return {
    figures,
    totals,
    providers,
    models,
    agents,
    skills: result.skills ?? null,
    points: chart.points,
    pointProviders: chart.providers,
    resolution: hourly ? "hour" : "day",
    bucket,
    unpricedModels: spend.unpriced
      .filter((row) => shown(row.provider))
      .map((row) => ({ provider: row.provider, model: row.model, tokens: row.processedTokens })),
    providerOptions,
    rowsCoverAllProviders: filtered,
    empty: figures.processedTokens <= 0 && figures.totalCostUsd <= 0,
  };
}
