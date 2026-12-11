import type { MarionStatsAgent, MarionStatsAgentDetail, MarionStatsRole } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { ArrowLeft, Button, Code, ErrorReference, IconButton, ListChecks, MessageCircle } from "@marion/ui";
import { createMemo, Match, onSettled, Show, Switch } from "solid-js";
import type { AgentProfile } from "../../data";
import { useText } from "../../text";
import {
  StatsAvatar,
  StatsChartCard,
  StatsDots,
  StatsFigure,
  StatsModelIdMark,
  StatsOverview,
  StatsProviderMark,
  StatsRatio,
  StatsRhythmCard,
  type StatsShareRow,
  StatsShareTable,
  StatsSpark,
  StatsTabbedCard,
  statsModelId,
  statsProviderName,
} from "./StatsDashboard";
import {
  statsBucket,
  statsColumns,
  statsCount,
  statsDuration,
  statsProviderShown,
  statsSeriesColors,
  statsShares,
  statsSharesOf,
  statsTokens,
} from "./stats-view";

export interface StatsAgentDetailProps {
  agent: MarionStatsAgent;
  live: AgentProfile | undefined;
  detail: MarionStatsAgentDetail | null;
  phase: "loading" | "ready" | "error";
  errorReference: string | null;
  leaving: boolean;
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

function isRole(value: string): value is MarionStatsRole {
  return Object.hasOwn(ROLE_LABELS, value);
}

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

export function StatsAgentDetail(props: StatsAgentDetailProps) {
  const text = useText();
  const { t, format } = text;
  const name = () => props.live?.name ?? props.agent.name;
  const tokens = (value: number) => statsTokens(value, text);
  const local = () => t("stats.providers.local");
  const providers = createMemo(() =>
    (props.detail?.providers ?? []).filter((provider) =>
      statsProviderShown(provider.provider, provider.tokens.total, provider.turns),
    ),
  );
  const providerShares = createMemo(() => statsShares(providers().map((provider) => provider.tokens.total)));
  const roles = createMemo(() => props.detail?.roles ?? []);
  const roleShares = createMemo(() => statsShares(roles().map((role) => role.turns)));
  const models = createMemo(() => (props.detail?.models ?? []).slice(0, 8));
  const modelShares = createMemo(() =>
    statsSharesOf(
      models().map((model) => model.tokens.total),
      providers().reduce((sum, provider) => sum + provider.tokens.total, 0),
    ),
  );
  const color = createMemo(() =>
    statsSeriesColors([
      ...providers().map((provider) => provider.provider),
      ...(props.detail?.days ?? []).flatMap((day) => day.providers.map((entry) => entry.provider)),
    ]),
  );
  const roleRows = createMemo<StatsShareRow[]>(() =>
    roles().map((role, index) => ({
      key: role.role,
      accent: ROLE_ACCENTS[role.role],
      mark: role.role,
      name: t(ROLE_LABELS[role.role]),
      cells: [tokens(role.tokens.total), statsDuration(role.durationMs, text)],
      value: role.turns,
      valueText: format.number(role.turns),
      share: roleShares()[index] ?? 0,
    })),
  );
  const modelRows = createMemo<StatsShareRow[]>(() =>
    models().map((model, index) => ({
      key: statsModelId(model.provider, model.model),
      accent: color()(model.provider),
      mark: statsModelId(model.provider, model.model),
      name: model.label || model.model || t("stats.models.unknown"),
      cells: [format.number(model.turns)],
      value: model.tokens.total,
      valueText: tokens(model.tokens.total),
      share: modelShares()[index] ?? 0,
    })),
  );
  const providerRows = createMemo<StatsShareRow[]>(() =>
    providers().map((provider, index) => ({
      key: provider.provider,
      accent: color()(provider.provider),
      mark: provider.provider,
      name: statsProviderName(provider.provider, local()),
      cells: [format.number(provider.turns)],
      value: provider.tokens.total,
      valueText: tokens(provider.tokens.total),
      share: providerShares()[index] ?? 0,
    })),
  );
  const sparkColumns = createMemo(() => {
    const days = props.detail?.days ?? [];
    return statsColumns(days, statsBucket(days.length));
  });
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
            <StatsOverview label={t("stats.overview.label")}>
              <StatsFigure
                label={t("stats.agent.turns")}
                value={format.number(detail().turns)}
                detail={t("stats.agent.turnsDetail", { messages: format.number(detail().userMessages) })}
              >
                <StatsSpark values={sparkColumns().map((column) => column.day.runs)} />
              </StatsFigure>
              <StatsFigure
                label={t("stats.agent.tokens")}
                value={tokens(detail().tokens.total)}
                detail={t("stats.kpi.tokensDetail", {
                  input: tokens(detail().tokens.input),
                  output: tokens(detail().tokens.output),
                })}
              >
                <StatsSpark values={sparkColumns().map((column) => column.day.tokens)} />
              </StatsFigure>
              <StatsFigure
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
                    : t("stats.highlights.successNone")
                }
              >
                <StatsRatio value={detail().completionRate} />
              </StatsFigure>
              <StatsFigure
                label={t("stats.agent.activeDays")}
                value={format.number(detail().activeDays)}
                detail={t("stats.agent.activeDaysDetail", {
                  best: statsCount("stats.count.days", detail().longestStreak, text),
                })}
              >
                <StatsDots days={detail().days} active={(day) => day.messages + day.runs > 0} />
              </StatsFigure>
            </StatsOverview>

            <StatsChartCard
              title={t("stats.agent.daily")}
              days={detail().days}
              range={detail().range}
              color={color()}
              order={1}
            />

            <section
              class="stats-card stats-rise"
              style={{ "--stats-order": "2" }}
              aria-label={t("stats.agent.roles.title")}
            >
              <header class="stats-card-head">
                <span class="stats-card-title">
                  <h2>{t("stats.agent.roles.title")}</h2>
                  <span>{t("stats.agent.roles.detail")}</span>
                </span>
              </header>
              <StatsShareTable
                label={t("stats.agent.roles.title")}
                head={t("stats.table.role")}
                columns={[t("stats.table.tokens"), t("stats.table.time")]}
                valueHead={t("stats.table.turns")}
                empty={t("stats.providers.empty")}
                rows={roleRows()}
                renderMark={(id) => (isRole(id) ? <RoleMark role={id} /> : null)}
              />
            </section>

            <StatsTabbedCard
              title={t("stats.providers.title")}
              detail={t("stats.agent.providers.detail")}
              tabsLabel={t("stats.providers.tabs")}
              order={3}
              tabs={[
                { value: "providers", label: t("stats.providers.tab.providers") },
                ...(models().length > 0 ? [{ value: "models", label: t("stats.providers.tab.models") }] : []),
              ]}
            >
              {(tab) => (
                <div class="stats-range-view" data-tab={tab()}>
                  <Switch>
                    <Match when={tab() === "models"}>
                      <StatsShareTable
                        label={t("stats.providers.tab.models")}
                        head={t("stats.table.model")}
                        columns={[t("stats.table.turns")]}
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
                        columns={[t("stats.table.turns")]}
                        valueHead={t("stats.table.tokens")}
                        empty={t("stats.providers.empty")}
                        rows={providerRows()}
                        renderMark={(id) => <StatsProviderMark provider={id} />}
                      />
                    </Match>
                  </Switch>
                </div>
              )}
            </StatsTabbedCard>

            <div class="stats-split">
              <StatsRhythmCard
                weekdayCounts={detail().weekdayCounts}
                hourCounts={detail().hourCounts}
                busiest={detail().busiestWeekday}
                peak={detail().peakHour}
                order={4}
              />
              <section
                class="stats-card stats-rise"
                style={{ "--stats-order": "5" }}
                aria-label={t("stats.agent.moments.title")}
              >
                <header class="stats-card-head">
                  <span class="stats-card-title">
                    <h2>{t("stats.agent.moments.title")}</h2>
                  </span>
                </header>
                <div class="stats-moments">
                  <StatsFigure
                    label={t("stats.agent.first")}
                    value={
                      detail().firstActiveAt === null
                        ? t("stats.none")
                        : format.date(detail().firstActiveAt ?? 0, MOMENT)
                    }
                  />
                  <StatsFigure
                    label={t("stats.agent.last")}
                    value={
                      detail().lastActiveAt === null ? t("stats.none") : format.date(detail().lastActiveAt ?? 0, MOMENT)
                    }
                  />
                  <StatsFigure label={t("stats.agent.time")} value={statsDuration(detail().durationMs, text)} />
                  <StatsFigure label={t("stats.agent.skills")} value={format.number(detail().skillLoads)} />
                </div>
              </section>
            </div>
          </div>
        )}
      </Show>
    </section>
  );
}
