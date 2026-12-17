import { ProviderLogo, resolveModelFamilyLogo } from "@marion/brand";
import {
  isAgentProvider,
  type LocalMemorySnapshot,
  type MarionStatsAgent,
  type MarionStatsDay,
  type MarionStatsRange,
  type MarionStatsSummary,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import type { ProviderVisibilityRow } from "@marion/contracts/provider-visibility";
import { Badge, Button, ChartNoAxesColumnIncreasing, Cpu, SlidingTabs } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { ContentFlow, ContentSwap } from "../../content-stage";
import type { AgentProfile } from "../../data";
import { RollingPrice } from "../../rolling-price";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { providerSeriesColor } from "../usage/provider-series-color";
import { UsageProviderMark } from "../usage/UsageProviderMark";
import { usageProviderName } from "../usage/usage-format";
import { StatsMemoryCard } from "./StatsMemoryCard";
import {
  parseStatsDay,
  type StatsBarLayout,
  type StatsBucket,
  type StatsChartMode,
  type StatsColumn,
  statsActivity,
  statsBarIndex,
  statsBarLayout,
  statsBucket,
  statsChartModes,
  statsColumns,
  statsCount,
  statsDayDetails,
  statsDuration,
  statsHeatmapLayout,
  statsHour,
  statsLevel,
  statsNiceMax,
  statsProviderOrder,
  statsProviderRows,
  statsShareParts,
  statsShares,
  statsSharesOf,
  statsShownSummary,
  statsSparkPath,
  statsTokens,
  statsWeekday,
} from "./stats-view";

export interface StatsDashboardProps {
  summary: MarionStatsSummary;
  agents: readonly AgentProfile[];
  onOpenAgent?: ((agent: MarionStatsAgent) => void) | undefined;
  onImport?: (() => void) | undefined;
  memory?: LocalMemorySnapshot | null | undefined;
  workloadSettings?: WorkloadSettings | null | undefined;
  savingWorkload?: boolean | undefined;
  onWorkloadSettingsChange?: ((settings: WorkloadSettings) => void) | undefined;
  providerVisibility?: readonly ProviderVisibilityRow[] | undefined;
}

const DAY_LONG: Intl.DateTimeFormatOptions = { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" };
const DAY_YEAR: Intl.DateTimeFormatOptions = { ...DAY_LONG, year: "numeric" };
const DAY_SHORT: Intl.DateTimeFormatOptions = { timeZone: "UTC", month: "short", day: "numeric" };
const DAY_SHORT_YEAR: Intl.DateTimeFormatOptions = { ...DAY_SHORT, year: "numeric" };
const MONTH_SHORT: Intl.DateTimeFormatOptions = { timeZone: "UTC", month: "short", year: "2-digit" };
const MONTH_LONG: Intl.DateTimeFormatOptions = { timeZone: "UTC", month: "long", year: "numeric" };
const HEAT_LEVELS = [0, 1, 2, 3, 4] as const;
const STREAK_DOTS = 14;
const AXIS_LABELS = 6;
const HEATMAP_MIN_DAYS = 84;
const HOUR_MARKS = [0, 6, 12, 18] as const;
const CHART_MODE_LABELS = {
  activity: "stats.daily.mode.activity",
  share: "stats.daily.mode.share",
} as const;

export type StatsSeriesColor = (provider: string) => string;

export function statsProviderName(provider: string, local: string): string {
  return provider === "local" ? local : usageProviderName(provider);
}

export function StatsOverview(props: { label: string; children: JSX.Element }) {
  return (
    <section class="stats-overview" aria-label={props.label}>
      {props.children}
    </section>
  );
}

export function StatsFigure(props: {
  label: string;
  value: JSX.Element;
  detail?: string | undefined;
  note?: string | undefined;
  children?: JSX.Element;
}) {
  return (
    <div class="stats-figure">
      <span class="stats-figure-label">{props.label}</span>
      <strong class="stats-figure-value">{props.value}</strong>
      <Show when={props.detail}>{(detail) => <small class="stats-figure-detail">{detail()}</small>}</Show>
      <Show when={props.note}>{(note) => <small class="stats-figure-detail">{note()}</small>}</Show>
      <span class="stats-figure-visual" aria-hidden="true">
        {props.children}
      </span>
    </div>
  );
}

export function StatsSpark(props: { values: readonly number[]; view: string }) {
  const path = createMemo(() => statsSparkPath(props.values));
  return (
    <ContentSwap class="stats-spark-stage" view={props.view}>
      <svg class="stats-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
        <path class="stats-spark-area" d={path().area} />
        <path class="stats-spark-line" d={path().line} />
      </svg>
    </ContentSwap>
  );
}

export function StatsDots(props: { days: readonly MarionStatsDay[]; active: (day: MarionStatsDay) => boolean }) {
  const recent = () => props.days.slice(-STREAK_DOTS);
  return (
    <span class="stats-dots" style={{ "--stats-dots": String(Math.max(1, recent().length)) }}>
      <For each={recent()} keyed={(day) => day.date}>
        {(day) => <i data-active={props.active(day()) ? "" : undefined} />}
      </For>
    </span>
  );
}

export function StatsRatio(props: { value: number | null }) {
  return (
    <span class="stats-ratio">
      <i style={{ "--stats-fill": String(props.value ?? 0) }} />
    </span>
  );
}

function axisValue(value: number, mode: StatsChartMode, text: ReturnType<typeof useText>): string {
  return mode === "share"
    ? text.format.percent(value)
    : text.format.number(value, { notation: "compact", maximumFractionDigits: 1 });
}

function columnDate(column: StatsColumn, bucket: StatsBucket, text: ReturnType<typeof useText>, long: boolean): string {
  if (bucket === "month") return text.format.date(parseStatsDay(column.from), long ? MONTH_LONG : MONTH_SHORT);
  if (bucket === "day" || column.from === column.to)
    return text.format.date(parseStatsDay(column.from), long ? DAY_LONG : DAY_SHORT);
  if (!long) return text.format.date(parseStatsDay(column.from), DAY_SHORT);
  return text.t("stats.rangeDates", {
    from: text.format.date(parseStatsDay(column.from), DAY_SHORT),
    to: text.format.date(parseStatsDay(column.to), DAY_SHORT_YEAR),
  });
}

function ColumnChart(props: {
  columns: readonly StatsColumn[];
  bucket: StatsBucket;
  mode: StatsChartMode;
  order: readonly string[];
  color: StatsSeriesColor;
  label: string;
}) {
  const text = useText();
  const { t } = text;
  const value = (column: StatsColumn) => statsActivity(column.day);
  const max = createMemo(() => statsNiceMax(Math.max(1, ...props.columns.map(value))));
  const step = () => (props.columns.length > 14 ? Math.ceil(props.columns.length / AXIS_LABELS) : 1);
  const [hoverKey, setHoverKey] = createSignal<string | null>(null);
  const hover = createMemo(() => {
    const key = hoverKey();
    return key === null ? null : (props.columns.find((column) => column.from === key) ?? null);
  });
  const [width, setWidth] = createSignal(0);
  const layout = createMemo<StatsBarLayout | null>(() => statsBarLayout(width(), props.columns.length));
  const parts = (column: StatsColumn) => statsShareParts(column.day, props.order);
  const filled = (column: StatsColumn) => (props.mode === "share" ? parts(column).length > 0 : value(column) > 0);
  let plot: HTMLDivElement | undefined;
  onSettled(() => {
    const element = plot;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  });
  const pitch = (): Record<string, string> => {
    const current = layout();
    return current
      ? {
          "--stats-bars": String(props.columns.length),
          "--stats-bar-width": `${current.bar}px`,
          "--stats-bar-gap": `${current.gap}px`,
          "--stats-bar-offset": `${current.offset}px`,
        }
      : { "--stats-bars": String(props.columns.length) };
  };
  const track = (event: PointerEvent) => {
    const element = plot;
    if (!element) return;
    const box = element.getBoundingClientRect();
    const column = props.columns[statsBarIndex(event.clientX - box.left, box.width, props.columns.length, layout())];
    const next = column && filled(column) ? column.from : null;
    if (next !== hoverKey()) setHoverKey(next);
  };
  const ticks = () =>
    props.columns.some(filled) ? (props.mode === "share" ? [1, 0.5, 0] : [max(), max() / 2, 0]) : [];
  return (
    <div class="stats-chart">
      <div class="stats-chart-frame">
        <span class="stats-chart-ticks" aria-hidden="true">
          <For each={ticks()} keyed={false}>
            {(tick, index) => (
              <span style={{ "--stats-tick": String(index / 2) }}>{axisValue(tick(), props.mode, text)}</span>
            )}
          </For>
        </span>
        <div class="stats-chart-body">
          <span class="stats-chart-grid" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <div
            ref={plot}
            class="stats-bars-plot"
            data-snapped={layout() ? "" : undefined}
            data-hovering={hover() ? "" : undefined}
            data-mode={props.mode}
            role="img"
            aria-label={props.label}
            style={pitch()}
            onPointerMove={track}
            onPointerLeave={() => setHoverKey(null)}
          >
            <For each={props.columns} keyed={(column) => column.from}>
              {(column, index) => (
                <span
                  class="stats-bar"
                  data-active={filled(column()) ? "" : undefined}
                  data-today={index() === props.columns.length - 1 ? "" : undefined}
                  data-hover={hover()?.from === column().from ? "" : undefined}
                >
                  <Show
                    when={props.mode === "share"}
                    fallback={
                      <span
                        class="stats-bar-fill"
                        style={{
                          "--stats-fill": String(value(column()) ? Math.max(0.04, value(column()) / max()) : 0),
                        }}
                      />
                    }
                  >
                    <span class="stats-bar-stack">
                      <For each={parts(column())} keyed={(part) => part.provider}>
                        {(part) => (
                          <i
                            style={{
                              "flex-grow": String(part().share),
                              "--stats-accent": props.color(part().provider),
                            }}
                          />
                        )}
                      </For>
                    </span>
                  </Show>
                </span>
              )}
            </For>
          </div>
          <div class="stats-bars-axis" data-snapped={layout() ? "" : undefined} aria-hidden="true" style={pitch()}>
            <For each={props.columns} keyed={(column) => column.from}>
              {(column, index) => (
                <span>
                  {(props.columns.length - 1 - index()) % step() === 0
                    ? columnDate(column(), props.bucket, text, false)
                    : ""}
                </span>
              )}
            </For>
          </div>
        </div>
      </div>
      <div class="stats-caption">
        <span class="stats-caption-text" aria-live="polite">
          <Show
            when={hover()}
            fallback={
              <Show when={props.mode === "share"} fallback={t("stats.heat.hint")}>
                <ul class="stats-legend" aria-label={t("stats.daily.legend")}>
                  <For each={props.order}>
                    {(provider) => (
                      <li class="stats-caption-part" style={{ "--stats-accent": props.color(provider) }}>
                        <i class="stats-swatch" aria-hidden="true" />
                        {statsProviderName(provider, t("stats.providers.local"))}
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            }
          >
            {(column) => (
              <>
                <strong>{columnDate(column(), props.bucket, text, true)}</strong>
                <Show
                  when={props.mode === "share"}
                  fallback={<span>{statsDayDetails(column().day, text).join(" · ")}</span>}
                >
                  <For each={parts(column())} keyed={(part) => part.provider}>
                    {(part) => (
                      <span class="stats-caption-part" style={{ "--stats-accent": props.color(part().provider) }}>
                        <i class="stats-swatch" aria-hidden="true" />
                        {t("stats.daily.sharePart", {
                          provider: statsProviderName(part().provider, t("stats.providers.local")),
                          percent: text.format.percent(part().share),
                        })}
                      </span>
                    )}
                  </For>
                </Show>
              </>
            )}
          </Show>
        </span>
      </div>
    </div>
  );
}

function StatsHeatmap(props: { days: readonly MarionStatsDay[] }) {
  const text = useText();
  const { t } = text;
  let scroller: HTMLDivElement | undefined;
  const [hoverDate, setHoverDate] = createSignal<string | null>(null);
  const hover = createMemo(() => {
    const date = hoverDate();
    return date === null ? null : (props.days.find((day) => day.date === date) ?? null);
  });
  const layout = createMemo(() => statsHeatmapLayout(props.days, text));
  const max = createMemo(() => props.days.reduce((best, day) => Math.max(best, statsActivity(day)), 1));
  createEffect(
    () => props.days.length,
    () => {
      if (scroller) scroller.scrollLeft = scroller.scrollWidth;
    },
  );
  return (
    <div class="stats-heat">
      <div
        ref={scroller}
        class="stats-heat-scroll"
        role="img"
        aria-label={t("stats.daily.label", { days: statsCount("stats.count.days", props.days.length, text) })}
      >
        <div class="stats-heat-months" aria-hidden="true" style={{ "--stats-weeks": String(layout().weeks) }}>
          <For each={layout().months}>
            {(month) => <span style={{ "grid-column": String(month.column + 1) }}>{month.label}</span>}
          </For>
        </div>
        <div
          class="stats-heat-grid"
          style={{ "--stats-weeks": String(layout().weeks) }}
          onPointerLeave={() => setHoverDate(null)}
        >
          <For each={layout().cells} keyed={false}>
            {(day) => (
              <Show when={day()} fallback={<span class="stats-cell" data-pad="" />}>
                {(cell) => (
                  <span
                    class="stats-cell"
                    data-level={statsLevel(statsActivity(cell()), max())}
                    data-hover={hover()?.date === cell().date ? "" : undefined}
                    onPointerEnter={() => setHoverDate(cell().date)}
                  />
                )}
              </Show>
            )}
          </For>
        </div>
      </div>
      <div class="stats-caption">
        <span class="stats-caption-text" aria-live="polite">
          <Show when={hover()} fallback={t("stats.heat.hint")}>
            {(day) => (
              <>
                <strong>{text.format.date(parseStatsDay(day().date), DAY_YEAR)}</strong>
                <span>{statsDayDetails(day(), text).join(" · ")}</span>
              </>
            )}
          </Show>
        </span>
        <span class="stats-heat-legend" aria-hidden="true">
          <span>{t("stats.heat.less")}</span>
          <For each={HEAT_LEVELS}>{(level) => <span class="stats-cell" data-level={level} />}</For>
          <span>{t("stats.heat.more")}</span>
        </span>
      </div>
    </div>
  );
}

export function StatsChartCard(props: {
  title: string;
  detail?: string | undefined;
  days: readonly MarionStatsDay[];
  range: MarionStatsRange;
  color: StatsSeriesColor;
}) {
  const text = useText();
  const { t } = text;
  const [mode, setMode] = createSignal<StatsChartMode>("activity");
  const providers = createMemo(() => statsProviderOrder(props.days));
  const shareReady = () => providers().length > 0;
  const shown = (): StatsChartMode => (shareReady() ? mode() : "activity");
  const bucket = createMemo<StatsBucket>(() =>
    shown() === "share" && props.range === "all" ? statsBucket(props.days.length) : "day",
  );
  const columns = createMemo(() => statsColumns(props.days, bucket()));
  const heatmap = () => shown() === "activity" && props.range === "all" && props.days.length > HEATMAP_MIN_DAYS;
  const days = () => statsCount("stats.count.days", props.days.length, text);
  return (
    <section class="stats-card" aria-label={props.title}>
      <header class="stats-card-head">
        <span class="stats-card-title">
          <h2>{props.title}</h2>
          <Show when={props.detail}>{(detail) => <span>{detail()}</span>}</Show>
        </span>
        <Show when={shareReady()}>
          <SlidingTabs.Root
            class="stats-tabs-root"
            value={shown()}
            onChange={(value) => {
              const next = statsChartModes.find((candidate) => candidate === value);
              if (next) setMode(next);
            }}
          >
            <SlidingTabs.List aria-label={t("stats.daily.mode.label")}>
              <For each={statsChartModes}>
                {(value) => <SlidingTabs.Trigger value={value}>{t(CHART_MODE_LABELS[value])}</SlidingTabs.Trigger>}
              </For>
            </SlidingTabs.List>
          </SlidingTabs.Root>
        </Show>
      </header>
      <ContentSwap class="stats-chart-stage" view={`${props.range}:${shown()}`}>
        <Switch>
          <Match when={heatmap()}>
            <StatsHeatmap days={props.days} />
          </Match>
          <Match when={true}>
            <ColumnChart
              columns={columns()}
              bucket={bucket()}
              mode={shown()}
              order={providers()}
              color={props.color}
              label={
                shown() === "share"
                  ? t("stats.daily.shareLabel", { days: days() })
                  : t("stats.daily.label", { days: days() })
              }
            />
          </Match>
        </Switch>
      </ContentSwap>
    </section>
  );
}

export interface StatsShareRow {
  key: string;
  accent: string;
  mark?: string | undefined;
  name: string;
  note?: string | undefined;
  cells: readonly string[];
  value: number;
  valueText: string;
  share: number;
}

export function StatsShareTable(props: {
  label: string;
  head: string;
  columns: readonly string[];
  valueHead: string;
  rows: readonly StatsShareRow[];
  empty: string;
  renderMark?: ((mark: string) => JSX.Element) | undefined;
}) {
  const text = useText();
  const { t } = text;
  const max = createMemo(() => Math.max(1, ...props.rows.map((row) => row.value)));
  return (
    <Show when={props.rows.length > 0} fallback={<p class="stats-card-empty">{props.empty}</p>}>
      <table class="stats-table" aria-label={props.label}>
        <thead>
          <tr>
            <th scope="col" class="stats-table-key">
              {props.head}
            </th>
            <For each={props.columns}>
              {(column) => (
                <th scope="col" data-optional="">
                  {column}
                </th>
              )}
            </For>
            <th scope="col" class="stats-table-bar-head">
              {props.valueHead}
            </th>
            <th scope="col">{t("stats.table.share")}</th>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows} keyed={(row) => row.key}>
            {(row) => {
              const mark = createMemo(() => row().mark);
              return (
                <tr style={{ "--stats-accent": row().accent }}>
                  <th scope="row">
                    <span class="stats-key">
                      <i class="stats-swatch" aria-hidden="true" />
                      <Show when={props.renderMark ? mark() : undefined}>
                        {(id) => (
                          <span class="stats-key-mark" aria-hidden="true">
                            {props.renderMark?.(id())}
                          </span>
                        )}
                      </Show>
                      <span class="stats-key-name">{row().name}</span>
                      <Show when={row().note}>{(note) => <small>{note()}</small>}</Show>
                    </span>
                  </th>
                  <For each={row().cells} keyed={false}>
                    {(cell) => <td data-optional="">{cell()}</td>}
                  </For>
                  <td class="stats-table-bar">
                    <span class="stats-inline">
                      <span class="stats-inline-track" aria-hidden="true">
                        <i style={{ "--stats-fill": String(row().value / max()) }} />
                      </span>
                      <span class="stats-inline-value">{row().valueText}</span>
                    </span>
                  </td>
                  <td class="stats-table-share">{text.format.percent(row().share / 100)}</td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
    </Show>
  );
}

export interface StatsTab {
  value: string;
  label: string;
}

export function StatsTabbedCard(props: {
  title: string;
  detail?: string | undefined;
  tabsLabel: string;
  tabs: readonly StatsTab[];
  children: (tab: () => string) => JSX.Element;
}) {
  const [tab, setTab] = createSignal<string | null>(null);
  const current = () => {
    const chosen = tab();
    return props.tabs.some((candidate) => candidate.value === chosen) && chosen !== null
      ? chosen
      : (props.tabs[0]?.value ?? "");
  };
  return (
    <section class="stats-card" aria-label={props.title}>
      <header class="stats-card-head">
        <span class="stats-card-title">
          <h2>{props.title}</h2>
          <Show when={props.detail}>{(detail) => <span>{detail()}</span>}</Show>
        </span>
        <Show when={props.tabs.length > 1}>
          <SlidingTabs.Root class="stats-tabs-root" value={current()} onChange={(value) => setTab(value)}>
            <SlidingTabs.List aria-label={props.tabsLabel}>
              <For each={props.tabs} keyed={(entry) => entry.value}>
                {(entry) => <SlidingTabs.Trigger value={entry().value}>{entry().label}</SlidingTabs.Trigger>}
              </For>
            </SlidingTabs.List>
          </SlidingTabs.Root>
        </Show>
      </header>
      {props.children(current)}
    </section>
  );
}

export function StatsProviderMark(props: { provider: string }) {
  return (
    <Show when={isAgentProvider(props.provider)} fallback={<Cpu />}>
      <UsageProviderMark provider={props.provider} />
    </Show>
  );
}

export function statsModelId(provider: string, model: string): string {
  return `${provider}\n${model}`;
}

export function StatsModelIdMark(props: { id: string }) {
  const parts = () => props.id.split("\n");
  return <StatsModelMark provider={parts()[0] ?? ""} model={parts().slice(1).join("\n")} />;
}

function StatsModelMark(props: { model: string; provider: string }) {
  return (
    <Show when={resolveModelFamilyLogo(props.model, props.provider)} fallback={<Cpu />}>
      {(family) => <ProviderLogo provider={family()} />}
    </Show>
  );
}

export function StatsRhythmCard(props: {
  weekdayCounts: readonly number[];
  hourCounts: readonly number[];
  busiest: { day: number; count: number } | null;
  peak: { hour: number; count: number } | null;
}) {
  const text = useText();
  const { t, format } = text;
  const maxWeekday = createMemo(() => Math.max(1, ...props.weekdayCounts));
  const maxHour = createMemo(() => Math.max(1, ...props.hourCounts));
  return (
    <section class="stats-card stats-rhythm" aria-label={t("stats.highlights.title")}>
      <header class="stats-card-head">
        <span class="stats-card-title">
          <h2>{t("stats.highlights.title")}</h2>
          <span>{t("stats.highlights.detail")}</span>
        </span>
      </header>
      <div class="stats-rhythm-block">
        <StatsFigure
          label={t("stats.highlights.busiestDay")}
          value={props.busiest ? statsWeekday(props.busiest.day, text) : t("stats.none")}
          detail={props.busiest ? statsCount("stats.count.actions", props.busiest.count, text) : undefined}
        />
        <div
          class="stats-week"
          role="img"
          aria-label={t("stats.highlights.week", {
            days: format.list(
              props.weekdayCounts.map((count, day) =>
                t("stats.highlights.weekDay", { day: statsWeekday(day, text), count: format.number(count) }),
              ),
            ),
          })}
        >
          <For each={props.weekdayCounts} keyed={false}>
            {(count, day) => (
              <span class="stats-week-day" data-top={props.busiest?.day === day ? "" : undefined}>
                <span class="stats-week-track">
                  <i style={{ "--stats-fill": String(count() ? Math.max(0.06, count() / maxWeekday()) : 0) }} />
                </span>
                <b>{statsWeekday(day, text, "narrow")}</b>
              </span>
            )}
          </For>
        </div>
      </div>
      <div class="stats-rhythm-block">
        <StatsFigure
          label={t("stats.highlights.peakHour")}
          value={props.peak ? statsHour(props.peak.hour, text) : t("stats.none")}
          detail={props.peak ? statsCount("stats.count.actions", props.peak.count, text) : undefined}
        />
        <div
          class="stats-hours"
          role="img"
          aria-label={t("stats.highlights.hours", {
            hours: format.list(
              props.hourCounts.map((count, hour) =>
                t("stats.highlights.weekDay", { day: statsHour(hour, text), count: format.number(count) }),
              ),
            ),
          })}
        >
          <span class="stats-hours-bars">
            <For each={props.hourCounts} keyed={false}>
              {(count, hour) => (
                <i
                  data-top={props.peak?.hour === hour ? "" : undefined}
                  style={{ "--stats-fill": String(count() ? Math.max(0.06, count() / maxHour()) : 0) }}
                />
              )}
            </For>
          </span>
          <span class="stats-hours-axis" aria-hidden="true">
            <For each={HOUR_MARKS}>
              {(hour) => <span style={{ "--stats-hour": String(hour) }}>{statsHour(hour, text)}</span>}
            </For>
          </span>
        </div>
      </div>
    </section>
  );
}

export function StatsAvatar(props: { agent: MarionStatsAgent; live: AgentProfile | undefined }) {
  return (
    <Show
      when={props.live}
      fallback={
        <AgentAvatar
          class="stats-avatar"
          seed={props.agent.key}
          color={props.agent.avatar?.color ?? null}
          berry={{
            shape: props.agent.avatar?.shape ?? "marionberry",
            glow: props.agent.avatar?.glow ?? true,
            stemColor: props.agent.avatar?.stemColor ?? null,
          }}
        />
      }
    >
      {(live) => <AgentAvatar class="stats-avatar" agent={live()} />}
    </Show>
  );
}

function AgentRow(props: {
  agent: MarionStatsAgent;
  live: AgentProfile | undefined;
  max: number;
  share: number;
  index: number;
  onOpen: (() => void) | undefined;
}) {
  const text = useText();
  const { t, format } = text;
  const work = () => props.agent.totalMessages + props.agent.runs;
  const name = () => props.live?.name ?? props.agent.name;
  const label = () =>
    t("stats.agents.row", {
      name: name(),
      chats: statsCount("stats.count.chats", props.agent.chats, text),
      messages: format.number(props.agent.messages),
      runs: statsCount("stats.count.runs", props.agent.runs, text),
      tokens: t("stats.tokens", { amount: statsTokens(props.agent.tokens.total, text) }),
    });
  return (
    <tr data-open={props.onOpen ? "" : undefined}>
      <td class="stats-table-rank">{format.number(props.index + 1)}</td>
      <th scope="row">
        <span class="stats-agent">
          <StatsAvatar agent={props.agent} live={props.live} />
          <span class="stats-agent-name">
            <Show when={props.onOpen} fallback={<strong>{name()}</strong>}>
              {(open) => (
                <Button
                  variant="ghost"
                  type="button"
                  class="stats-row-link"
                  aria-label={label()}
                  onClick={() => open()()}
                >
                  <span class="stats-row-link-text">{name()}</span>
                </Button>
              )}
            </Show>
            <Show when={props.live?.title || props.agent.label}>{(title) => <small>{title()}</small>}</Show>
          </span>
          <Show when={props.agent.imported}>
            <Badge variant="secondary" class="stats-agent-badge">
              {t("stats.agents.imported")}
            </Badge>
          </Show>
        </span>
      </th>
      <td class="stats-table-bar">
        <span class="stats-inline">
          <span class="stats-inline-track" aria-hidden="true">
            <i style={{ "--stats-fill": String(props.max ? work() / props.max : 0) }} />
          </span>
          <span class="stats-inline-value">
            {format.number(work())}
            <small>{format.percent(props.share / 100)}</small>
          </span>
        </span>
      </td>
      <td data-optional="">{format.number(props.agent.chats)}</td>
      <td data-optional="">{format.number(props.agent.messages)}</td>
      <td data-optional="">{format.number(props.agent.runs)}</td>
      <td>{statsTokens(props.agent.tokens.total, text)}</td>
      <td class="stats-table-when" data-optional="">
        {props.agent.lastActiveAt === null
          ? t("stats.none")
          : format.date(props.agent.lastActiveAt, { month: "short", day: "numeric" })}
      </td>
    </tr>
  );
}

export function StatsDashboard(props: StatsDashboardProps) {
  const text = useText();
  const { t, format } = text;
  const summary = createMemo(() => statsShownSummary(props.summary, props.providerVisibility));
  const liveAgent = (agentId: string | null) =>
    agentId === null ? undefined : props.agents.find((agent) => agent.id === agentId);
  const work = (agent: MarionStatsAgent) => agent.totalMessages + agent.runs;
  const maxWork = createMemo(() => Math.max(1, ...summary().agents.map(work)));
  const agentShares = createMemo(() => statsShares(summary().agents.map(work)));
  const providers = createMemo(() => statsProviderRows(summary().providers, props.providerVisibility));
  const providerShares = createMemo(() => statsShares(providers().map((provider) => provider.tokens.total)));
  const providerTotal = createMemo(() => providers().reduce((sum, provider) => sum + provider.tokens.total, 0));
  const models = createMemo(() => summary().models);
  const modelShares = createMemo(() =>
    statsSharesOf(
      models().map((model) => model.tokens.total),
      providerTotal(),
    ),
  );
  const providerRows = createMemo<StatsShareRow[]>(() =>
    providers().map((provider, index) => ({
      key: provider.provider,
      accent: providerSeriesColor(provider.provider),
      mark: provider.provider,
      name: statsProviderName(provider.provider, t("stats.providers.local")),
      cells: [
        format.number(provider.chatTurns),
        format.number(provider.builderRuns),
        provider.completionRate === null ? t("stats.none") : format.percent(provider.completionRate),
      ],
      value: provider.tokens.total,
      valueText: statsTokens(provider.tokens.total, text),
      share: providerShares()[index] ?? 0,
    })),
  );
  const modelRows = createMemo<StatsShareRow[]>(() =>
    models().map((model, index) => ({
      key: statsModelId(model.provider, model.model),
      accent: providerSeriesColor(model.provider),
      mark: statsModelId(model.provider, model.model),
      name: model.label || model.model || t("stats.models.unknown"),
      cells: [format.number(model.runs)],
      value: model.tokens.total,
      valueText: statsTokens(model.tokens.total, text),
      share: modelShares()[index] ?? 0,
    })),
  );
  const sparkColumns = createMemo(() => statsColumns(summary().days, statsBucket(summary().days.length)));
  const empty = () => summary().totals.totalMessages === 0 && summary().totals.runs === 0;
  const streakDetail = () => {
    const streak = summary().streak;
    if (streak.current === 0)
      return streak.longest ? t("stats.kpi.streakAgain", { best: streak.longest }) : t("stats.kpi.streakNone");
    return streak.activeToday
      ? t("stats.kpi.streakActive", { best: streak.longest })
      : t("stats.kpi.streakKeep", { best: streak.longest });
  };
  const tokens = (value: number) => statsTokens(value, text);
  const tokenDetail = () => {
    const totals = summary().totals;
    const spend = totals.spend;
    if (!spend)
      return t("stats.kpi.tokensDetail", { input: tokens(totals.tokens.input), output: tokens(totals.tokens.output) });
    const cached = Math.min(spend.cachedTokens, totals.tokens.total);
    return t("stats.kpi.tokensCache", { cached: tokens(cached), uncached: tokens(totals.tokens.total - cached) });
  };
  const spendNote = () => {
    const spend = summary().totals.spend;
    return spend
      ? t("stats.kpi.spend", {
          api: format.currencyUsd(spend.apiCostUsd),
          subscription: format.currencyUsd(spend.subscriptionValueUsd),
        })
      : undefined;
  };
  const openAgent = (agent: MarionStatsAgent) => {
    const open = props.onOpenAgent;
    return open ? () => open(agent) : undefined;
  };
  const maxFolderRuns = createMemo(() => Math.max(1, ...summary().insights.topFolders.map((folder) => folder.runs)));
  return (
    <ContentFlow class="stats-content">
      <StatsOverview label={t("stats.overview.label")}>
        <StatsFigure
          label={t("stats.kpi.tokens")}
          value={<RollingPrice class="stats-figure-number" value={summary().totals.tokens.total} format={tokens} />}
          detail={tokenDetail()}
          note={spendNote()}
        >
          <StatsSpark view={summary().range} values={sparkColumns().map((column) => column.day.tokens)} />
        </StatsFigure>
        <StatsFigure
          label={t("stats.kpi.messages")}
          value={
            <RollingPrice class="stats-figure-number" value={summary().totals.userMessages} format={format.number} />
          }
          detail={t("stats.kpi.messagesDetail", {
            chats: statsCount("stats.count.chats", summary().totals.chats, text),
            total: format.number(summary().totals.totalMessages),
          })}
        >
          <StatsSpark view={summary().range} values={sparkColumns().map((column) => column.day.messages)} />
        </StatsFigure>
        <StatsFigure
          label={t("stats.kpi.streak")}
          value={
            <>
              <RollingPrice class="stats-figure-number" value={summary().streak.current} format={format.number} />
              <small>{t("stats.unit.days", { count: summary().streak.current })}</small>
            </>
          }
          detail={streakDetail()}
        >
          <StatsDots days={summary().days} active={(day) => statsActivity(day) > 0} />
        </StatsFigure>
        <StatsFigure
          label={t("stats.highlights.success")}
          value={
            summary().insights.agentSuccessRate === null
              ? t("stats.none")
              : format.percent(summary().insights.agentSuccessRate ?? 0)
          }
          detail={
            summary().totals.runs
              ? t("stats.highlights.successDetail", {
                  completed: format.number(summary().totals.completedRuns),
                  runs: format.number(summary().totals.runs),
                })
              : t("stats.highlights.successNone")
          }
        >
          <StatsRatio value={summary().insights.agentSuccessRate} />
        </StatsFigure>
      </StatsOverview>

      <Show when={empty()}>
        <div class="stats-empty">
          <ChartNoAxesColumnIncreasing aria-hidden="true" />
          <strong>{t("stats.empty.title")}</strong>
          <span>{t("stats.empty.description")}</span>
          <Show when={props.onImport}>
            {(onImport) => (
              <Button variant="outline" size="sm" type="button" onClick={() => onImport()()}>
                {t("stats.empty.import")}
              </Button>
            )}
          </Show>
        </div>
      </Show>

      <StatsChartCard
        title={t("stats.daily.title")}
        detail={t("stats.daily.detail", {
          days: statsCount("stats.count.activeDays", summary().totals.activeDays, text),
          average: format.number(summary().insights.avgMessagesPerActiveDay),
        })}
        days={summary().days}
        range={summary().range}
        color={providerSeriesColor}
      />

      <StatsTabbedCard
        title={t("stats.providers.title")}
        detail={t("stats.providers.detail")}
        tabsLabel={t("stats.providers.tabs")}
        tabs={[
          { value: "providers", label: t("stats.providers.tab.providers") },
          ...(models().length > 0 ? [{ value: "models", label: t("stats.providers.tab.models") }] : []),
        ]}
      >
        {(tab) => (
          <ContentSwap view={tab()}>
            <Switch>
              <Match when={tab() === "models"}>
                <StatsShareTable
                  label={t("stats.providers.tab.models")}
                  head={t("stats.table.model")}
                  columns={[t("stats.table.runs")]}
                  valueHead={t("stats.table.tokens")}
                  empty={t("stats.providers.empty")}
                  rows={modelRows()}
                  renderMark={(id) => <StatsModelIdMark id={id} />}
                />
              </Match>
              <Match when={true}>
                <StatsShareTable
                  label={t("stats.providers.tab.providers")}
                  head={t("stats.table.provider")}
                  columns={[t("stats.table.chatTurns"), t("stats.table.builderRuns"), t("stats.table.done")]}
                  valueHead={t("stats.table.tokens")}
                  empty={t("stats.providers.empty")}
                  rows={providerRows()}
                  renderMark={(id) => <StatsProviderMark provider={id} />}
                />
              </Match>
            </Switch>
          </ContentSwap>
        )}
      </StatsTabbedCard>

      <section class="stats-card" aria-label={t("stats.agents.title")}>
        <header class="stats-card-head">
          <span class="stats-card-title">
            <h2>{t("stats.agents.title")}</h2>
            <span>
              {t("stats.agents.detail", {
                agents: statsCount("stats.count.agents", summary().agents.length, text),
                runs: statsCount("stats.count.runs", summary().totals.runs, text),
                time: statsDuration(summary().totals.agentTimeMs, text),
              })}
            </span>
          </span>
        </header>
        <Show when={summary().agents.length > 0} fallback={<p class="stats-card-empty">{t("stats.agents.empty")}</p>}>
          <table class="stats-table stats-agents" aria-label={t("stats.agents.title")}>
            <thead>
              <tr>
                <th scope="col" class="stats-table-rank">
                  {t("stats.table.rank")}
                </th>
                <th scope="col" class="stats-table-key">
                  {t("stats.table.agent")}
                </th>
                <th scope="col" class="stats-table-bar-head">
                  {t("stats.table.activity")}
                </th>
                <th scope="col" data-optional="">
                  {t("stats.table.chats")}
                </th>
                <th scope="col" data-optional="">
                  {t("stats.table.sent")}
                </th>
                <th scope="col" data-optional="">
                  {t("stats.table.runs")}
                </th>
                <th scope="col">{t("stats.table.tokens")}</th>
                <th scope="col" data-optional="">
                  {t("stats.table.last")}
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={summary().agents} keyed={(agent) => agent.key}>
                {(agent, index) => (
                  <AgentRow
                    agent={agent()}
                    live={liveAgent(agent().agentId)}
                    max={maxWork()}
                    share={agentShares()[index()] ?? 0}
                    index={index()}
                    onOpen={openAgent(agent())}
                  />
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </section>

      <div class="stats-split">
        <StatsRhythmCard
          weekdayCounts={summary().insights.weekdayCounts}
          hourCounts={summary().insights.hourCounts}
          busiest={summary().insights.busiestWeekday}
          peak={summary().insights.peakHour}
        />
        <section class="stats-card" aria-label={t("stats.highlights.folders")}>
          <header class="stats-card-head">
            <span class="stats-card-title">
              <h2>{t("stats.highlights.folders")}</h2>
              <span>{t("stats.highlights.foldersDetail")}</span>
            </span>
          </header>
          <Show
            when={summary().insights.topFolders.length > 0}
            fallback={<p class="stats-card-empty">{t("stats.highlights.foldersEmpty")}</p>}
          >
            <ul class="stats-folders">
              <For each={summary().insights.topFolders} keyed={(folder) => folder.path}>
                {(folder) => (
                  <li title={folder().path}>
                    <span class="stats-folder-top">
                      <span class="stats-folder-name">{folder().name}</span>
                      <small>
                        {t("stats.highlights.folderRow", {
                          runs: statsCount("stats.count.runs", folder().runs, text),
                          tokens: t("stats.tokens", { amount: tokens(folder().tokens) }),
                        })}
                      </small>
                    </span>
                    <span class="stats-inline-track" aria-hidden="true">
                      <i style={{ "--stats-fill": String(folder().runs / maxFolderRuns()) }} />
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </div>

      <Show when={props.memory !== undefined || props.workloadSettings !== undefined}>
        <StatsMemoryCard
          memory={props.memory ?? null}
          settings={props.workloadSettings ?? null}
          saving={props.savingWorkload}
          onSettingsChange={props.onWorkloadSettingsChange}
        />
      </Show>
    </ContentFlow>
  );
}
