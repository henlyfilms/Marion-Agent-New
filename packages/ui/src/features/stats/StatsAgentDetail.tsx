import { ProviderLogo, resolveModelFamilyLogo } from "@marion/brand";
import {
  isAgentProvider,
  type MarionStatsAgent,
  type MarionStatsAgentDetail,
  type MarionStatsAgentModel,
  type MarionStatsAgentProvider,
  type MarionStatsRole,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { ArrowLeft, Button, Code, Cpu, ErrorReference, IconButton, ListChecks, MessageCircle } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Match, onSettled, Show, Switch } from "solid-js";
import type { AgentProfile } from "../../data";
import { useText } from "../../text";
import { UsageProviderMark } from "../usage/UsageProviderMark";
import { usageSeriesColor } from "../usage/usage-format";
import { StatsAvatar, StatsBarChart, StatsHeatmap, statsProviderName } from "./StatsDashboard";
import { statsCount, statsDuration, statsHour, statsShares, statsTokens, statsWeekday } from "./stats-view";

export interface StatsAgentDetailProps {
  agent: MarionStatsAgent;
  live: AgentProfile | undefined;
  detail: MarionStatsAgentDetail | null;
  phase: "loading" | "ready" | "error";
  errorReference: string | null;
  leaving: boolean;
  showOpenCode: boolean;
  onClose: () => void;
  onRetry: () => void;
  onOpenChat?: (() => void) | undefined;
}

const ROLE_LABELS = {
  chat: "stats.agent.role.chat",
  reporter: "stats.agent.role.reporter",
  builder: "stats.agent.role.builder",
} as const satisfies Record<MarionStatsRole, AppTextKey>;

const ROLE_ACCENTS = {
  chat: "var(--marion-accent)",
  reporter: "var(--marion-chart-series-extra-1)",
  builder: "var(--marion-chart-series-extra-2)",
} as const satisfies Record<MarionStatsRole, string>;

const MOMENT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

function RoleMark(props: { role: MarionStatsRole }) {
  return (
    <Switch>
      <Match when={props.role === "chat"}>
        <MessageCircle />
      </Match>
      <Match when={props.role === "reporter"}>
        <ListChecks />
      </Match>
      <Match when={props.role === "builder"}>
        <Code />
      </Match>
    </Switch>
  );
}

function Figure(props: { label: string; value: string; detail?: string | undefined }) {
  return (
    <div class="stats-insight">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
      <Show when={props.detail}>{(detail) => <small>{detail()}</small>}</Show>
    </div>
  );
}

function ShareRow(props: {
  accent: string;
  mark: JSX.Element;
  name: string;
  detail: string;
  share: number;
  fill: number;
}) {
  const { format } = useText();
  return (
    <li class="stats-provider" style={{ "--stats-accent": props.accent }}>
      <span class="stats-provider-mark" aria-hidden="true">
        {props.mark}
      </span>
      <span class="stats-provider-main">
        <span class="stats-provider-top">
          <strong>{props.name}</strong>
          <span>{props.detail}</span>
        </span>
        <span class="stats-meter" aria-hidden="true">
          <span style={{ "--stats-fill": String(props.fill) }} />
        </span>
      </span>
      <span class="stats-provider-rate">{format.percent(props.share / 100)}</span>
    </li>
  );
}

export function StatsAgentDetail(props: StatsAgentDetailProps) {
  const text = useText();
  const { t, format } = text;
  const name = () => props.live?.name ?? props.agent.name;
  const tokens = (value: number) => t("stats.tokens", { amount: statsTokens(value, text) });
  const providers = createMemo<MarionStatsAgentProvider[]>(() =>
    (props.detail?.providers ?? []).filter(
      (provider) => provider.provider !== "opencode" || props.showOpenCode || provider.tokens.total > 0,
    ),
  );
  const providerShares = createMemo(() => statsShares(providers().map((provider) => provider.tokens.total)));
  const maxProvider = createMemo(() => Math.max(1, ...providers().map((provider) => provider.tokens.total)));
  const roleShares = createMemo(() => statsShares((props.detail?.roles ?? []).map((role) => role.turns)));
  const maxRole = createMemo(() => Math.max(1, ...(props.detail?.roles ?? []).map((role) => role.turns)));
  const models = createMemo<MarionStatsAgentModel[]>(() => (props.detail?.models ?? []).slice(0, 8));
  const modelShares = createMemo(() => statsShares(models().map((model) => model.tokens.total)));
  const maxModel = createMemo(() => Math.max(1, ...models().map((model) => model.tokens.total)));
  let panel: HTMLElement | undefined;
  onSettled(() => {
    panel?.focus({ preventScroll: true });
  });
  return (
    <section
      ref={panel}
      class="stats-agent-detail"
      data-leaving={props.leaving ? "" : undefined}
      tabindex="-1"
      aria-label={t("stats.agent.label", { name: name() })}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <header class="stats-agent-detail-head">
        <IconButton variant="ghost" label={t("stats.agent.back")} onClick={() => props.onClose()}>
          <ArrowLeft />
        </IconButton>
        <StatsAvatar agent={props.agent} live={props.live} />
        <span class="stats-agent-detail-name">
          <strong>{name()}</strong>
          <Show when={props.live?.title || props.agent.label}>{(title) => <small>{title()}</small>}</Show>
        </span>
        <Show when={props.onOpenChat}>
          {(open) => (
            <Button variant="outline" size="sm" type="button" onClick={() => open()()}>
              <MessageCircle aria-hidden="true" />
              {t("stats.agent.openChat")}
            </Button>
          )}
        </Show>
      </header>

      <Show when={props.phase === "error" && !props.detail}>
        <div class="stats-page-notice">
          <p role="alert">
            {t("stats.agent.loadFailed")}
            <ErrorReference reference={props.errorReference} />
          </p>
          <Button variant="secondary" onClick={() => props.onRetry()}>
            {t("common.retry")}
          </Button>
        </div>
      </Show>
      <Show when={props.phase === "loading" && !props.detail}>
        <p class="stats-card-empty" role="status">
          {t("stats.agent.loading")}
        </p>
      </Show>

      <Show when={props.detail}>
        {(detail) => (
          <div class="stats-agent-detail-body" data-refreshing={props.phase === "loading" ? "" : undefined}>
            <div class="stats-insights stats-agent-detail-figures">
              <Figure
                label={t("stats.agent.turns")}
                value={format.number(detail().turns)}
                detail={t("stats.agent.turnsDetail", { messages: format.number(detail().userMessages) })}
              />
              <Figure
                label={t("stats.agent.tokens")}
                value={statsTokens(detail().tokens.total, text)}
                detail={t("stats.kpi.tokensDetail", {
                  input: statsTokens(detail().tokens.input, text),
                  output: statsTokens(detail().tokens.output, text),
                })}
              />
              <Figure
                label={t("stats.agent.completion")}
                value={
                  detail().completionRate === null ? t("stats.none") : format.percent(detail().completionRate ?? 0)
                }
                detail={
                  detail().finished
                    ? t("stats.agent.completionDetail", {
                        completed: format.number(detail().completed),
                        finished: format.number(detail().finished),
                      })
                    : undefined
                }
              />
              <Figure
                label={t("stats.agent.activeDays")}
                value={format.number(detail().activeDays)}
                detail={t("stats.agent.activeDaysDetail", {
                  best: statsCount("stats.count.days", detail().longestStreak, text),
                })}
              />
            </div>

            <section class="stats-card" aria-label={t("stats.agent.roles.title")}>
              <header class="stats-card-head">
                <h2>{t("stats.agent.roles.title")}</h2>
                <span>{t("stats.agent.roles.detail")}</span>
              </header>
              <ul class="stats-providers">
                <For each={detail().roles} keyed={(role) => role.role}>
                  {(role, index) => (
                    <ShareRow
                      accent={ROLE_ACCENTS[role().role]}
                      mark={<RoleMark role={role().role} />}
                      name={t(ROLE_LABELS[role().role])}
                      detail={t("stats.agent.roleRow", {
                        turns: statsCount("stats.count.turnsAll", role().turns, text),
                        tokens: tokens(role().tokens.total),
                        time: statsDuration(role().durationMs, text),
                      })}
                      share={roleShares()[index()] ?? 0}
                      fill={role().turns / maxRole()}
                    />
                  )}
                </For>
              </ul>
            </section>

            <div class="stats-split">
              <section class="stats-card" aria-label={t("stats.agent.providers.title")}>
                <header class="stats-card-head">
                  <h2>{t("stats.agent.providers.title")}</h2>
                  <span>{t("stats.agent.providers.detail")}</span>
                </header>
                <Show
                  when={providers().length > 0}
                  fallback={<p class="stats-card-empty">{t("stats.providers.empty")}</p>}
                >
                  <ul class="stats-providers">
                    <For each={providers()} keyed={(provider) => provider.provider}>
                      {(provider, index) => (
                        <ShareRow
                          accent={usageSeriesColor(provider().provider)}
                          mark={
                            <Show when={isAgentProvider(provider().provider)} fallback={<Cpu />}>
                              <UsageProviderMark provider={provider().provider} />
                            </Show>
                          }
                          name={statsProviderName(provider().provider, t("stats.providers.local"))}
                          detail={t("stats.agent.providerRow", {
                            turns: statsCount("stats.count.turnsAll", provider().turns, text),
                            tokens: tokens(provider().tokens.total),
                          })}
                          share={providerShares()[index()] ?? 0}
                          fill={provider().tokens.total / maxProvider()}
                        />
                      )}
                    </For>
                  </ul>
                </Show>
                <Show when={models().length > 0}>
                  <h3 class="stats-folders-title">
                    <Cpu aria-hidden="true" />
                    {t("stats.agent.models.title")}
                  </h3>
                  <ul class="stats-providers">
                    <For each={models()} keyed={(model) => JSON.stringify([model.provider, model.model])}>
                      {(model, index) => (
                        <ShareRow
                          accent={usageSeriesColor(model().provider)}
                          mark={
                            <Show when={resolveModelFamilyLogo(model().model, model().provider)} fallback={<Cpu />}>
                              {(family) => <ProviderLogo provider={family()} />}
                            </Show>
                          }
                          name={model().label || model().model || t("stats.models.unknown")}
                          detail={t("stats.agent.providerRow", {
                            turns: statsCount("stats.count.turnsAll", model().turns, text),
                            tokens: tokens(model().tokens.total),
                          })}
                          share={modelShares()[index()] ?? 0}
                          fill={model().tokens.total / maxModel()}
                        />
                      )}
                    </For>
                  </ul>
                </Show>
              </section>

              <section class="stats-card" aria-label={t("stats.agent.moments.title")}>
                <header class="stats-card-head">
                  <h2>{t("stats.agent.moments.title")}</h2>
                </header>
                <div class="stats-insights">
                  <Figure
                    label={t("stats.agent.first")}
                    value={
                      detail().firstActiveAt === null
                        ? t("stats.none")
                        : format.date(detail().firstActiveAt ?? 0, MOMENT)
                    }
                  />
                  <Figure
                    label={t("stats.agent.last")}
                    value={
                      detail().lastActiveAt === null ? t("stats.none") : format.date(detail().lastActiveAt ?? 0, MOMENT)
                    }
                  />
                  <Figure
                    label={t("stats.agent.busiestDay")}
                    value={
                      detail().busiestWeekday ? statsWeekday(detail().busiestWeekday?.day ?? 0, text) : t("stats.none")
                    }
                    detail={
                      detail().busiestWeekday
                        ? statsCount("stats.count.actions", detail().busiestWeekday?.count ?? 0, text)
                        : undefined
                    }
                  />
                  <Figure
                    label={t("stats.agent.peakHour")}
                    value={detail().peakHour ? statsHour(detail().peakHour?.hour ?? 0, text) : t("stats.none")}
                    detail={
                      detail().peakHour
                        ? statsCount("stats.count.actions", detail().peakHour?.count ?? 0, text)
                        : undefined
                    }
                  />
                  <Figure label={t("stats.agent.time")} value={statsDuration(detail().durationMs, text)} />
                  <Figure label={t("stats.agent.skills")} value={format.number(detail().skillLoads)} />
                </div>
              </section>
            </div>

            <section class="stats-card" aria-label={t("stats.agent.daily")}>
              <header class="stats-card-head">
                <h2>{t("stats.agent.daily")}</h2>
              </header>
              <div class="stats-range-view" data-range={detail().range}>
                <Show when={detail().range === "all"} fallback={<StatsBarChart days={detail().days} />}>
                  <StatsHeatmap days={detail().days} />
                </Show>
              </div>
            </section>
          </div>
        )}
      </Show>
    </section>
  );
}
