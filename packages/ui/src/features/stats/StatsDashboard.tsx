import { ProviderLogo, resolveModelFamilyLogo } from "@marion/brand";
import {
  isAgentProvider,
  type LocalMemorySnapshot,
  type MarionStatsAgent,
  type MarionStatsDay,
  type MarionStatsModel,
  type MarionStatsProvider,
  type MarionStatsSummary,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Badge, Button, ChartNoAxesColumnIncreasing, Cpu, FolderOpen, Trophy } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { AgentProfile } from "../../data";
import { RollingPrice } from "../../rolling-price";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { UsageProviderMark } from "../usage/UsageProviderMark";
import { usageProviderName, usageSeriesColor } from "../usage/usage-format";
import { MessagesEmblem, StreakEmblem, TokensEmblem } from "./StatsEmblems";
import { StatsMemoryCard } from "./StatsMemoryCard";
import {
  parseStatsDay,
  type StatsBarLayout,
  statsActivity,
  statsBarIndex,
  statsBarLayout,
  statsCount,
  statsDayDetails,
  statsDuration,
  statsHeatmapLayout,
  statsHour,
  statsLevel,
  statsProviderRows,
  statsShares,
  statsTokens,
  statsWeekday,
} from "./stats-view";

export interface StatsDashboardProps {
  summary: MarionStatsSummary;
  agents: readonly AgentProfile[];
  refreshing: boolean;
  onOpenAgent?: ((agent: MarionStatsAgent) => void) | undefined;
  showOpenCode?: boolean | undefined;
  onImport?: (() => void) | undefined;
  memory?: LocalMemorySnapshot | null | undefined;
  workloadSettings?: WorkloadSettings | null | undefined;
  savingWorkload?: boolean | undefined;
  onWorkloadSettingsChange?: ((settings: WorkloadSettings) => void) | undefined;
}

const DAY_LONG: Intl.DateTimeFormatOptions = { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" };
const DAY_YEAR: Intl.DateTimeFormatOptions = { ...DAY_LONG, year: "numeric" };
const DAY_SHORT: Intl.DateTimeFormatOptions = { timeZone: "UTC", month: "short", day: "numeric" };
const HEAT_LEVELS = [0, 1, 2, 3, 4] as const;
const RISE_LIMIT = 8;

function Kpi(props: {
  icon: JSX.Element;
  label: string;
  value: JSX.Element;
  detail: string;
  tone?: "flame" | undefined;
  order: number;
  children?: JSX.Element;
}) {
  return (
    <section
      class="stats-kpi stats-rise"
      data-tone={props.tone}
      aria-label={props.label}
      style={{ "--stats-order": String(props.order) }}
    >
      <span class="stats-kpi-badge" aria-hidden="true">
        {props.icon}
      </span>
      <div class="stats-kpi-copy">
        <span class="stats-kpi-label">{props.label}</span>
        <strong class="stats-kpi-value">{props.value}</strong>
        <small class="stats-kpi-detail">{props.detail}</small>
      </div>
      {props.children}
    </section>
  );
}

export function StatsBarChart(props: { days: readonly MarionStatsDay[] }) {
  const text = useText();
  const { t, format } = text;
  const max = createMemo(() => Math.max(1, ...props.days.map(statsActivity)));
  const step = () => (props.days.length > 14 ? 5 : 1);
  const [hover, setHover] = createSignal<MarionStatsDay | null>(null);
  const [width, setWidth] = createSignal(0);
  const layout = createMemo<StatsBarLayout | null>(() => statsBarLayout(width(), props.days.length));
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
          "--stats-bars": String(props.days.length),
          "--stats-bar-width": `${current.bar}px`,
          "--stats-bar-gap": `${current.gap}px`,
          "--stats-bar-offset": `${current.offset}px`,
        }
      : { "--stats-bars": String(props.days.length) };
  };
  const track = (event: PointerEvent) => {
    const element = plot;
    if (!element) return;
    const box = element.getBoundingClientRect();
    const day = props.days[statsBarIndex(event.clientX - box.left, box.width, props.days.length, layout())];
    const next = day && statsActivity(day) > 0 ? day : null;
    if (next?.date !== hover()?.date) setHover(next);
  };
  return (
    <div class="stats-bars">
      <div
        ref={plot}
        class="stats-bars-plot"
        data-snapped={layout() ? "" : undefined}
        role="img"
        aria-label={t("stats.daily.label", { days: statsCount("stats.count.days", props.days.length, text) })}
        style={pitch()}
        onPointerMove={track}
        onPointerLeave={() => setHover(null)}
      >
        <For each={props.days} keyed={(day) => day.date}>
          {(day, index) => (
            <span
              class="stats-bar"
              data-active={statsActivity(day()) > 0 ? "" : undefined}
              data-today={index() === props.days.length - 1 ? "" : undefined}
              data-hover={hover()?.date === day().date ? "" : undefined}
            >
              <span
                class="stats-bar-fill"
                style={{
                  "--stats-fill": String(statsActivity(day()) ? Math.max(0.06, statsActivity(day()) / max()) : 0),
                }}
              />
            </span>
          )}
        </For>
      </div>
      <div class="stats-bars-axis" data-snapped={layout() ? "" : undefined} aria-hidden="true" style={pitch()}>
        <For each={props.days} keyed={(day) => day.date}>
          {(day, index) => (
            <span>
              {(props.days.length - 1 - index()) % step() === 0
                ? format.date(parseStatsDay(day().date), DAY_SHORT)
                : ""}
            </span>
          )}
        </For>
      </div>
      <DayCaption day={hover()} options={DAY_LONG} />
    </div>
  );
}

function DayCaption(props: {
  day: MarionStatsDay | null;
  options: Intl.DateTimeFormatOptions;
  children?: JSX.Element;
}) {
  const text = useText();
  return (
    <div class="stats-caption">
      <span class="stats-caption-text" aria-live="polite">
        <Show when={props.day} fallback={text.t("stats.heat.hint")}>
          {(day) => (
            <>
              <strong>{text.format.date(parseStatsDay(day().date), props.options)}</strong>
              <span>{statsDayDetails(day(), text).join(" · ")}</span>
            </>
          )}
        </Show>
      </span>
      {props.children}
    </div>
  );
}

export function StatsHeatmap(props: { days: readonly MarionStatsDay[] }) {
  const text = useText();
  const { t } = text;
  let scroller: HTMLDivElement | undefined;
  const [hover, setHover] = createSignal<MarionStatsDay | null>(null);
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
          onPointerLeave={() => setHover(null)}
        >
          <For each={layout().cells} keyed={false}>
            {(day, index) => (
              <Show when={day()} fallback={<span class="stats-cell" data-pad="" />}>
                {(cell) => (
                  <span
                    class="stats-cell"
                    data-level={statsLevel(statsActivity(cell()), max())}
                    data-hover={hover()?.date === cell().date ? "" : undefined}
                    style={{ "--stats-order": String(Math.floor(index / 7)) }}
                    onPointerEnter={() => setHover(cell())}
                  />
                )}
              </Show>
            )}
          </For>
        </div>
      </div>
      <DayCaption day={hover()} options={DAY_YEAR}>
        <span class="stats-heat-legend" aria-hidden="true">
          <span>{t("stats.heat.less")}</span>
          <For each={HEAT_LEVELS}>{(level) => <span class="stats-cell" data-level={level} />}</For>
          <span>{t("stats.heat.more")}</span>
        </span>
      </DayCaption>
    </div>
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
  index: number;
  onOpen: (() => void) | undefined;
}) {
  const text = useText();
  const { t, format } = text;
  const work = () => props.agent.totalMessages + props.agent.runs;
  const label = () =>
    t("stats.agents.row", {
      name: props.live?.name ?? props.agent.name,
      chats: statsCount("stats.count.chats", props.agent.chats, text),
      messages: format.number(props.agent.messages),
      runs: statsCount("stats.count.runs", props.agent.runs, text),
      tokens: t("stats.tokens", { amount: statsTokens(props.agent.tokens.total, text) }),
    });
  const content = () => (
    <>
      <span class="stats-agent-rank">{props.index + 1}</span>
      <StatsAvatar agent={props.agent} live={props.live} />
      <span class="stats-agent-main">
        <span class="stats-agent-name">
          <strong>{props.live?.name ?? props.agent.name}</strong>
          <Show when={props.live?.title || props.agent.label}>{(title) => <small>{title()}</small>}</Show>
          <Show when={props.agent.imported}>
            <Badge variant="outline" class="stats-agent-badge">
              {t("stats.agents.imported")}
            </Badge>
          </Show>
        </span>
        <span class="stats-meter" aria-hidden="true">
          <span style={{ "--stats-fill": String(props.max ? work() / props.max : 0) }} />
        </span>
      </span>
      <span class="stats-agent-figures" aria-hidden="true">
        <span>
          <b>{format.number(props.agent.chats)}</b>
          <small>{t("stats.agents.chats", { count: props.agent.chats })}</small>
        </span>
        <span>
          <b>{format.number(props.agent.messages)}</b>
          <small>{t("stats.agents.sent")}</small>
        </span>
        <span>
          <b>{format.number(props.agent.runs)}</b>
          <small>{t("stats.agents.runs", { count: props.agent.runs })}</small>
        </span>
        <span>
          <b>{statsTokens(props.agent.tokens.total, text)}</b>
          <small>{t("stats.agents.tokens")}</small>
        </span>
      </span>
      <span class="stats-agent-when">
        {props.agent.lastActiveAt === null
          ? t("stats.none")
          : format.date(props.agent.lastActiveAt, { month: "short", day: "numeric" })}
      </span>
    </>
  );
  return (
    <li class="stats-rise" style={{ "--stats-order": String(Math.min(props.index, RISE_LIMIT)) }}>
      <Show
        when={props.onOpen}
        fallback={
          <div class="stats-agent">
            <span class="sr-only">{label()}</span>
            {content()}
          </div>
        }
      >
        {(open) => (
          <Button variant="ghost" type="button" class="stats-agent" aria-label={label()} onClick={() => open()()}>
            {content()}
          </Button>
        )}
      </Show>
    </li>
  );
}

export function statsProviderName(provider: string, local: string): string {
  return provider === "local" ? local : usageProviderName(provider);
}

function ProviderRow(props: { provider: MarionStatsProvider; share: number; max: number }) {
  const text = useText();
  const { t, format } = text;
  const finished = () => props.provider.completed + props.provider.failed + props.provider.stopped;
  const parts = () => {
    const list: string[] = [];
    if (props.provider.chatTurns) list.push(statsCount("stats.count.turns", props.provider.chatTurns, text));
    if (props.provider.builderRuns) list.push(statsCount("stats.count.builderRuns", props.provider.builderRuns, text));
    list.push(t("stats.tokens", { amount: statsTokens(props.provider.tokens.total, text) }));
    return list.join(" · ");
  };
  const share = () => format.percent(props.share / 100);
  return (
    <li class="stats-provider" style={{ "--stats-accent": usageSeriesColor(props.provider.provider) }}>
      <span class="stats-provider-mark" aria-hidden="true">
        <Show when={isAgentProvider(props.provider.provider)} fallback={<Cpu />}>
          <UsageProviderMark provider={props.provider.provider} />
        </Show>
      </span>
      <span class="stats-provider-main">
        <span class="stats-provider-top">
          <strong>{statsProviderName(props.provider.provider, t("stats.providers.local"))}</strong>
          <span>{parts()}</span>
        </span>
        <span class="stats-meter" aria-hidden="true">
          <span style={{ "--stats-fill": String(props.max ? props.provider.tokens.total / props.max : 0) }} />
        </span>
        <Show when={props.provider.completionRate !== null}>
          <small
            class="stats-provider-builder"
            title={t("stats.providers.rate", { completed: props.provider.completed, finished: finished() })}
          >
            {t("stats.providers.builderRate", { percent: format.percent(props.provider.completionRate ?? 0) })}
          </small>
        </Show>
      </span>
      <span class="stats-provider-rate" title={t("stats.providers.shareLabel", { percent: share() })}>
        {share()}
        <small>{t("stats.providers.share")}</small>
      </span>
    </li>
  );
}

function ModelRow(props: { model: MarionStatsModel; max: number }) {
  const text = useText();
  const { t } = text;
  return (
    <li class="stats-model" style={{ "--stats-accent": usageSeriesColor(props.model.provider) }}>
      <span class="stats-model-top">
        <strong>
          <Show when={resolveModelFamilyLogo(props.model.model, props.model.provider)}>
            {(family) => <ProviderLogo provider={family()} class="stats-model-mark" />}
          </Show>
          {props.model.label || props.model.model || t("stats.models.unknown")}
        </strong>
        <small>
          {t("stats.models.row", {
            runs: statsCount("stats.count.runs", props.model.runs, text),
            tokens: t("stats.tokens", { amount: statsTokens(props.model.tokens.total, text) }),
          })}
        </small>
      </span>
      <span class="stats-meter" aria-hidden="true">
        <span style={{ "--stats-fill": String(props.max ? props.model.tokens.total / props.max : 0) }} />
      </span>
    </li>
  );
}

function Insight(props: { label: string; value: string; detail?: string | undefined }) {
  return (
    <div class="stats-insight">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
      <Show when={props.detail}>{(detail) => <small>{detail()}</small>}</Show>
    </div>
  );
}

export function StatsDashboard(props: StatsDashboardProps) {
  const text = useText();
  const { t, format } = text;
  const summary = () => props.summary;
  const liveAgent = (agentId: string | null) =>
    agentId === null ? undefined : props.agents.find((agent) => agent.id === agentId);
  const top = createMemo(() => summary().agents[0] ?? null);
  const maxWork = createMemo(() => Math.max(1, ...summary().agents.map((agent) => agent.totalMessages + agent.runs)));
  const providers = createMemo(() => statsProviderRows(summary().providers, props.showOpenCode === true));
  const maxProviderTokens = createMemo(() => Math.max(1, ...providers().map((provider) => provider.tokens.total)));
  const providerShares = createMemo(() => statsShares(providers().map((provider) => provider.tokens.total)));
  const models = createMemo(() =>
    summary().models.filter((model) => model.provider !== "opencode" || props.showOpenCode === true),
  );
  const maxModelTokens = createMemo(() => Math.max(1, ...models().map((model) => model.tokens.total)));
  const maxWeekday = createMemo(() => Math.max(1, ...summary().insights.weekdayCounts));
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
  const openAgent = (agent: MarionStatsAgent) => {
    const open = props.onOpenAgent;
    return open ? () => open(agent) : undefined;
  };
  return (
    <div class="stats-content" data-refreshing={props.refreshing ? "" : undefined}>
      <section
        class="stats-card stats-providers-card stats-rise"
        style={{ "--stats-order": "0" }}
        aria-label={t("stats.providers.title")}
      >
        <header class="stats-card-head">
          <h2>{t("stats.providers.title")}</h2>
          <span>{t("stats.providers.detail")}</span>
        </header>
        <div class="stats-providers-columns">
          <Show when={providers().length > 0} fallback={<p class="stats-card-empty">{t("stats.providers.empty")}</p>}>
            <ul class="stats-providers">
              <For each={providers()} keyed={(provider) => provider.provider}>
                {(provider, index) => (
                  <ProviderRow provider={provider()} share={providerShares()[index()] ?? 0} max={maxProviderTokens()} />
                )}
              </For>
            </ul>
          </Show>
          <Show when={models().length > 0}>
            <div class="stats-models-column">
              <h3 class="stats-folders-title">
                <Cpu aria-hidden="true" />
                {t("stats.models.title")}
              </h3>
              <ul class="stats-models">
                <For each={models()} keyed={(model) => JSON.stringify([model.provider, model.model])}>
                  {(model) => <ModelRow model={model()} max={maxModelTokens()} />}
                </For>
              </ul>
            </div>
          </Show>
        </div>
      </section>

      <div class="stats-kpis">
        <Kpi
          tone="flame"
          order={0}
          icon={<StreakEmblem />}
          label={t("stats.kpi.streak")}
          value={
            <>
              <RollingPrice class="stats-kpi-number" value={summary().streak.current} format={format.number} />
              <small>{t("stats.unit.days", { count: summary().streak.current })}</small>
            </>
          }
          detail={streakDetail()}
        >
          <Show when={summary().streak.longest > 0}>
            <span class="stats-kpi-pill" title={t("stats.kpi.longest", { best: summary().streak.longest })}>
              <Trophy aria-hidden="true" />
              {format.number(summary().streak.longest)}
            </span>
          </Show>
        </Kpi>
        <Kpi
          order={1}
          icon={<TokensEmblem />}
          label={t("stats.kpi.tokens")}
          value={<RollingPrice class="stats-kpi-number" value={summary().totals.tokens.total} format={tokens} />}
          detail={t("stats.kpi.tokensDetail", {
            input: tokens(summary().totals.tokens.input),
            output: tokens(summary().totals.tokens.output),
          })}
        />
        <Kpi
          order={2}
          icon={<MessagesEmblem />}
          label={t("stats.kpi.messages")}
          value={<RollingPrice class="stats-kpi-number" value={summary().totals.userMessages} format={format.number} />}
          detail={t("stats.kpi.messagesDetail", {
            chats: statsCount("stats.count.chats", summary().totals.chats, text),
            total: format.number(summary().totals.totalMessages),
          })}
        />
        <Kpi
          order={3}
          icon={
            <Show when={top()} fallback={<Trophy />}>
              {(agent) => <StatsAvatar agent={agent()} live={liveAgent(agent().agentId)} />}
            </Show>
          }
          label={t("stats.kpi.top")}
          value={
            <span class="stats-kpi-name">
              {top() ? (liveAgent(top()?.agentId ?? null)?.name ?? top()?.name) : t("stats.none")}
            </span>
          }
          detail={
            top()
              ? t("stats.kpi.topDetail", {
                  messages: statsCount("stats.count.messages", top()?.totalMessages ?? 0, text),
                  runs: statsCount("stats.count.runs", top()?.runs ?? 0, text),
                })
              : t("stats.kpi.topNone")
          }
        />
      </div>

      <Show when={empty()}>
        <div class="stats-empty stats-rise" style={{ "--stats-order": "4" }}>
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

      <section class="stats-card stats-rise" style={{ "--stats-order": "4" }} aria-label={t("stats.daily.title")}>
        <header class="stats-card-head">
          <h2>{t("stats.daily.title")}</h2>
          <span>
            {t("stats.daily.detail", {
              days: statsCount("stats.count.activeDays", summary().totals.activeDays, text),
              average: format.number(summary().insights.avgMessagesPerActiveDay),
            })}
          </span>
        </header>
        <div class="stats-range-view" data-range={summary().range}>
          <Show when={summary().range === "all"} fallback={<StatsBarChart days={summary().days} />}>
            <StatsHeatmap days={summary().days} />
          </Show>
        </div>
      </section>

      <section class="stats-card stats-rise" style={{ "--stats-order": "5" }} aria-label={t("stats.agents.title")}>
        <header class="stats-card-head">
          <h2>{t("stats.agents.title")}</h2>
          <span>
            {t("stats.agents.detail", {
              agents: statsCount("stats.count.agents", summary().agents.length, text),
              runs: statsCount("stats.count.runs", summary().totals.runs, text),
              time: statsDuration(summary().totals.agentTimeMs, text),
            })}
          </span>
        </header>
        <Show when={summary().agents.length > 0} fallback={<p class="stats-card-empty">{t("stats.agents.empty")}</p>}>
          <ol class="stats-agents">
            <For each={summary().agents} keyed={(agent) => agent.key}>
              {(agent, index) => (
                <AgentRow
                  agent={agent()}
                  live={liveAgent(agent().agentId)}
                  max={maxWork()}
                  index={index()}
                  onOpen={openAgent(agent())}
                />
              )}
            </For>
          </ol>
        </Show>
      </section>

      <section class="stats-card stats-rise" style={{ "--stats-order": "6" }} aria-label={t("stats.highlights.title")}>
        <header class="stats-card-head">
          <h2>{t("stats.highlights.title")}</h2>
          <span>{t("stats.highlights.detail")}</span>
        </header>
        <div class="stats-insights">
          <Insight
            label={t("stats.highlights.busiestDay")}
            value={
              summary().insights.busiestWeekday
                ? statsWeekday(summary().insights.busiestWeekday?.day ?? 0, text)
                : t("stats.none")
            }
            detail={
              summary().insights.busiestWeekday
                ? statsCount("stats.count.actions", summary().insights.busiestWeekday?.count ?? 0, text)
                : undefined
            }
          />
          <Insight
            label={t("stats.highlights.peakHour")}
            value={
              summary().insights.peakHour ? statsHour(summary().insights.peakHour?.hour ?? 0, text) : t("stats.none")
            }
            detail={
              summary().insights.peakHour
                ? statsCount("stats.count.actions", summary().insights.peakHour?.count ?? 0, text)
                : undefined
            }
          />
          <Insight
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
                : undefined
            }
          />
          <Insight
            label={t("stats.highlights.agentTime")}
            value={statsDuration(summary().totals.agentTimeMs, text)}
            detail={t("stats.highlights.agentTimeDetail")}
          />
        </div>
        <div
          class="stats-week"
          role="img"
          aria-label={t("stats.highlights.week", {
            days: format.list(
              summary().insights.weekdayCounts.map((count, day) =>
                t("stats.highlights.weekDay", { day: statsWeekday(day, text), count: format.number(count) }),
              ),
            ),
          })}
        >
          <For each={summary().insights.weekdayCounts} keyed={false}>
            {(count, day) => (
              <span class="stats-week-day" data-top={summary().insights.busiestWeekday?.day === day ? "" : undefined}>
                <span class="stats-week-track">
                  <i style={{ "--stats-fill": String(count() ? Math.max(0.08, count() / maxWeekday()) : 0) }} />
                </span>
                <b>{statsWeekday(day, text, "narrow")}</b>
              </span>
            )}
          </For>
        </div>
        <h3 class="stats-folders-title">
          <FolderOpen aria-hidden="true" />
          {t("stats.highlights.folders")}
        </h3>
        <Show
          when={summary().insights.topFolders.length > 0}
          fallback={<p class="stats-card-empty">{t("stats.highlights.foldersEmpty")}</p>}
        >
          <ul class="stats-folders">
            <For each={summary().insights.topFolders} keyed={(folder) => folder.path}>
              {(folder) => (
                <li title={folder().path}>
                  <span>{folder().name}</span>
                  <small>
                    {t("stats.highlights.folderRow", {
                      runs: statsCount("stats.count.runs", folder().runs, text),
                      tokens: t("stats.tokens", { amount: tokens(folder().tokens) }),
                    })}
                  </small>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>

      <Show when={props.memory !== undefined || props.workloadSettings !== undefined}>
        <StatsMemoryCard
          memory={props.memory ?? null}
          settings={props.workloadSettings ?? null}
          saving={props.savingWorkload}
          order={7}
          onSettingsChange={props.onWorkloadSettingsChange}
        />
      </Show>
    </div>
  );
}
