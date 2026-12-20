import { analyticsTokens, type HostAnalytics, modelLabelOrId } from "@marion/contracts/ipc";
import type { UsagePanelPeriod } from "@marion/contracts/usage-panel";
import type { AppTextKey } from "@marion/i18n";
import { Badge, Button, buttonVariants, Info, Popover, SlidingTabs } from "@marion/ui";
import { createMemo, createSignal, createStore, For, Show } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { createMountSteps } from "../../content-motion";
import { ContentFlow } from "../../content-stage";
import { useText } from "../../text";
import { providerSeriesColor } from "./provider-series-color";
import { UsageAreaChart } from "./UsageAreaChart";
import { UsageModelDialog } from "./UsageModelDialog";
import { UsageProviderMark } from "./UsageProviderMark";
import { USAGE_TYPE_COLORS, UsageShareBar } from "./UsageShareBar";
import { UsageTabs } from "./UsageTabs";
import {
  type UsageAgentLabel,
  type UsageMetric,
  usageCompact,
  usageCost,
  usageExactCost,
  usageMetricLabels,
  usageMetrics,
  usageNumber,
  usageProviderName,
} from "./usage-format";
import { type UsageBucket, type UsagePanelModel, type UsagePanelReport, usagePanelReport } from "./usage-panel-model";

const TREND_TITLES = {
  cost: {
    day: "usage.dailyCost",
    week: "usage.weeklyCost",
    month: "usage.monthlyCost",
    hour: "usage.chart.hourlyCost",
  },
  tokens: {
    day: "usage.dailyTokens",
    week: "usage.weeklyTokens",
    month: "usage.monthlyTokens",
    hour: "usage.chart.hourlyTokens",
  },
} as const satisfies Record<UsageMetric, Record<UsageBucket | "hour", AppTextKey>>;

const UPDATED_AT_FORMAT: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
};

const MOUNT_STEPS = { totals: 1, breakdown: 2 } as const;

type Breakdown = "model" | "agent" | "skill" | "day";

interface TimeRow {
  key: string;
  label: string;
  costUsd: number;
  tokens: number;
}

function Amount(props: { value: number | null; cost?: boolean }) {
  const text = useText();
  return (
    <>
      <span aria-hidden="true">
        {props.value === null
          ? text.t("usage.noValue")
          : props.cost
            ? usageCost(props.value, text)
            : usageCompact(props.value, text)}
      </span>
      <span class="sr-only">{props.cost ? usageExactCost(props.value, text) : usageNumber(props.value, text)}</span>
    </>
  );
}

function ShareCell(props: { share: number }) {
  const { format } = useText();
  return (
    <td>
      <span class="usage-row-share">
        <span
          class="usage-row-bar"
          style={{ "--usage-share": `${Math.round(Math.max(0, Math.min(1, props.share)) * 1000) / 10}%` }}
          aria-hidden="true"
        />
        {format.percent(props.share, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
      </span>
    </td>
  );
}

function BreakdownHead(props: { label: string }) {
  const { t } = useText();
  return (
    <tr>
      <th scope="col">{props.label}</th>
      <th scope="col">{t("usage.column.cost")}</th>
      <th scope="col">{t("usage.column.share")}</th>
      <th scope="col">{t("usage.column.tokens")}</th>
    </tr>
  );
}

function EmptyRow(props: { columns: number; text: string }) {
  return (
    <tr>
      <td colspan={props.columns} class="agent-usage-table-empty">
        {props.text}
      </td>
    </tr>
  );
}

function UnpricedBadge() {
  const { t } = useText();
  return (
    <Badge variant="warning-light" class="usage-unpriced-badge">
      {t("usage.badge.unpriced")}
    </Badge>
  );
}

function UnpricedInfo(props: {
  report: UsagePanelReport;
  onSetPrices: (() => void) | null;
  modelName: (provider: string, model: string) => string;
}) {
  const { t, format } = useText();
  const [open, setOpen] = createSignal(false);
  return (
    <Popover.Root open={open()} onOpenChange={setOpen} placement="bottom-start" gutter={6}>
      <Popover.Trigger
        class={buttonVariants({ variant: "ghost", size: "icon-xs", class: "ui-icon-button usage-unpriced-trigger" })}
        aria-label={t("usage.hero.unpricedLabel")}
      >
        <Info aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="ui-popover-menu-surface usage-unpriced-popover">
          <Popover.Title class="usage-unpriced-title">{t("usage.hero.unpricedLabel")}</Popover.Title>
          <p>
            {t("usage.hero.unpriced", {
              share: format.percent(props.report.figures.unpricedShare, { maximumFractionDigits: 1 }),
            })}
          </p>
          <Show when={props.report.unpricedModels.length > 0}>
            <p class="usage-unpriced-models">
              {t("usage.hero.unpricedModels", {
                models: props.report.unpricedModels.map((row) => props.modelName(row.provider, row.model)).join(", "),
              })}
            </p>
          </Show>
          <Show when={props.onSetPrices}>
            {(setPrices) => (
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => {
                  setOpen(false);
                  setPrices()();
                }}
              >
                {t("usage.prices.set")}
              </Button>
            )}
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function UsageHero(props: {
  report: UsagePanelReport;
  onSetPrices: (() => void) | null;
  modelName: (provider: string, model: string) => string;
}) {
  const text = useText();
  const { t } = text;
  const figures = () => props.report.figures;
  return (
    <section class="usage-hero" aria-label={t("usage.hero.label")}>
      <div class="usage-hero-figures">
        <div class="usage-hero-figure" title={t("usage.hero.apiSpendHint")}>
          <span>{t("usage.hero.apiSpend")}</span>
          <strong>
            <Amount value={figures().apiSpendUsd} cost />
          </strong>
        </div>
        <div class="usage-hero-figure" title={t("usage.hero.subscriptionHint")}>
          <span>{t("usage.hero.subscriptionValue")}</span>
          <strong>
            <Amount value={figures().subscriptionValueUsd} cost />
          </strong>
        </div>
      </div>
      <p class="usage-hero-quiet">
        <span>
          {t("usage.sessions", { count: figures().sessions, sessions: usageNumber(figures().sessions, text) })}
        </span>
        <Show when={figures().freeTokens > 0}>
          <span>{t("usage.hero.free", { tokens: usageCompact(figures().freeTokens, text) })}</span>
        </Show>
        <Show when={figures().unknownTokens > 0}>
          <span>{t("usage.hero.unknown", { amount: usageCost(figures().unknownCostUsd, text) })}</span>
        </Show>
        <Show when={figures().unpricedTokens > 0}>
          <span class="usage-hero-unpriced">
            {t("usage.spend.unpriced", { tokens: usageCompact(figures().unpricedTokens, text) })}
            <UnpricedInfo report={props.report} onSetPrices={props.onSetPrices} modelName={props.modelName} />
          </span>
        </Show>
      </p>
    </section>
  );
}

function UsageEfficiency(props: { report: UsagePanelReport }) {
  const text = useText();
  const { t, format } = text;
  const figures = () => props.report.figures;
  const money = (value: number | null) => (value === null ? t("usage.noValue") : usageCost(value, text));
  return (
    <section class="usage-efficiency" aria-label={t("usage.efficiency.title")}>
      <h3>{t("usage.efficiency.title")}</h3>
      <dl>
        <div>
          <dt>{t("usage.efficiency.cacheHit")}</dt>
          <dd>
            {figures().cacheHitShare === null
              ? t("usage.noValue")
              : format.percent(figures().cacheHitShare ?? 0, { maximumFractionDigits: 1 })}
          </dd>
        </div>
        <div>
          <dt>{t("usage.efficiency.cacheSavings")}</dt>
          <dd>{usageCost(figures().cacheSavingsUsd, text)}</dd>
        </div>
        <div>
          <dt>{t("usage.efficiency.perMillion")}</dt>
          <dd>{money(figures().costPerMillionUsd)}</dd>
        </div>
        <div>
          <dt>{t("usage.efficiency.perSession")}</dt>
          <dd>{money(figures().costPerSessionUsd)}</dd>
        </div>
      </dl>
    </section>
  );
}

function share(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

export function AgentUsageReport(props: {
  result: HostAnalytics;
  metric: UsageMetric;
  period: UsagePanelPeriod;
  providers: ReadonlySet<string> | null;
  now: number;
  agentLabel: (agentId: string) => UsageAgentLabel;
  modelName?: ((provider: string, model: string) => string) | undefined;
  onMetricChange: (metric: UsageMetric) => void;
  onSetPrices: ((model?: string) => void) | null;
}) {
  const text = useText();
  const { t, format } = text;
  const [state, setState] = createStore<{ breakdown: Breakdown }>({ breakdown: "model" });
  const [openModel, setOpenModel] = createSignal<UsagePanelModel | null>(null);
  const mounted = createMountSteps(MOUNT_STEPS.breakdown);
  const report = createMemo(() =>
    usagePanelReport({
      result: props.result,
      providers: props.providers,
      period: props.period,
      metric: props.metric,
      now: props.now,
    }),
  );
  const cost = () => props.metric === "cost";
  const hourly = () => report().resolution === "hour";
  const modelName = (provider: string, model: string) =>
    model ? (props.modelName?.(provider, model) ?? modelLabelOrId(model)) : t("usage.unknownModel");
  const trendTitle = () => t(TREND_TITLES[props.metric][hourly() ? "hour" : report().bucket]);
  const timeRows = createMemo((): TimeRow[] => {
    if (hourly())
      return report()
        .points.map((point) => ({
          key: point.key,
          label: point.key.slice(11),
          costUsd: point.costUsd,
          tokens: point.tokens,
        }))
        .reverse();
    const shown = (provider: string) => props.providers === null || props.providers.has(provider);
    const byDay = new Map<string, { costUsd: number; tokens: number }>();
    for (const cell of props.result.providerDaily) {
      if (!shown(cell.provider)) continue;
      const day = byDay.get(cell.date) ?? { costUsd: 0, tokens: 0 };
      day.costUsd += cell.estimatedCostUsd ?? 0;
      day.tokens += analyticsTokens(cell);
      byDay.set(cell.date, day);
    }
    return props.result.daily
      .map((day) => ({
        key: day.date,
        label: day.date,
        costUsd: byDay.get(day.date)?.costUsd ?? 0,
        tokens: byDay.get(day.date)?.tokens ?? 0,
      }))
      .reverse();
  });
  const timeTotal = createMemo(() =>
    timeRows().reduce((sum, row) => ({ costUsd: sum.costUsd + row.costUsd, tokens: sum.tokens + row.tokens }), {
      costUsd: 0,
      tokens: 0,
    }),
  );
  const costSegments = () => {
    const byType = report().totals.costByType;
    return [
      { key: "input", label: t("usage.share.input"), value: byType.input, color: USAGE_TYPE_COLORS.input },
      {
        key: "cacheRead",
        label: t("usage.share.cacheRead"),
        value: byType.cacheRead,
        color: USAGE_TYPE_COLORS.cacheRead,
      },
      {
        key: "cacheWrite",
        label: t("usage.share.cacheWrite"),
        value: byType.cacheWrite,
        color: USAGE_TYPE_COLORS.cacheWrite,
      },
      { key: "output", label: t("usage.share.output"), value: byType.output, color: USAGE_TYPE_COLORS.output },
      { key: "other", label: t("usage.share.other"), value: byType.unsplit, color: USAGE_TYPE_COLORS.other },
    ];
  };
  const tokenSegments = () => {
    const tokens = report().totals.tokens;
    return [
      { key: "input", label: t("usage.share.input"), value: tokens.uncachedInput, color: USAGE_TYPE_COLORS.input },
      {
        key: "cacheRead",
        label: t("usage.share.cacheRead"),
        value: tokens.cachedInput,
        color: USAGE_TYPE_COLORS.cacheRead,
      },
      {
        key: "cacheWrite",
        label: t("usage.share.cacheWrite"),
        value: tokens.cacheCreation,
        color: USAGE_TYPE_COLORS.cacheWrite,
      },
      { key: "output", label: t("usage.share.output"), value: tokens.output, color: USAGE_TYPE_COLORS.output },
    ];
  };
  let breakdownHeader: HTMLDivElement | undefined;
  const showBreakdown = (kind: Breakdown) => {
    setState((draft) => {
      draft.breakdown = kind;
    });
    queueMicrotask(() => breakdownHeader?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  const breakdown = (): Breakdown => (state.breakdown === "skill" && !report().skills ? "model" : state.breakdown);
  const breakdownNote = () => {
    const tab = breakdown();
    if (!report().rowsCoverAllProviders) return null;
    if (tab === "agent" || tab === "skill") return t("usage.breakdown.allProviders");
    return null;
  };
  const setPrices = () => {
    const open = props.onSetPrices;
    if (!open) return null;
    return () => open(report().unpricedModels[0]?.model);
  };
  const timeShare = (row: TimeRow) =>
    cost() ? share(row.costUsd, timeTotal().costUsd) : share(row.tokens, timeTotal().tokens);
  const figures = () => report().figures;
  return (
    <ContentFlow class="agent-usage-report">
      <Show
        when={!report().empty}
        fallback={
          <div class="usage-overview usage-overview-empty">
            <UsageHero report={report()} onSetPrices={setPrices()} modelName={modelName} />
            <p class="agent-usage-notice" role="status">
              {t("usage.empty")}
            </p>
          </div>
        }
      >
        <div class="usage-overview">
          <aside class="usage-side">
            <UsageHero report={report()} onSetPrices={setPrices()} modelName={modelName} />
            <ul class="usage-providers" aria-label={t("usage.providers.label")}>
              <For each={report().providers}>
                {(provider) => (
                  <li>
                    <Button variant="ghost" type="button" class="usage-provider" onClick={() => showBreakdown("model")}>
                      <span
                        class="usage-provider-dot"
                        style={{ background: providerSeriesColor(provider.provider) }}
                        aria-hidden="true"
                      />
                      <span class="usage-provider-icon-slot" aria-hidden="true">
                        <UsageProviderMark provider={provider.provider} />
                      </span>
                      <span class="usage-provider-name">
                        <span>{usageProviderName(provider.provider)}</span>
                        <small>
                          {t("usage.sessions", {
                            count: provider.sessions,
                            sessions: usageNumber(provider.sessions, text),
                          })}
                        </small>
                      </span>
                      <span class="usage-provider-amount">
                        <Show
                          when={!(cost() && provider.costUsd <= 0 && provider.unpricedTokens >= provider.tokens)}
                          fallback={<UnpricedBadge />}
                        >
                          <strong>
                            <Amount value={cost() ? provider.costUsd : provider.tokens} cost={cost()} />
                          </strong>
                          <small>
                            {format.percent(cost() ? provider.costShare : provider.tokenShare, {
                              maximumFractionDigits: 1,
                            })}
                          </small>
                        </Show>
                      </span>
                    </Button>
                  </li>
                )}
              </For>
            </ul>
            <UsageEfficiency report={report()} />
          </aside>
          <div class="usage-main">
            <section class="usage-trend" aria-label={trendTitle()}>
              <div class="agent-usage-section-header">
                <h3>{trendTitle()}</h3>
                <UsageTabs
                  label={t("usage.panel.metric")}
                  options={usageMetrics}
                  optionLabels={usageMetricLabels}
                  value={props.metric}
                  onChange={(metric) => props.onMetricChange(metric)}
                />
              </div>
              <UsageAreaChart
                points={report().points}
                providers={report().pointProviders}
                metric={props.metric}
                resolution={report().resolution}
                bucket={report().bucket}
                label={trendTitle()}
              />
            </section>
            <Show when={mounted(MOUNT_STEPS.totals)}>
              <dl class="usage-kpis" aria-label={t("usage.totals.title")}>
                <div>
                  <dt>{t("usage.kpi.processed")}</dt>
                  <dd>
                    <Amount value={figures().processedTokens} />
                  </dd>
                </div>
                <div>
                  <dt>{t("usage.kpi.cached")}</dt>
                  <dd>
                    <Amount value={figures().cachedTokens} />
                  </dd>
                </div>
                <div>
                  <dt>{t("usage.kpi.uncached")}</dt>
                  <dd>
                    <Amount value={figures().uncachedTokens} />
                  </dd>
                </div>
                <div>
                  <dt>{t("usage.kpi.output")}</dt>
                  <dd>
                    <Amount value={figures().outputTokens} />
                  </dd>
                </div>
                <div>
                  <dt>{t("usage.kpi.cacheSavings")}</dt>
                  <dd>
                    <Amount value={figures().cacheSavingsUsd} cost />
                  </dd>
                </div>
              </dl>
              <div class="usage-shares">
                <UsageShareBar
                  label={t("usage.share.costByType")}
                  segments={costSegments()}
                  format={(value) => usageCost(value, text)}
                />
                <UsageShareBar
                  label={t("usage.share.tokensByType")}
                  segments={tokenSegments()}
                  format={(value) => usageCompact(value, text)}
                />
              </div>
            </Show>
          </div>
        </div>
        <Show when={mounted(MOUNT_STEPS.breakdown)}>
          <SlidingTabs.Root
            value={breakdown()}
            onChange={(value) =>
              setState((draft) => {
                draft.breakdown = value === "agent" || value === "skill" || value === "day" ? value : "model";
              })
            }
          >
            <div ref={breakdownHeader} class="agent-usage-section-header agent-usage-breakdown-header">
              <h3>{t("usage.breakdown.title")}</h3>
              <SlidingTabs.List aria-label={t("usage.breakdown.label")}>
                <SlidingTabs.Trigger value="model">{t("usage.breakdown.model")}</SlidingTabs.Trigger>
                <SlidingTabs.Trigger value="agent">{t("usage.breakdown.agent")}</SlidingTabs.Trigger>
                <Show when={report().skills}>
                  <SlidingTabs.Trigger value="skill">{t("usage.breakdown.skill")}</SlidingTabs.Trigger>
                </Show>
                <SlidingTabs.Trigger value="day">
                  {hourly() ? t("usage.breakdown.hour") : t("usage.breakdown.day")}
                </SlidingTabs.Trigger>
              </SlidingTabs.List>
            </div>
            <Show when={breakdownNote()}>{(note) => <p class="usage-breakdown-note">{note()}</p>}</Show>
            <SlidingTabs.ContentSlot class="agent-usage-breakdown">
              <SlidingTabs.Content value="model">
                <ScrollEdges axis="x" viewClass="agent-usage-table" label={t("usage.breakdown.byModel")}>
                  <table>
                    <caption class="sr-only">{t("usage.breakdown.byModel")}</caption>
                    <thead>
                      <BreakdownHead label={t("usage.breakdown.model")} />
                    </thead>
                    <tbody>
                      <For each={report().models} fallback={<EmptyRow columns={4} text={t("usage.breakdown.empty")} />}>
                        {(model) => (
                          <tr>
                            <th scope="row">
                              <Button
                                variant="ghost"
                                size="sm"
                                type="button"
                                class="usage-model-button"
                                aria-label={t("usage.model.open", { model: modelName(model.provider, model.model) })}
                                onClick={() => setOpenModel(model)}
                              >
                                <UsageProviderMark provider={model.provider} />
                                <span title={model.model || undefined}>{modelName(model.provider, model.model)}</span>
                                <Show when={model.unpricedTokens > 0}>
                                  <UnpricedBadge />
                                </Show>
                              </Button>
                            </th>
                            <td>
                              <Amount value={model.costUsd} cost />
                            </td>
                            <ShareCell share={cost() ? model.costShare : model.tokenShare} />
                            <td>
                              <Amount value={model.processedTokens} />
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </ScrollEdges>
              </SlidingTabs.Content>
              <SlidingTabs.Content value="agent">
                <ScrollEdges axis="x" viewClass="agent-usage-table" label={t("usage.breakdown.byAgent")}>
                  <table>
                    <caption class="sr-only">{t("usage.breakdown.byAgent")}</caption>
                    <thead>
                      <BreakdownHead label={t("usage.breakdown.agent")} />
                    </thead>
                    <tbody>
                      <For each={report().agents} fallback={<EmptyRow columns={4} text={t("usage.breakdown.empty")} />}>
                        {(agent) => (
                          <tr>
                            <th scope="row">
                              <span class="agent-usage-model-name">
                                <UsageProviderMark provider={props.agentLabel(agent.agentId).provider} />
                                <span>{props.agentLabel(agent.agentId).name}</span>
                                <Show when={agent.unpricedTokens > 0}>
                                  <UnpricedBadge />
                                </Show>
                              </span>
                            </th>
                            <td>
                              <Amount value={agent.costUsd} cost />
                            </td>
                            <ShareCell share={cost() ? agent.costShare : agent.tokenShare} />
                            <td>
                              <Amount value={agent.processedTokens} />
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </ScrollEdges>
              </SlidingTabs.Content>
              <Show when={report().skills}>
                {(skills) => (
                  <SlidingTabs.Content value="skill">
                    <ScrollEdges axis="x" viewClass="agent-usage-table" label={t("usage.breakdown.bySkill")}>
                      <table>
                        <caption class="sr-only">{t("usage.breakdown.bySkill")}</caption>
                        <thead>
                          <tr>
                            <th scope="col">{t("usage.breakdown.skill")}</th>
                            <th scope="col">{t("usage.column.loads")}</th>
                            <th scope="col">{t("usage.column.cost")}</th>
                            <th scope="col">{t("usage.column.share")}</th>
                            <th scope="col">{t("usage.column.tokens")}</th>
                            <th scope="col">{t("usage.column.agents")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For
                            each={skills()}
                            fallback={<EmptyRow columns={6} text={t("usage.breakdown.skillEmpty")} />}
                          >
                            {(skill) => (
                              <tr>
                                <th scope="row">{skill.skill}</th>
                                <td>{format.number(skill.loads)}</td>
                                <td>
                                  <Amount value={skill.estimatedCostUsd} cost />
                                </td>
                                <ShareCell share={skill.share} />
                                <td>
                                  <Amount value={skill.tokens} />
                                </td>
                                <td>{format.number(skill.agents)}</td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </ScrollEdges>
                  </SlidingTabs.Content>
                )}
              </Show>
              <SlidingTabs.Content value="day">
                <ScrollEdges
                  axis="x"
                  viewClass="agent-usage-table"
                  label={hourly() ? t("usage.breakdown.byHour") : t("usage.breakdown.byDay")}
                >
                  <table>
                    <caption class="sr-only">
                      {hourly() ? t("usage.breakdown.byHour") : t("usage.breakdown.byDay")}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">{hourly() ? t("usage.breakdown.hour") : t("usage.column.date")}</th>
                        <th scope="col">{t("usage.column.costUsd")}</th>
                        <th scope="col">{t("usage.column.share")}</th>
                        <th scope="col">{t("usage.column.tokens")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={timeRows()}>
                        {(row) => (
                          <tr>
                            <th scope="row">{row.label}</th>
                            <td>{usageExactCost(row.costUsd, text)}</td>
                            <ShareCell share={timeShare(row)} />
                            <td>{usageNumber(row.tokens, text)}</td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </ScrollEdges>
              </SlidingTabs.Content>
            </SlidingTabs.ContentSlot>
          </SlidingTabs.Root>
        </Show>
      </Show>
      <Show when={mounted(MOUNT_STEPS.breakdown)}>
        <footer class="agent-usage-footer">
          <p>
            {t("usage.activity", {
              user: t("usage.activity.messages", {
                count: props.result.totals.userMessages,
                amount: usageNumber(props.result.totals.userMessages, text),
              }),
              assistant: t("usage.activity.replies", {
                count: props.result.totals.assistantMessages,
                amount: usageNumber(props.result.totals.assistantMessages, text),
              }),
            })}
          </p>
          <p>
            {t("usage.footer", {
              started: format.date(new Date(props.result.collectionStartedAt)),
              updated: props.result.updatedAt
                ? format.date(new Date(props.result.updatedAt), UPDATED_AT_FORMAT)
                : t("usage.updatedNever"),
            })}
          </p>
          <details>
            <summary>{t("usage.about.title")}</summary>
            <p>{t("usage.about.body")}</p>
            <p>{t("usage.about.tokens")}</p>
          </details>
        </footer>
      </Show>
      <UsageModelDialog
        model={openModel()}
        name={(model) => modelName(model.provider, model.model)}
        onClose={() => setOpenModel(null)}
        onSetPrice={
          props.onSetPrices
            ? (model) => {
                setOpenModel(null);
                props.onSetPrices?.(model);
              }
            : null
        }
      />
    </ContentFlow>
  );
}
