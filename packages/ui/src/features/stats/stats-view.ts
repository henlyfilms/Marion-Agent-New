import type { MarionStatsDay, MarionStatsProvider, MarionStatsRange, MarionStatsSummary } from "@marion/contracts/ipc";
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

const OPENCODE = "opencode";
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

export function statsProviderShown(provider: string, tokens: number, runs: number): boolean {
  return provider !== OPENCODE || tokens + runs > 0;
}

export function statsProviderRows(providers: readonly MarionStatsProvider[]): MarionStatsProvider[] {
  const rows = providers.filter((provider) =>
    statsProviderShown(provider.provider, provider.tokens.total, provider.runs),
  );
  if (!rows.some((provider) => provider.provider === OLLAMA)) rows.push(emptyProvider(OLLAMA));
  return rows
    .map((provider, index) => ({ provider, index }))
    .sort(
      (a, b) =>
        b.provider.tokens.total - a.provider.tokens.total || b.provider.runs - a.provider.runs || a.index - b.index,
    )
    .map(({ provider }) => provider);
}
