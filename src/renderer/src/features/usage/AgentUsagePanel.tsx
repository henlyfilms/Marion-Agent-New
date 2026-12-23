import {
  analyticsRange,
  type ClientAgentSummary,
  type HostAnalytics,
  type HostAnalyticsInput,
  modelLabelOrId,
  WORKFLOWS_USAGE_ID,
} from "@marion/contracts/ipc";
import { OTHER_PROVIDERS_KEY } from "@marion/contracts/provider-visibility";
import {
  Bot,
  Button,
  ErrorReference,
  MotionTooltip,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Server,
  SlidersHorizontal,
} from "@marion/ui";
import { ContentFlow, ContentSwap } from "@marion/ui/content-stage";
import { formatUsageRefreshedAt } from "@marion/ui/features/account/AccountUsageDetails";
import type { AccountUsageProviderRow } from "@marion/ui/features/account/account-usage-view";
import { AgentUsageReport } from "@marion/ui/features/usage/AgentUsageReport";
import { type BillingAccount, type BillingLinks, BillingView } from "@marion/ui/features/usage/BillingView";
import { type UsageLimitsActions, UsageLimitsPooled } from "@marion/ui/features/usage/UsageLimitsPooled";
import { UsageProviderFilter } from "@marion/ui/features/usage/UsageProviderFilter";
import { UsageQuotaStrip } from "@marion/ui/features/usage/UsageQuotaStrip";
import { UsageRefreshButton } from "@marion/ui/features/usage/UsageRefreshButton";
import { UsageTabs } from "@marion/ui/features/usage/UsageTabs";
import {
  type UsageAgentLabel,
  type UsageMetric,
  type UsagePeriod,
  type UsageView,
  usagePeriodLabels,
  usagePeriods,
  usageProviderName,
  usageRequestDays,
  usageViewLabels,
  usageViews,
} from "@marion/ui/features/usage/usage-format";
import { usagePanelSince, usageSpendOf } from "@marion/ui/features/usage/usage-panel-model";
import { usageShownResult } from "@marion/ui/features/usage/usage-visibility";
import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createStore, onCleanup, onSettled, Show, snapshot } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { createBackgroundRefresh } from "./background-refresh";
import { type BillingController, createBillingController } from "./billing-controller";
import { createLatestLoad } from "./latest-load";
import { type UsagePort, usagePort } from "./usage-port";

export interface UsagePanelLimits {
  rows: readonly AccountUsageProviderRow[];
  loading: boolean;
  error: string | null;
  lastRefreshedAt: number | null;
  onRefresh: () => void;
  actions: UsageLimitsActions | null;
}

export interface UsagePanelEnvironment {
  id: string;
  name: string;
}

interface AgentUsagePanelProps {
  agentId?: string | undefined;
  agentName?: string;
  serverId: string;
  hostName: string;
  onBack: () => void;
  port?: UsagePort;
  machine?: JSX.Element;
  limits?: UsagePanelLimits | undefined;
  environments?: readonly UsagePanelEnvironment[] | undefined;
  onEnvironment?: ((serverId: string) => void) | undefined;
  onSetPrices?: ((model?: string) => void) | undefined;
  covered?: boolean | undefined;
  billingRequested?: BillingAccount | boolean | undefined;
  onBillingShown?: (() => void) | undefined;
  onOpenApp?: ((appId: string) => void) | undefined;
  onOpenProviders?: (() => void) | undefined;
  onOpenLifeSettings?: (() => void) | undefined;
}

interface UsageState {
  range: HostAnalyticsInput;
  metric: UsageMetric;
  period: UsagePeriod;
  view: UsageView;
  hiddenProviders: string[];
}

interface UsageRequest {
  serverId: string;
  range: HostAnalyticsInput;
}

interface UsageReport {
  view: string;
  serverId: string;
  result: HostAnalytics | null;
  agents: ClientAgentSummary[];
}

const MAX_REMEMBERED_REPORTS = 24;
const CLOCK_MS = 60_000;
const rememberedReports = new Map<string, UsageReport>();

interface UsageChoice {
  agentId: string | undefined;
  metric: UsageMetric;
  period: UsagePeriod;
  hiddenProviders: string[];
}

const FIRST_CHOICE: UsageChoice = {
  agentId: undefined,
  metric: "cost",
  period: "30d",
  hiddenProviders: [],
};
const keptChoices = new Map<string, UsageChoice>();

function reportKey(request: UsageRequest): string {
  const { agentId, startDate, endDate, since } = request.range;
  return JSON.stringify([request.serverId, agentId ?? "", startDate, endDate, since ?? ""]);
}

function rememberReport(request: UsageRequest, report: UsageReport): void {
  const key = reportKey(request);
  rememberedReports.delete(key);
  rememberedReports.set(key, report);
  while (rememberedReports.size > MAX_REMEMBERED_REPORTS) {
    const oldest = rememberedReports.keys().next().value;
    if (oldest === undefined) break;
    rememberedReports.delete(oldest);
  }
}

function usageRange(period: UsagePeriod, agentId: string | undefined): HostAnalyticsInput {
  const { startDate, endDate, timeZone } = analyticsRange("", usageRequestDays(period));
  const window = period === "24h" ? { since: usagePanelSince(Date.now()) } : {};
  return agentId === undefined
    ? { startDate, endDate, timeZone, ...window }
    : { startDate, endDate, timeZone, ...window, agentId };
}

export function AgentUsagePanel(props: AgentUsagePanelProps) {
  const target = createMemo(() => ({ serverId: props.serverId, agentId: props.agentId }), {
    equals: (a, b) => a.serverId === b.serverId && a.agentId === b.agentId,
  });
  return (
    <Show when={target()} keyed>
      {(selection) => usageForTarget(props, selection)}
    </Show>
  );
}

interface BillingHistoryView {
  account: BillingAccount | null;
  reveal: boolean;
}

function BillingPanel(props: {
  billing: BillingController;
  links: BillingLinks;
  history: BillingHistoryView;
  onHistory: (history: BillingHistoryView) => void;
}) {
  const { t } = useText();
  return (
    <>
      <Show when={props.billing.state.failed}>
        <p class="agent-usage-notice" role="alert">
          {t("billing.loadFailed")}
          <ErrorReference reference={props.billing.state.errorReference} />
        </p>
      </Show>
      <Show
        when={props.billing.state.overview}
        fallback={
          <Show when={!props.billing.state.failed}>
            <p class="agent-usage-notice" role="status">
              {t("billing.reading")}
            </p>
          </Show>
        }
      >
        {(overview) => (
          <BillingView
            overview={overview()}
            agents={props.billing.state.agents}
            refreshing={props.billing.state.refreshing}
            actions={props.billing.actions}
            links={props.links}
            account={props.history.account}
            revealPayments={props.history.reveal}
            onAccount={(account) => props.onHistory({ account, reveal: false })}
            onPaymentsRevealed={() => props.onHistory({ ...props.history, reveal: false })}
          />
        )}
      </Show>
    </>
  );
}

function usageForTarget(props: AgentUsagePanelProps, target: Pick<AgentUsagePanelProps, "serverId" | "agentId">) {
  const text = useText();
  const { t } = text;
  const port = () => props.port ?? usagePort();
  const kept = () => keptChoices.get(target.serverId) ?? FIRST_CHOICE;
  const keep = (change: Partial<UsageChoice>) => keptChoices.set(target.serverId, { ...kept(), ...change });
  const first = kept();
  const initialRange = usageRange(first.period, target.agentId ?? first.agentId);
  const [state, setState] = createStore<UsageState>({
    range: initialRange,
    metric: first.metric,
    period: first.period,
    view: "overview",
    hiddenProviders: [...first.hiddenProviders],
  });
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
  onCleanup(() => window.clearInterval(clock));
  const reports = createLatestLoad<UsageRequest, UsageReport>({
    run: async (request) => {
      const [result, agents] = await Promise.all([
        port().agent.getHostAnalytics({ ...request.range }, request.serverId),
        port().agent.listAgents(request.serverId),
      ]);
      return { view: reportKey(request), serverId: request.serverId, result, agents };
    },
    remembered: (request) => rememberedReports.get(reportKey(request)) ?? null,
    remember: rememberReport,
    initial: { serverId: target.serverId, range: initialRange },
  });
  const billing = createBillingController(port);
  const [history, setHistory] = createSignal<BillingHistoryView>({ account: null, reveal: false });
  const billingLinks: BillingLinks = {
    openUrl: (url) => void port().openUrl(url),
    get openGmail() {
      const open = props.onOpenApp;
      return open && (() => open("gmail"));
    },
    get openProviders() {
      return props.onOpenProviders;
    },
    get openLifeSettings() {
      return props.onOpenLifeSettings;
    },
  };
  const agents = () => reports.state.value?.agents ?? [];
  const loading = () => reports.state.phase === "loading";
  function load(range: HostAnalyticsInput): Promise<void> {
    setNow(Date.now());
    return reports.load({ serverId: target.serverId, range: { ...range } });
  }
  const showAgent = (agentId: string | undefined) => {
    setState((draft) => {
      if (agentId === undefined) delete draft.range.agentId;
      else draft.range.agentId = agentId;
    });
  };
  createEffect(
    () => {
      const report = reports.state.value;
      const agentId = state.range.agentId;
      if (!report || report.serverId !== target.serverId || agentId === undefined) return false;
      if (agentId === target.agentId || agentId === WORKFLOWS_USAGE_ID) return false;
      return !report.agents.some((agent) => agent.id === agentId);
    },
    (missing) => {
      if (!missing) return;
      keep({ agentId: undefined });
      showAgent(undefined);
    },
  );
  createEffect(
    () =>
      [
        state.range.agentId,
        state.range.startDate,
        state.range.endDate,
        state.range.timeZone,
        state.range.since,
      ] as const,
    ([agentId, startDate, endDate, timeZone, since]) => {
      const window = since === undefined ? {} : { since };
      const range: HostAnalyticsInput =
        agentId === undefined
          ? { startDate, endDate, timeZone, ...window }
          : { startDate, endDate, timeZone, ...window, agentId };
      void load(range);
    },
  );
  const billingShown = createMemo(() => state.view === "billing" && !props.covered);
  createEffect(billingShown, (shown) => (shown ? billing.watch() : undefined));
  onSettled(() => {
    const refresh = createBackgroundRefresh(() =>
      state.period === "24h" ? load(usageRange(state.period, state.range.agentId)) : reports.refresh(),
    );
    const unsubscribe = port().agent.onScopedEvent(({ serverId, event }) => {
      if (
        serverId === target.serverId &&
        event.type === "turn-completed" &&
        (!state.range.agentId || event.agentId === state.range.agentId)
      )
        refresh.request();
    });
    return () => {
      refresh.dispose();
      unsubscribe();
    };
  });
  const agentLabel = (id: string): UsageAgentLabel => {
    if (id === WORKFLOWS_USAGE_ID) return { name: t("usage.panel.workflows"), provider: "" };
    const agent = agents().find((candidate) => candidate.id === id);
    return {
      name: agent?.name ?? (id === target.agentId ? props.agentName : undefined) ?? id,
      provider: agent?.provider ?? "",
    };
  };
  const { modelOptions, agentStatus } = useAgents();
  const modelName = (provider: string, model: string) =>
    provider === OTHER_PROVIDERS_KEY
      ? usageProviderName(provider)
      : modelLabelOrId(
          model,
          modelOptions().find((option) => option.provider === provider && option.id === model)?.name,
        );
  const shownResult = createMemo(() => {
    const report = reports.state.value;
    return report?.serverId === target.serverId && report.result
      ? usageShownResult(snapshot(report.result), agentStatus().providers)
      : null;
  });
  const providerOptions = () => {
    const result = shownResult();
    return result ? [...new Set(usageSpendOf(result).providers.map((row) => row.provider))] : [];
  };
  const filterOptions = () => [
    ...new Set([...providerOptions(), ...(props.limits?.rows ?? []).map((row) => row.provider)]),
  ];
  const selectedAgentLabel = () =>
    state.range.agentId ? agentLabel(state.range.agentId).name : t("usage.panel.allAgents");
  const hidden = () => new Set(state.hiddenProviders);
  const shownLimitRows = (rows: readonly AccountUsageProviderRow[]) =>
    rows.filter((row) => !hidden().has(row.provider));
  const shownProviders = () => {
    const set = hidden();
    const options = providerOptions();
    return options.some((provider) => set.has(provider))
      ? new Set(options.filter((provider) => !set.has(provider)))
      : null;
  };
  const showMetric = (metric: UsageMetric) => {
    keep({ metric });
    setState((draft) => {
      draft.metric = metric;
    });
  };
  const showView = (view: UsageView) => {
    setState((draft) => {
      draft.view = view;
    });
    setNow(Date.now());
  };
  createEffect(
    () => props.billingRequested ?? false,
    (requested) => {
      if (requested === false) return;
      if (requested !== true) setHistory({ account: requested, reveal: true });
      showView("billing");
      props.onBillingShown?.();
    },
  );
  const showPeriod = (period: UsagePeriod) => {
    keep({ period });
    setState((draft) => {
      draft.period = period;
      draft.range = usageRange(period, draft.range.agentId);
    });
  };
  const refreshAll = () => {
    if (state.view === "billing") {
      void billing.actions.refresh();
      return;
    }
    if (state.view === "overview") void load(usageRange(state.period, state.range.agentId));
    props.limits?.onRefresh();
  };
  const environments = () => props.environments ?? [];
  const headerFrame = createPageHeaderFrame();
  return (
    <section class="agent-usage" aria-label={t("usage.panel.label")}>
      <PageHeader class="agent-usage-header" title={t("usage.panel.title")} onBack={props.onBack} frame={headerFrame()}>
        <nav class="usage-crumbs" aria-label={t("usage.topbar.label")}>
          <span class="usage-crumb-separator" aria-hidden="true">
            /
          </span>
          <Show
            when={environments().length > 1 ? props.onEnvironment : undefined}
            fallback={<span class="usage-crumb-text">{props.hostName}</span>}
          >
            {(choose) => (
              <Select
                options={environments().map((environment) => environment.id)}
                value={target.serverId}
                onChange={(value) => {
                  if (value && value !== target.serverId) choose()(value);
                }}
                itemComponent={(itemProps) => (
                  <SelectItem item={itemProps.item}>
                    {environments().find((environment) => environment.id === itemProps.item.rawValue)?.name ??
                      itemProps.item.rawValue}
                  </SelectItem>
                )}
              >
                <MotionTooltip content={props.hostName} placement="bottom">
                  <SelectTrigger aria-label={t("usage.environment.choose")} size="sm" class="usage-crumb-select">
                    <Server aria-hidden="true" class="usage-compact-icon" />
                    <SelectValue<string>>{() => props.hostName}</SelectValue>
                  </SelectTrigger>
                </MotionTooltip>
                <SelectContent />
              </Select>
            )}
          </Show>
          <Show when={state.view !== "billing"}>
            <span class="usage-crumb-separator" aria-hidden="true">
              /
            </span>
            <UsageProviderFilter
              providers={filterOptions()}
              hidden={hidden()}
              onChange={(next) => {
                keep({ hiddenProviders: next });
                setState((draft) => {
                  draft.hiddenProviders = next;
                });
              }}
            />
          </Show>
          <Show when={state.view === "overview"}>
            <span class="usage-crumb-separator" aria-hidden="true">
              /
            </span>
            <Select
              options={[
                "all",
                ...[
                  ...new Set([
                    ...agents().map((agent) => agent.id),
                    ...(reports.state.value?.result?.agents.some((agent) => agent.agentId === WORKFLOWS_USAGE_ID)
                      ? [WORKFLOWS_USAGE_ID]
                      : []),
                    ...(state.range.agentId ? [state.range.agentId] : []),
                  ]),
                ].map((id) => `agent:${id}`),
              ]}
              value={state.range.agentId ? `agent:${state.range.agentId}` : "all"}
              onChange={(value) => {
                if (!value) return;
                const agentId = value === "all" ? undefined : value.slice(6);
                keep({ agentId });
                showAgent(agentId);
              }}
              itemComponent={(itemProps) => (
                <SelectItem item={itemProps.item}>
                  {itemProps.item.rawValue === "all"
                    ? t("usage.panel.allAgents")
                    : agentLabel(itemProps.item.rawValue.slice(6)).name}
                </SelectItem>
              )}
            >
              <MotionTooltip content={selectedAgentLabel()} placement="bottom">
                <SelectTrigger
                  aria-label={t("usage.panel.agents")}
                  size="sm"
                  class="usage-crumb-select"
                  data-filtered={state.range.agentId ? "" : undefined}
                >
                  <Bot aria-hidden="true" class="usage-compact-icon" />
                  <SelectValue<string>>{selectedAgentLabel}</SelectValue>
                </SelectTrigger>
              </MotionTooltip>
              <SelectContent />
            </Select>
          </Show>
        </nav>
        <div class="agent-usage-controls">
          <Show when={state.view === "overview"}>
            <UsageTabs
              class="usage-period-tabs"
              label={t("usage.panel.period")}
              options={usagePeriods}
              optionLabels={usagePeriodLabels}
              value={state.period}
              onChange={showPeriod}
            />
            <Select
              class="usage-period-select"
              options={[...usagePeriods]}
              value={state.period}
              onChange={(value) => {
                const next = usagePeriods.find((period) => period === value);
                if (next) showPeriod(next);
              }}
              itemComponent={(itemProps) => (
                <SelectItem item={itemProps.item}>{t(usagePeriodLabels[itemProps.item.rawValue])}</SelectItem>
              )}
            >
              <SelectTrigger aria-label={t("usage.panel.period")} size="sm" class="usage-crumb-select">
                <SelectValue<UsagePeriod>>
                  {(selection) => t(usagePeriodLabels[selection.selectedOption()])}
                </SelectValue>
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Show>
          <UsageTabs
            label={t("usage.view.label")}
            options={usageViews}
            optionLabels={usageViewLabels}
            value={state.view}
            onChange={showView}
          />
          {props.machine}
          <UsageRefreshButton
            label={t("usage.panel.refresh")}
            busy={state.view === "billing" ? billing.state.refreshing : loading() || props.limits?.loading === true}
            onClick={refreshAll}
          />
          <Show when={props.onSetPrices}>
            {(setPrices) => (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                class="usage-prices-button"
                aria-label={t("usage.prices.open")}
                onClick={() => setPrices()()}
              >
                <SlidersHorizontal aria-hidden="true" />
                <span class="usage-prices-label" aria-hidden="true">
                  {t("usage.prices.open")}
                </span>
              </Button>
            )}
          </Show>
        </div>
      </PageHeader>
      <ContentFlow class="agent-usage-body" busy={loading()}>
        <Show
          when={state.view === "overview"}
          fallback={
            <Show
              when={state.view === "limits" ? props.limits : null}
              fallback={
                <Show
                  when={state.view === "limits"}
                  fallback={
                    <BillingPanel billing={billing} links={billingLinks} history={history()} onHistory={setHistory} />
                  }
                >
                  <p class="agent-usage-notice" role="status">
                    {t("usage.limits.empty")}
                  </p>
                </Show>
              }
            >
              {(limits) => (
                <div class="usage-limits-view">
                  <Show when={limits().error}>
                    {(error) => (
                      <p class="agent-usage-notice" role="alert">
                        {error()}
                      </p>
                    )}
                  </Show>
                  <UsageLimitsPooled
                    rows={shownLimitRows(limits().rows)}
                    accountName={(row) => row.name}
                    actions={limits().actions}
                    now={now()}
                    loading={limits().loading}
                  />
                  <Show when={formatUsageRefreshedAt(limits().lastRefreshedAt, now(), text)}>
                    {(refreshed) => <p class="usage-limits-note">{refreshed()}</p>}
                  </Show>
                </div>
              )}
            </Show>
          }
        >
          <Show when={props.limits?.rows}>
            {(rows) => <UsageQuotaStrip rows={shownLimitRows(rows())} now={now()} onOpen={() => showView("limits")} />}
          </Show>
          <Show when={loading() && !reports.state.value}>
            <div class="agent-usage-loading" role="status">
              <span>{t("usage.panel.loading")}</span>
              <div class="agent-usage-placeholder" />
            </div>
          </Show>
          <Show when={reports.state.phase === "error"}>
            <div class="agent-usage-notice">
              <p role="alert">
                {t("usage.panel.loadFailed")}
                <ErrorReference reference={reports.state.errorReference} />
              </p>
              <Button variant="secondary" size="sm" onClick={() => void load(state.range)}>
                {t("common.retry")}
              </Button>
            </div>
          </Show>
          <Show when={reports.state.value?.serverId === target.serverId ? reports.state.value : null}>
            {(report) => (
              <ContentSwap view={`${state.period}:${report().view}`}>
                <Show
                  when={shownResult()}
                  fallback={
                    <p class="agent-usage-notice" role="status">
                      {t("usage.panel.unsupported")}
                    </p>
                  }
                >
                  {(result) => (
                    <AgentUsageReport
                      result={result()}
                      metric={state.metric}
                      period={state.period}
                      providers={shownProviders()}
                      now={now()}
                      agentLabel={agentLabel}
                      modelName={modelName}
                      onMetricChange={showMetric}
                      onSetPrices={props.onSetPrices ?? null}
                    />
                  )}
                </Show>
              </ContentSwap>
            )}
          </Show>
        </Show>
      </ContentFlow>
    </section>
  );
}
