import {
  LOCAL_SERVER_ID,
  type MarionStatsAgent,
  type MarionStatsAgentDetail,
  type MarionStatsRange,
  type MarionStatsSummary,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Button, ErrorReference, SlidingTabs, toast } from "@marion/ui";
import { StatsAgentDetail } from "@marion/ui/features/stats/StatsAgentDetail";
import { StatsDashboard } from "@marion/ui/features/stats/StatsDashboard";
import { statsCount, statsRangeLabels, statsRanges, statsRangeText } from "@marion/ui/features/stats/stats-view";
import { UsageRefreshButton } from "@marion/ui/features/usage/UsageRefreshButton";
import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { useText } from "@marion/ui/text";
import { createSignal, createStore, flush, onSettled, Show } from "solid-js";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { useSettings } from "../settings/settings-context";
import { createBackgroundRefresh } from "../usage/background-refresh";
import { createLatestLoad } from "../usage/latest-load";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { createLocalMemory } from "./local-memory";
import { type StatsPort, statsPort } from "./stats-port";

interface AgentDetailRequest {
  key: string;
  range: MarionStatsRange;
}

interface AgentDetailView {
  agent: MarionStatsAgent | null;
  leaving: boolean;
}

const MAX_REMEMBERED_DETAILS = 24;
const DETAIL_EXIT_MS = 280;

const remembered: {
  range: MarionStatsRange;
  summaries: Map<MarionStatsRange, MarionStatsSummary>;
  details: Map<string, MarionStatsAgentDetail>;
  workload: WorkloadSettings | null;
} = {
  range: "30d",
  summaries: new Map(),
  details: new Map(),
  workload: null,
};

function detailKey(request: AgentDetailRequest): string {
  return JSON.stringify([request.key, request.range]);
}

function rememberDetail(request: AgentDetailRequest, detail: MarionStatsAgentDetail): void {
  const key = detailKey(request);
  remembered.details.delete(key);
  remembered.details.set(key, detail);
  const oldest = remembered.details.keys().next().value;
  if (remembered.details.size > MAX_REMEMBERED_DETAILS && oldest !== undefined) remembered.details.delete(oldest);
}

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function StatsPage(props: { onBack: () => void; port?: StatsPort }) {
  const text = useText();
  const { t, format } = text;
  const port = () => props.port ?? statsPort();
  const { agentList, agentStatus } = useAgents();
  const { selectAgent } = useNavigation();
  const { openAppSettings } = useSettings();
  const [range, setRange] = createSignal<MarionStatsRange>(remembered.range);
  const summaries = createLatestLoad<MarionStatsRange, MarionStatsSummary>({
    run: (wanted) => port().marionStats.summary({ range: wanted, timeZone: timeZone() }),
    remembered: (wanted) => remembered.summaries.get(wanted) ?? null,
    remember: (wanted, summary) => remembered.summaries.set(wanted, summary),
    initial: remembered.range,
  });
  let detailFor: string | null = null;
  const details = createLatestLoad<AgentDetailRequest, MarionStatsAgentDetail>({
    run: (wanted) => port().marionStats.agentDetail({ range: wanted.range, timeZone: timeZone(), key: wanted.key }),
    remembered: (wanted) => remembered.details.get(detailKey(wanted)) ?? null,
    remember: rememberDetail,
    keepPrevious: (wanted) => wanted.key === detailFor,
  });
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let openedFrom: HTMLElement | null = null;
  const [agentView, setAgentView] = createStore<AgentDetailView>({ agent: null, leaving: false });

  function loadDetail(agent: MarionStatsAgent, wanted: MarionStatsRange): void {
    void details.load({ key: agent.key, range: wanted });
    detailFor = agent.key;
  }

  function openAgentStats(agent: MarionStatsAgent): void {
    clearTimeout(leaveTimer);
    if (!agentView.agent) openedFrom = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAgentView((draft) => {
      draft.agent = agent;
      draft.leaving = false;
    });
    loadDetail(agent, range());
  }

  function closeAgentStats(): void {
    if (!agentView.agent || agentView.leaving) return;
    setAgentView((draft) => {
      draft.leaving = true;
    });
    leaveTimer = setTimeout(() => {
      setAgentView((draft) => {
        draft.agent = null;
        draft.leaving = false;
      });
      detailFor = null;
      details.reset();
      flush();
      const origin = openedFrom;
      openedFrom = null;
      if (origin?.isConnected) origin.focus();
    }, DETAIL_EXIT_MS);
  }

  function closeDetailOnEscape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !agentView.agent) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")) return;
    event.preventDefault();
    closeAgentStats();
  }
  const memory = createLocalMemory(() => port().marionStats);
  const [workload, setWorkload] = createSignal<WorkloadSettings | null>(remembered.workload);
  const [savingWorkload, setSavingWorkload] = createSignal(false);

  async function saveWorkload(next: WorkloadSettings): Promise<void> {
    const previous = workload();
    setWorkload(next);
    setSavingWorkload(true);
    try {
      remembered.workload = await port().marionStats.setWorkloadSettings(next);
      setWorkload(remembered.workload);
    } catch {
      setWorkload(previous);
      toast.error(t("stats.memory.saveFailed"));
    } finally {
      setSavingWorkload(false);
    }
  }

  const loading = () => summaries.state.phase === "loading";
  const rangeText = () => {
    const summary = summaries.state.value;
    return summary ? statsRangeText(summary, text) : "";
  };
  const reload = () => void summaries.load(range());

  function choose(wanted: MarionStatsRange): void {
    remembered.range = wanted;
    setRange(wanted);
    void summaries.load(wanted);
    if (agentView.agent && !agentView.leaving) loadDetail(agentView.agent, wanted);
  }

  onSettled(() => {
    void summaries.load(remembered.range);
    port()
      .marionStats.workloadSettings()
      .then(
        (settings) => {
          if (savingWorkload()) return;
          remembered.workload = settings;
          setWorkload(settings);
        },
        () => undefined,
      );
    const refresh = createBackgroundRefresh(() => {
      if (agentView.agent && !agentView.leaving) void details.refresh();
      return summaries.refresh();
    });
    const unsubscribe = port().agent.onScopedEvent(({ serverId, event }) => {
      if (serverId === LOCAL_SERVER_ID && event.type === "turn-completed") refresh.request();
    });
    window.addEventListener("keydown", closeDetailOnEscape, true);
    return () => {
      window.removeEventListener("keydown", closeDetailOnEscape, true);
      clearTimeout(leaveTimer);
      refresh.dispose();
      unsubscribe();
    };
  });

  const openChatFor = (agent: MarionStatsAgent) => {
    const agentId = agent.agentId;
    return agentId && agentList().some((candidate) => candidate.id === agentId)
      ? () => selectAgent(agentId)
      : undefined;
  };
  const headerFrame = createPageHeaderFrame();
  return (
    <section class="stats-page" aria-label={t("stats.page.label")}>
      <PageHeader class="stats-page-header" title={t("stats.page.title")} onBack={props.onBack} frame={headerFrame()}>
        <div class="stats-page-controls">
          <span class="stats-page-status" role="status">
            {rangeText()}
          </span>
          <SlidingTabs.Root
            value={range()}
            onChange={(value) => {
              const wanted = statsRanges.find((candidate) => candidate === value);
              if (wanted && wanted !== range()) choose(wanted);
            }}
          >
            <SlidingTabs.List aria-label={t("stats.range.label")}>
              <SlidingTabs.Trigger value="7d">{t(statsRangeLabels["7d"])}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="30d">{t(statsRangeLabels["30d"])}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="all">{t(statsRangeLabels.all)}</SlidingTabs.Trigger>
            </SlidingTabs.List>
          </SlidingTabs.Root>
          <UsageRefreshButton label={t("stats.refresh")} busy={loading()} onClick={reload} />
        </div>
      </PageHeader>
      <div class="stats-page-main">
        <div class="stats-page-body" aria-busy={loading() ? "true" : "false"} inert={agentView.agent !== null}>
          <Show when={loading() && !summaries.state.value}>
            <div class="stats-page-loading" role="status">
              <span>{t("stats.loading")}</span>
              <div class="stats-page-placeholder" />
              <div class="stats-page-placeholder" />
            </div>
          </Show>
          <Show when={summaries.state.phase === "error"}>
            <div class="stats-page-notice">
              <p role="alert">
                {t("stats.loadFailed")}
                <ErrorReference reference={summaries.state.errorReference} />
              </p>
              <Button variant="secondary" size="sm" onClick={reload}>
                {t("common.retry")}
              </Button>
            </div>
          </Show>
          <Show when={summaries.state.value}>
            {(summary) => (
              <>
                <StatsDashboard
                  summary={summary()}
                  agents={agentList()}
                  onOpenAgent={openAgentStats}
                  onImport={() => openAppSettings(null, "import")}
                  memory={memory()}
                  workloadSettings={workload()}
                  savingWorkload={savingWorkload()}
                  onWorkloadSettingsChange={(next) => void saveWorkload(next)}
                  providerVisibility={agentStatus().providers}
                />
                <footer class="stats-page-footer">
                  <span>{t("stats.footer.clock")}</span>
                  <span>
                    {summary().sources.importedAt
                      ? t("stats.footer.imported", {
                          messages: statsCount("stats.count.messages", summary().sources.importedMessages, text),
                          runs: statsCount("stats.count.runs", summary().sources.importedRuns, text),
                          date: format.date(Date.parse(summary().sources.importedAt ?? ""), { dateStyle: "medium" }),
                        })
                      : t("stats.footer.notImported")}
                  </span>
                  <Show when={summary().sources.localSince}>
                    {(since) => (
                      <span>
                        {t("stats.footer.local", { date: format.date(Date.parse(since()), { dateStyle: "medium" }) })}
                      </span>
                    )}
                  </Show>
                  <span>
                    {t("stats.footer.updated", {
                      time: format.date(summary().generatedAt, { hour: "numeric", minute: "2-digit" }),
                    })}
                  </span>
                </footer>
              </>
            )}
          </Show>
        </div>
        <Show when={agentView.agent}>
          {(agent) => (
            <div class="stats-agent-detail-layer" data-leaving={agentView.leaving ? "" : undefined}>
              <StatsAgentDetail
                agent={agent()}
                live={agentList().find((candidate) => candidate.id === agent().agentId)}
                detail={details.state.value}
                phase={details.state.phase}
                errorReference={details.state.errorReference}
                leaving={agentView.leaving}
                onClose={closeAgentStats}
                onRetry={() => loadDetail(agent(), range())}
                onOpenChat={openChatFor(agent())}
                providerVisibility={agentStatus().providers}
              />
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
