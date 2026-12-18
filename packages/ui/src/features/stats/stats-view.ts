import type {
  MarionStatsAgentDetail,
  MarionStatsDay,
  MarionStatsDayProvider,
  MarionStatsProvider,
  MarionStatsRange,
  MarionStatsSummary,
  MarionStatsTokens,
  MarionStatsUse,
} from "@marion/contracts/ipc";
import { type ProviderVisibilityRow, providerShown, shownProviderKey } from "@marion/contracts/provider-visibility";
import type { AppTextKey } from "@marion/i18n";
import type { TextValue } from "../../text";

type StatsText = Pick<TextValue, "t" | "format">;

export const statsRanges = ["7d", "30d", "all"] as const satisfies readonly MarionStatsRange[];
export const statsRangeLabels = {
  "7d": "stats.range.week",
  "30d": "stats.range.month",
  all: "stats.range.all",
} as const satisfies Record<MarionStatsRange, AppTextKey>;

const MIN_LABEL_GAP = 3;
const LABEL_CHARACTERS_PER_COLUMN = 2;

function labelColumns(label: string): number {
  return Math.max(MIN_LABEL_GAP, Math.ceil(label.length / LABEL_CHARACTERS_PER_COLUMN) + 1);
}
const UTC_DAY: Intl.DateTimeFormatOptions = { timeZone: "UTC" };

export function parseStatsDay(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function statsActivity(day: MarionStatsDay): number {
  return day.messages + day.runs;
}

export interface StatsHeatmapLayout {
  cells: (MarionStatsDay | null)[];
  weeks: number;
  months: { column: number; label: string }[];
}

export function statsHeatmapLayout(days: readonly MarionStatsDay[], text: StatsText): StatsHeatmapLayout {
  const first = days[0];
  if (!first) return { cells: [], weeks: 0, months: [] };
  const lead = parseStatsDay(first.date).getUTCDay();
  const cells: (MarionStatsDay | null)[] = [...Array<null>(lead).fill(null), ...days];
  const weeks = Math.ceil(cells.length / 7);
  const years = new Set(days.map((day) => day.date.slice(0, 4))).size > 1;
  const label = (date: string, opening: boolean) => {
    const at = parseStatsDay(date);
    return years && (opening || at.getUTCMonth() === 0)
      ? text.format.date(at, { ...UTC_DAY, month: "short", year: "numeric" })
      : text.format.date(at, { ...UTC_DAY, month: "short" });
  };
  const starts: { column: number; date: string }[] = [];
  for (let column = 0; column < weeks; column++) {
    const week = cells.slice(column * 7, column * 7 + 7);
    const start = week.find((day) => day?.date.endsWith("-01"));
    if (start) starts.push({ column, date: start.date });
  }
  if (!starts[0] || starts[0].column >= labelColumns(label(first.date, true)))
    starts.unshift({ column: 0, date: first.date });
  const months: StatsHeatmapLayout["months"] = [];
  for (const start of starts) {
    const previous = months.at(-1);
    if (previous && start.column - previous.column < labelColumns(previous.label)) continue;
    months.push({ column: start.column, label: label(start.date, months.length === 0) });
  }
  return { cells, weeks, months };
}

export function statsRangeText(
  summary: Pick<MarionStatsSummary, "range" | "from" | "to" | "since">,
  text: StatsText,
): string {
  const full: Intl.DateTimeFormatOptions = { ...UTC_DAY, month: "short", day: "numeric", year: "numeric" };
  const short: Intl.DateTimeFormatOptions = { ...UTC_DAY, month: "short", day: "numeric" };
  if (summary.range === "all")
    return summary.since
      ? text.t("stats.since", { date: text.format.date(parseStatsDay(summary.since), full) })
      : text.t("stats.noActivity");
  const options = summary.from.slice(0, 4) === summary.to.slice(0, 4) ? short : full;
  return text.t("stats.rangeDates", {
    from: text.format.date(parseStatsDay(summary.from), options),
    to: text.format.date(parseStatsDay(summary.to), options),
  });
}

export function statsDuration(ms: number, text: StatsText): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1)
    return ms >= 1000
      ? text.t("stats.duration.seconds", { seconds: Math.round(ms / 1000) })
      : text.t("stats.duration.zero");
  if (minutes < 60) return text.t("stats.duration.minutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return text.t("stats.duration.hours", { hours, minutes: minutes % 60 });
  return text.t("stats.duration.days", { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function statsTokens(value: number, text: StatsText): string {
  return text.format.number(value, { notation: "compact", maximumFractionDigits: value >= 1000 ? 1 : 0 });
}

export function statsHour(hour: number, text: StatsText): string {
  return text.format.date(Date.UTC(2024, 0, 1, hour), { ...UTC_DAY, hour: "numeric" });
}

export function statsWeekday(day: number, text: StatsText, style: "long" | "narrow" = "long"): string {
  return text.format.date(Date.UTC(2024, 0, 7 + day), { ...UTC_DAY, weekday: style });
}

type StatsCountKey =
  | "stats.count.chats"
  | "stats.count.runs"
  | "stats.count.turns"
  | "stats.count.turnsAll"
  | "stats.count.builderRuns"
  | "stats.count.messages"
  | "stats.count.activeDays"
  | "stats.count.agents"
  | "stats.count.actions"
  | "stats.count.days";

export function statsCount(key: StatsCountKey, count: number, text: StatsText): string {
  return text.t(key, { count, amount: text.format.number(count) });
}

export function statsDayDetails(day: MarionStatsDay, text: StatsText): string[] {
  const parts = [statsCount("stats.count.messages", day.messages, text)];
  if (day.runs) parts.push(statsCount("stats.count.runs", day.runs, text));
  parts.push(text.t("stats.tokens", { amount: statsTokens(day.tokens, text) }));
  return parts;
}

export function statsLevel(value: number, max: number): number {
  return value === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((value / Math.max(1, max)) * 4)));
}

export function statsShares(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0) return values.map(() => 0);
  const exact = values.map((value) => (Math.max(0, value) / total) * 100);
  const shares = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  let missing = 100 - shares.reduce((sum, share) => sum + share, 0);
  for (const { index } of order) {
    if (missing <= 0) break;
    shares[index] = (shares[index] ?? 0) + 1;
    missing--;
  }
  return shares;
}

export interface StatsBarLayout {
  bar: number;
  gap: number;
  offset: number;
}

export function statsBarLayout(width: number, count: number, preferredGap = 3): StatsBarLayout | null {
  const room = Math.floor(width);
  if (count <= 0 || room <= 0) return null;
  const gap = room >= count * (preferredGap + 2) ? preferredGap : room >= count * 2 ? 1 : 0;
  const bar = Math.floor((room - gap * (count - 1)) / count);
  if (bar < 1) return null;
  return { bar, gap, offset: Math.floor((room - bar * count - gap * (count - 1)) / 2) };
}

export function statsBarIndex(x: number, width: number, count: number, layout: StatsBarLayout | null): number {
  if (count <= 0 || width <= 0) return -1;
  const pitch = layout ? layout.bar + layout.gap : width / count;
  const start = layout ? layout.offset : 0;
  return Math.min(count - 1, Math.max(0, Math.floor((x - start + (layout ? layout.gap / 2 : 0)) / pitch)));
}

const OLLAMA = "ollama";

function emptyProvider(provider: string): MarionStatsProvider {
  return {
    provider,
    runs: 0,
    chatTurns: 0,
    builderRuns: 0,
    completed: 0,
    failed: 0,
    stopped: 0,
    completionRate: null,
    tokens: { input: 0, output: 0, total: 0 },
    durationMs: 0,
  };
}

function addTokens(left: MarionStatsTokens, right: MarionStatsTokens): MarionStatsTokens {
  return { input: left.input + right.input, output: left.output + right.output, total: left.total + right.total };
}

function shownByProvider<T extends { provider: string }>(
  entries: readonly T[],
  rows: readonly ProviderVisibilityRow[] | undefined,
  merge: (into: T, from: T) => T,
): T[] {
  const merged = new Map<string, T>();
  for (const entry of entries) {
    const key = shownProviderKey(rows, entry.provider);
    const next = key === entry.provider ? entry : { ...entry, provider: key };
    const found = merged.get(key);
    merged.set(key, found ? merge(found, next) : next);
  }
  return [...merged.values()];
}

function mergeStatsProviders(left: MarionStatsProvider, right: MarionStatsProvider): MarionStatsProvider {
  const completed = left.completed + right.completed;
  const failed = left.failed + right.failed;
  const stopped = left.stopped + right.stopped;
  const finished = completed + failed + stopped;
  return {
    provider: left.provider,
    runs: left.runs + right.runs,
    chatTurns: left.chatTurns + right.chatTurns,
    builderRuns: left.builderRuns + right.builderRuns,
    completed,
    failed,
    stopped,
    completionRate: finished > 0 ? completed / finished : null,
    tokens: addTokens(left.tokens, right.tokens),
    durationMs: left.durationMs + right.durationMs,
  };
}

function mergeUse<T extends MarionStatsUse>(left: T, right: T): T {
  return {
    ...left,
    turns: left.turns + right.turns,
    tokens: addTokens(left.tokens, right.tokens),
    durationMs: left.durationMs + right.durationMs,
  };
}

function shownDays(
  days: readonly MarionStatsDay[],
  rows: readonly ProviderVisibilityRow[] | undefined,
): MarionStatsDay[] {
  return days.map((day) => ({
    ...day,
    providers: shownByProvider(day.providers, rows, (left, right) => ({
      provider: left.provider,
      tokens: left.tokens + right.tokens,
    })),
  }));
}

export function statsShownSummary(
  summary: MarionStatsSummary,
  rows: readonly ProviderVisibilityRow[] | undefined,
): MarionStatsSummary {
  return {
    ...summary,
    providers: shownByProvider(summary.providers, rows, mergeStatsProviders),
    models: summary.models.filter((model) => providerShown(rows, model.provider)),
    days: shownDays(summary.days, rows),
  };
}

export function statsShownAgentDetail(
  detail: MarionStatsAgentDetail,
  rows: readonly ProviderVisibilityRow[] | undefined,
): MarionStatsAgentDetail {
  return {
    ...detail,
    providers: shownByProvider(detail.providers, rows, mergeUse),
    models: detail.models.filter((model) => providerShown(rows, model.provider)),
    days: shownDays(detail.days, rows),
  };
}

export function statsProviderRows(
  providers: readonly MarionStatsProvider[],
  rows?: readonly ProviderVisibilityRow[],
): MarionStatsProvider[] {
  const shown = [...providers];
  if (!shown.some((provider) => provider.provider === OLLAMA) && providerShown(rows, OLLAMA))
    shown.push(emptyProvider(OLLAMA));
  return shown
    .map((provider, index) => ({ provider, index }))
    .sort(
      (a, b) =>
        b.provider.tokens.total - a.provider.tokens.total || b.provider.runs - a.provider.runs || a.index - b.index,
    )
    .map(({ provider }) => provider);
}

export type StatsBucket = "day" | "week" | "month";
export type StatsChartMode = "activity" | "share";
export const statsChartModes = ["activity", "share"] as const satisfies readonly StatsChartMode[];

export interface StatsColumn {
  from: string;
  to: string;
  day: MarionStatsDay;
}

const DAY_COLUMNS_MAX = 62;
const WEEK_COLUMNS_MAX = 60;

export function statsBucket(days: number): StatsBucket {
  if (days <= DAY_COLUMNS_MAX) return "day";
  return days <= WEEK_COLUMNS_MAX * 7 ? "week" : "month";
}

function bucketStart(date: string, bucket: StatsBucket): string {
  if (bucket === "day") return date;
  if (bucket === "month") return `${date.slice(0, 7)}-01`;
  const day = parseStatsDay(date);
  day.setUTCDate(day.getUTCDate() - day.getUTCDay());
  return day.toISOString().slice(0, 10);
}

function mergeProviders(into: MarionStatsDayProvider[], from: readonly MarionStatsDayProvider[]): void {
  for (const entry of from) {
    const found = into.find((candidate) => candidate.provider === entry.provider);
    if (found) found.tokens += entry.tokens;
    else into.push({ provider: entry.provider, tokens: entry.tokens });
  }
}

export function statsColumns(days: readonly MarionStatsDay[], bucket: StatsBucket): StatsColumn[] {
  if (bucket === "day") return days.map((day) => ({ from: day.date, to: day.date, day }));
  const columns: StatsColumn[] = [];
  for (const day of days) {
    const start = bucketStart(day.date, bucket);
    const last = columns.at(-1);
    if (last && last.day.date === start) {
      last.to = day.date;
      last.day.messages += day.messages;
      last.day.runs += day.runs;
      last.day.tokens += day.tokens;
      mergeProviders(last.day.providers, day.providers);
      continue;
    }
    const providers: MarionStatsDayProvider[] = [];
    mergeProviders(providers, day.providers);
    columns.push({
      from: day.date,
      to: day.date,
      day: { date: start, messages: day.messages, runs: day.runs, tokens: day.tokens, providers },
    });
  }
  return columns;
}

function statsProviderTokens(day: MarionStatsDay): number {
  return day.providers.reduce((sum, entry) => sum + Math.max(0, entry.tokens), 0);
}

export function statsProviderOrder(days: readonly MarionStatsDay[]): string[] {
  const totals = new Map<string, number>();
  for (const day of days)
    for (const entry of day.providers) totals.set(entry.provider, (totals.get(entry.provider) ?? 0) + entry.tokens);
  return [...totals.entries()]
    .filter(([, tokens]) => tokens > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([provider]) => provider);
}

export interface StatsSharePart {
  provider: string;
  tokens: number;
  share: number;
}

export function statsShareParts(day: MarionStatsDay, order: readonly string[]): StatsSharePart[] {
  const total = statsProviderTokens(day);
  if (total <= 0) return [];
  const tokensOf = (provider: string) =>
    day.providers.reduce((sum, entry) => (entry.provider === provider ? sum + Math.max(0, entry.tokens) : sum), 0);
  return order
    .map((provider) => ({ provider, tokens: tokensOf(provider) }))
    .filter((part) => part.tokens > 0)
    .map((part) => ({ ...part, share: part.tokens / total }));
}

export function statsSparkPath(values: readonly number[], width = 100, height = 24): { line: string; area: string } {
  if (!values.some((value) => value > 0)) return { line: "", area: "" };
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const points = values.map((value, index) => {
    const x = values.length > 1 ? index * step : width / 2;
    const y = height - (Math.max(0, value) / max) * (height - 2) - 1;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const line = `M${points.join(" L")}`;
  const first = values.length > 1 ? 0 : width / 2;
  const last = values.length > 1 ? width : width / 2;
  return { line, area: `${line} L${last},${height} L${first},${height} Z` };
}

export function statsSharesOf(values: readonly number[], total: number): number[] {
  const rest = Math.max(0, total - values.reduce((sum, value) => sum + Math.max(0, value), 0));
  return statsShares([...values, rest]).slice(0, values.length);
}

const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

export function statsNiceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 2;
  const scale = 10 ** Math.floor(Math.log10(value));
  const even = (candidate: number) => Number.isInteger(candidate / 2);
  const step = NICE_STEPS.map((candidate) => candidate * scale).find(
    (candidate) => candidate >= value && even(candidate),
  );
  return step ?? 10 * scale;
}
