import {
  analyticsRange,
  type ClientAgentSummary,
  type HostAnalytics,
  type HostAnalyticsInput,
  modelLabelOrId,
  WORKFLOWS_USAGE_ID,
} from "@marion/contracts/ipc";
import { OTHER_PROVIDERS_KEY } from "@marion/contracts/provider-visibility";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  ErrorReference,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SlidingTabs,
} from "@marion/ui";
import { ContentFlow, ContentSwap } from "@marion/ui/content-stage";
import { AgentUsageReport } from "@marion/ui/features/usage/AgentUsageReport";
import { PlanLimitsBreakdown, type PlanLimitsBreakdownProps } from "@marion/ui/features/usage/PlanLimitsBreakdown";
import { UsageRefreshButton } from "@marion/ui/features/usage/UsageRefreshButton";
import {
  type UsageAgentLabel,
  type UsageMetric,
  type UsagePeriod,
  usageMetricLabels,
  usageMetrics,
  usagePeriodDays,
  usagePeriodLabels,
  usagePeriods,
  usageProviderName,
} from "@marion/ui/features/usage/usage-format";
import { usageShownResult } from "@marion/ui/features/usage/usage-visibility";
import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createStore, For, onSettled, Show } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { createBackgroundRefresh } from "./background-refresh";
import { createLatestLoad } from "./latest-load";
import { type UsagePort, usagePort } from "./usage-port";

interface AgentUsagePanelProps {
  agentId?: string | undefined;
  agentName?: string;
  serverId: string;
  hostName: string;
  onBack: () => void;
  port?: UsagePort;
  machine?: JSX.Element;
  planLimits?: PlanLimitsBreakdownProps | undefined;
}
interface UsageState {
  range: HostAnalyticsInput;
  metric: UsageMetric;
  period: UsagePeriod;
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
const rememberedReports = new Map<string, UsageReport>();

interface UsageChoice {
  agentId: string | undefined;
  metric: UsageMetric;
  period: UsagePeriod;
}

const FIRST_CHOICE: UsageChoice = { agentId: undefined, metric: "cost", period: "30d" };
const keptChoices = new Map<string, UsageChoice>();

function reportKey(request: UsageRequest): string {
  const { agentId, startDate, endDate } = request.range;
  return JSON.stringify([request.serverId, agentId ?? "", startDate, endDate]);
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

function usageRange(days: number, agentId: string | undefined): HostAnalyticsInput {
  const { startDate, endDate, timeZone } = analyticsRange("", days);
  return agentId === undefined ? { startDate, endDate, timeZone } : { startDate, endDate, timeZone, agentId };
}

export function AgentUsagePanel(props: AgentUsagePanelProps) {
  const { t } = useText();
  const port = () => props.port ?? usagePort();
  const kept = () => keptChoices.get(props.serverId) ?? FIRST_CHOICE;
  const keep = (change: Partial<UsageChoice>) => keptChoices.set(props.serverId, { ...kept(), ...change });
  const first = kept();
  const initialRange = usageRange(usagePeriodDays[first.period], props.agentId ?? first.agentId);
  const [state, setState] = createStore<UsageState>({
    range: initialRange,
    metric: first.metric,
    period: first.period,
  });
  let loadedServer = props.serverId;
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
    keepPrevious: (request) => request.serverId === loadedServer,
    initial: { serverId: props.serverId, range: initialRange },
  });
  const agents = () => reports.state.value?.agents ?? [];
  const loading = () => reports.state.phase === "loading";
  function load(range: HostAnalyticsInput, serverId: string): void {
    void reports.load({ serverId, range: { ...range } });
    loadedServer = serverId;
  }
  const showAgent = (agentId: string | undefined) => {
    setState((draft) => {
      if (agentId === undefined) delete draft.range.agentId;
      else draft.range.agentId = agentId;
    });
  };
  createEffect(
    () => [props.agentId, props.serverId] as const,
    ([agentId]) => showAgent(agentId ?? kept().agentId),
    { defer: true },
  );
  createEffect(
    () => {
      const report = reports.state.value;
      const agentId = state.range.agentId;
      if (!report || report.serverId !== props.serverId || agentId === undefined) return false;
      if (agentId === props.agentId || agentId === WORKFLOWS_USAGE_ID) return false;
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
      [state.range.agentId, props.serverId, state.range.startDate, state.range.endDate, state.range.timeZone] as const,
    ([agentId, serverId, startDate, endDate, timeZone]) => {
      const range: HostAnalyticsInput =
        agentId === undefined ? { startDate, endDate, timeZone } : { startDate, endDate, timeZone, agentId };
      load(range, serverId);
    },
  );
  onSettled(() => {
    const refresh = createBackgroundRefresh(() => reports.refresh());
    const unsubscribe = port().agent.onScopedEvent(({ serverId, event }) => {
      if (
        serverId === props.serverId &&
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
      name: agent?.name ?? (id === props.agentId ? props.agentName : undefined) ?? id,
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
  const showMetric = (metric: UsageMetric) => {
    keep({ metric });
    setState((draft) => {
      draft.metric = metric;
    });
  };
  const headerFrame = createPageHeaderFrame();
  return (
    <section class="agent-usage" aria-label={t("usage.panel.label")}>
      <PageHeader
        class="agent-usage-header"
        title={t("usage.panel.title")}
        hostName={props.hostName}
        onBack={props.onBack}
        frame={headerFrame()}
      >
        <div class="agent-usage-controls">
          {props.machine}
          <UsageRefreshButton
            label={t("usage.panel.refresh")}
            busy={loading() || props.planLimits?.loading === true}
            onClick={() => {
              load(state.range, props.serverId);
              props.planLimits?.onRefresh?.();
            }}
          />
        </div>
      </PageHeader>
      <ContentFlow class="agent-usage-body" busy={loading()}>
        <Show when={props.planLimits}>{(limits) => <PlanLimitsBreakdown {...limits()} />}</Show>
        <div class="agent-usage-filters">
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
            <SelectTrigger aria-label={t("usage.panel.agents")} size="sm">
              <SelectValue<string>>
                {(selection) =>
                  selection.selectedOption() === "all"
                    ? t("usage.panel.allAgents")
                    : agentLabel(selection.selectedOption().slice(6)).name
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
          <UsageTabs
            label={t("usage.panel.metric")}
            options={usageMetrics}
            optionLabels={usageMetricLabels}
            value={state.metric}
            onChange={showMetric}
          />
          <UsageTabs
            label={t("usage.panel.period")}
            options={usagePeriods}
            optionLabels={usagePeriodLabels}
            value={state.period}
            onChange={(value) => {
              keep({ period: value });
              setState((draft) => {
                draft.period = value;
                draft.range = usageRange(usagePeriodDays[value], draft.range.agentId);
              });
            }}
          />
        </div>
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
            <Button variant="secondary" size="sm" onClick={() => load(state.range, props.serverId)}>
              {t("common.retry")}
            </Button>
          </div>
        </Show>
        <Show when={reports.state.value?.serverId === props.serverId ? reports.state.value : null}>
          {(report) => (
            <ContentSwap view={`${state.metric}:${report().view}`}>
              <Show
                when={report().result}
                fallback={
                  <p class="agent-usage-notice" role="status">
                    {t("usage.panel.unsupported")}
                  </p>
                }
              >
                {(result) => (
                  <AgentUsageReport
                    result={usageShownResult(result(), agentStatus().providers)}
                    metric={state.metric}
                    agentLabel={agentLabel}
                    modelName={modelName}
                    onShowTokens={() => showMetric("tokens")}
                  />
                )}
              </Show>
            </ContentSwap>
          )}
        </Show>
      </ContentFlow>
    </section>
  );
}

function UsageTabs<Value extends string>(props: {
  label: string;
  options: readonly Value[];
  optionLabels: Record<Value, AppTextKey>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const { t } = useText();
  const optionLabel = (value: Value): AppTextKey => props.optionLabels[value];
  return (
    <SlidingTabs.Root
      value={props.value}
      onChange={(value) => {
        const next = props.options.find((option) => option === value);
        if (next && next !== props.value) props.onChange(next);
      }}
    >
      <SlidingTabs.List aria-label={props.label}>
        <For each={props.options}>
          {(option) => <SlidingTabs.Trigger value={option}>{t(optionLabel(option))}</SlidingTabs.Trigger>}
        </For>
      </SlidingTabs.List>
    </SlidingTabs.Root>
  );
}
