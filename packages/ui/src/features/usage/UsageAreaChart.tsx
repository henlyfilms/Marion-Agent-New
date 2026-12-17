import {
  Area,
  AreaChart,
  CartesianGrid,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "@marion/ui/chart";
import { createMemo, For, Show } from "solid-js";
import { useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { providerSeriesColor } from "./provider-series-color";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageAxisCost, usageCompact, usageCost, usageNumber, usageProviderName } from "./usage-format";
import type { UsagePanelMetric, UsagePanelPoint } from "./usage-panel-model";

const CURSOR = { stroke: "var(--marion-border-strong)", strokeWidth: 1 };
const ALL_SERIES = "all";

function chartDay(value: string): Date | null {
  const day = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(day.getTime()) ? null : day;
}

function chartHour(value: string): Date | null {
  const hour = new Date(`${value}:00:00Z`);
  return Number.isNaN(hour.getTime()) ? null : hour;
}

export function UsageAreaChart(props: {
  points: readonly UsagePanelPoint[];
  providers: readonly string[];
  metric: UsagePanelMetric;
  resolution: "day" | "hour";
  bucket: "day" | "week" | "month";
  label: string;
}) {
  const text = useText();
  const { t, format } = text;
  const chart = createMemo(() => {
    const metric = props.metric;
    const amount = (point: UsagePanelPoint, provider: string) => {
      const value = point.values[provider];
      return value ? (metric === "cost" ? value.costUsd : value.tokens) : 0;
    };
    const series = props.providers.filter((provider) => props.points.some((point) => amount(point, provider) > 0));
    const rows = props.points.map((point) => {
      const row: Record<string, string | number> = { key: point.key };
      for (const provider of series) row[provider] = amount(point, provider);
      return row;
    });
    const top = Math.max(0, ...props.points.flatMap((point) => series.map((provider) => amount(point, provider))));
    return {
      rows,
      series,
      empty: top <= 0,
      formatValue: (value: number) =>
        metric === "cost" ? usageCost(value, text) : t("usage.tokensAmount", { tokens: usageNumber(value, text) }),
      formatAxis: (value: unknown) =>
        metric === "cost" ? usageAxisCost(Number(value), top, text) : usageCompact(Number(value), text),
    };
  });
  const formatTick = (value: unknown) => {
    const raw = String(value);
    if (props.resolution === "hour") {
      const hour = chartHour(raw);
      return hour ? format.date(hour, { hour: "numeric", timeZone: "UTC" }) : raw;
    }
    const day = chartDay(raw);
    if (!day) return raw;
    return props.bucket === "month"
      ? format.date(day, { month: "short", timeZone: "UTC" })
      : format.date(day, { month: "short", day: "numeric", timeZone: "UTC" });
  };
  const formatLabel = (value: string) => {
    if (props.resolution === "hour") {
      const hour = chartHour(value);
      return hour
        ? format.date(hour, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" })
        : value;
    }
    const day = chartDay(value);
    if (!day) return value;
    if (props.bucket === "month") return format.date(day, { month: "long", year: "numeric", timeZone: "UTC" });
    const date = format.date(day, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
    return props.bucket === "week" ? t("usage.chart.weekOf", { date }) : date;
  };
  const seriesInfo = (key: string) =>
    key === ALL_SERIES
      ? { name: t("usage.chart.allProviders") }
      : { name: usageProviderName(key), mark: <UsageProviderMark provider={key} /> };
  const color = (key: string) => (key === ALL_SERIES ? "var(--marion-accent)" : providerSeriesColor(key));
  return (
    <Show
      when={!chart().empty}
      fallback={
        <p class="ui-chart-empty usage-chart-empty" role="status">
          {t("usage.chart.empty")}
        </p>
      }
    >
      <ChartContainer
        label={props.metric === "cost" ? t("usage.chart.costDescription") : t("usage.chart.tokensDescription")}
      >
        <AreaChart
          data={chart().rows}
          margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
          accessibilityLayer
          role="img"
          aria-label={props.label}
        >
          <CartesianGrid vertical={false} stroke="var(--marion-border)" />
          <XAxis
            dataKey="key"
            tickLine={false}
            axisLine={false}
            minTickGap={24}
            tickMargin={10}
            stroke="var(--marion-text-muted)"
            tickFormatter={formatTick}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width="auto"
            tickCount={5}
            stroke="var(--marion-text-muted)"
            tickFormatter={chart().formatAxis}
          />
          <ChartTooltip
            cursor={CURSOR}
            content={(contentProps: TooltipContentProps) => (
              <ChartTooltipContent
                {...contentProps}
                formatValue={chart().formatValue}
                formatLabel={formatLabel}
                series={seriesInfo}
                total={chart().series.length > 1}
              />
            )}
          />
          <For each={chart().series}>
            {(provider) => (
              <Area
                type="monotone"
                dataKey={provider}
                stroke={color(provider)}
                strokeWidth={1.5}
                fill={color(provider)}
                fillOpacity={0.16}
                dot={false}
                activeDot={{ r: 3 }}
                isAnimationActive={!prefersReducedMotion()}
                animationDuration={400}
              />
            )}
          </For>
        </AreaChart>
      </ChartContainer>
    </Show>
  );
}
