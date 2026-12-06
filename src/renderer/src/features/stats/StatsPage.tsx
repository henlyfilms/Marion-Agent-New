import {
  LOCAL_SERVER_ID,
  type MarionStatsAgent,
  type MarionStatsAgentDetail,
  type MarionStatsRange,
  type MarionStatsSummary,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Button, ErrorReference, IconButton, RefreshCw, SlidingTabs, toast } from "@marion/ui";
import { StatsAgentDetail } from "@marion/ui/features/stats/StatsAgentDetail";
import { StatsDashboard } from "@marion/ui/features/stats/StatsDashboard";
import { statsCount, statsRangeLabels, statsRanges, statsRangeText } from "@marion/ui/features/stats/stats-view";
import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { useText } from "@marion/ui/text";
import { errorReference } from "@marion/user-errors";
import { createSignal, createStore, flush, onSettled, Show } from "solid-js";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { useSettings } from "../settings/settings-context";
import { createBackgroundRefresh } from "../usage/background-refresh";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { createLocalMemory } from "./local-memory";
import { type StatsPort, statsPort } from "./stats-port";

interface StatsState {
  range: MarionStatsRange;
  summary: MarionStatsSummary | null;
  phase: "loading" | "ready" | "error";
  errorReference: string | null;
}

interface AgentDetailState {
  agent: MarionStatsAgent | null;
  detail: MarionStatsAgentDetail | null;
  phase: "loading" | "ready" | "error";
  errorReference: string | null;
  leaving: boolean;
}

const DETAIL_EXIT_MS = 280;

const remembered: { range: MarionStatsRange; summaries: Map<MarionStatsRange, MarionStatsSummary> } = {
  range: "30d",
  summaries: new Map(),
};

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function StatsPage(props: { onBack: () => void; port?: StatsPort }) {
  const text = useText();
  const { t, format } = text;
  const port = () => props.port ?? statsPort();
  const { agentList } = useAgents();
  const { selectAgent } = useNavigation();
  const { openAppSettings } = useSettings();
  const [state, setState] = createStore<StatsState>({
    range: remembered.range,
    summary: remembered.summaries.get(remembered.range) ?? null,
    phase: "loading",
    errorReference: null,
  });
  let generation = 0;
  let detailGeneration = 0;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let openedFrom: HTMLElement | null = null;
  const [agentView, setAgentView] = createStore<AgentDetailState>({
    agent: null,
    detail: null,
    phase: "loading",
    errorReference: null,
    leaving: false,
  });

  async function loadDetail(
    agent: MarionStatsAgent | null,
    background = false,
    range: MarionStatsRange = state.range,
  ): Promise<void> {
    if (!agent) return;
    const request = ++detailGeneration;
    if (!background)
      setAgentView((draft) => {
        draft.phase = "loading";
      });
    try {
      const detail = await port().marionStats.agentDetail({ range, timeZone: timeZone(), key: agent.key });
      if (request !== detailGeneration) return;
      setAgentView((draft) => {
        draft.detail = detail;
        draft.phase = "ready";
        draft.errorReference = null;
      });
    } catch (error) {
      if (request !== detailGeneration || (background && agentView.detail)) return;
      setAgentView((draft) => {
        draft.phase = "error";
        draft.errorReference = errorReference(error);
      });
    }
  }

  function openAgentStats(agent: MarionStatsAgent): void {
    clearTimeout(leaveTimer);
    if (!agentView.agent) openedFrom = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAgentView((draft) => {
      draft.agent = agent;
      draft.detail = null;
      draft.leaving = false;
      draft.errorReference = null;
    });
    void loadDetail(agent);
  }

  function closeAgentStats(): void {
    if (!agentView.agent || agentView.leaving) return;
    detailGeneration++;
    setAgentView((draft) => {
      draft.leaving = true;
    });
    leaveTimer = setTimeout(() => {
      setAgentView((draft) => {
        draft.agent = null;
        draft.detail = null;
        draft.leaving = false;
      });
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
  const [workload, setWorkload] = createSignal<WorkloadSettings | null>(null);
  const [savingWorkload, setSavingWorkload] = createSignal(false);

  async function saveWorkload(next: WorkloadSettings): Promise<void> {
    const previous = workload();
    setWorkload(next);
    setSavingWorkload(true);
    try {
      setWorkload(await port().marionStats.setWorkloadSettings(next));
    } catch {
      setWorkload(previous);
      toast.error(t("stats.memory.saveFailed"));
    } finally {
      setSavingWorkload(false);
    }
  }

  async function load(background = false, range = remembered.range): Promise<void> {
    const request = ++generation;
    if (!background)
      setState((draft) => {
        draft.phase = "loading";
      });
    try {
      const summary = await port().marionStats.summary({ range, timeZone: timeZone() });
      if (request !== generation) return;
      remembered.summaries.set(range, summary);
      setState((draft) => {
        draft.summary = summary;
        draft.phase = "ready";
        draft.errorReference = null;
      });
    } catch (error) {
      if (request !== generation || (background && state.summary)) return;
      setState((draft) => {
        draft.phase = "error";
        draft.errorReference = errorReference(error);
      });
    }
  }

  function choose(range: MarionStatsRange): void {
    remembered.range = range;
    setState((draft) => {
      draft.range = range;
      draft.summary = remembered.summaries.get(range) ?? draft.summary;
    });
    void load(false, range);
    if (!agentView.leaving) void loadDetail(agentView.agent, false, range);
  }

  onSettled(() => {
    void load();
    port()
      .marionStats.workloadSettings()
      .then(
        (settings) => {
          if (!savingWorkload()) setWorkload(settings);
        },
        () => undefined,
      );
    const refresh = createBackgroundRefresh(() => {
      if (!agentView.leaving) void loadDetail(agentView.agent, true);
      return load(true);
    });
    const unsubscribe = port().agent.onScopedEvent(({ serverId, event }) => {
      if (serverId === LOCAL_SERVER_ID && event.type === "turn-completed") refresh.request();
    });
    window.addEventListener("keydown", closeDetailOnEscape, true);
    return () => {
      window.removeEventListener("keydown", closeDetailOnEscape, true);
      generation++;
      detailGeneration++;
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
            {state.phase === "loading" && state.summary
              ? t("stats.updating")
              : state.summary
                ? statsRangeText(state.summary, text)
                : ""}
          </span>
          <SlidingTabs.Root
            value={state.range}
            onChange={(value) => {
              const range = statsRanges.find((candidate) => candidate === value);
              if (range && range !== state.range) choose(range);
            }}
          >
            <SlidingTabs.List aria-label={t("stats.range.label")}>
              <SlidingTabs.Trigger value="7d">{t(statsRangeLabels["7d"])}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="30d">{t(statsRangeLabels["30d"])}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="all">{t(statsRangeLabels.all)}</SlidingTabs.Trigger>
            </SlidingTabs.List>
          </SlidingTabs.Root>
          <IconButton
            variant="outline"
            label={t("stats.refresh")}
            disabled={state.phase === "loading"}
            onClick={() => void load()}
          >
            <RefreshCw />
          </IconButton>
        </div>
      </PageHeader>
      <div class="stats-page-main">
        <div
          class="stats-page-body"
          aria-busy={state.phase === "loading" ? "true" : "false"}
          inert={agentView.agent !== null}
        >
          <Show when={state.phase === "loading" && !state.summary}>
            <div class="stats-page-loading" role="status">
              <span>{t("stats.loading")}</span>
              <div class="stats-page-placeholder" />
              <div class="stats-page-placeholder" />
            </div>
          </Show>
          <Show when={state.phase === "error" && !state.summary}>
            <div class="stats-page-notice">
              <p role="alert">
                {t("stats.loadFailed")}
                <ErrorReference reference={state.errorReference} />
              </p>
              <Button variant="secondary" onClick={() => void load()}>
                {t("common.retry")}
              </Button>
            </div>
          </Show>
          <Show when={state.summary}>
            {(summary) => (
              <>
                <StatsDashboard
                  summary={summary()}
                  agents={agentList()}
                  refreshing={state.phase === "loading"}
                  onOpenAgent={openAgentStats}
                  onImport={() => openAppSettings(null, "import")}
                  memory={memory()}
                  workloadSettings={workload()}
                  savingWorkload={savingWorkload()}
                  onWorkloadSettingsChange={(next) => void saveWorkload(next)}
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
                detail={agentView.detail}
                phase={agentView.phase}
                errorReference={agentView.errorReference}
                leaving={agentView.leaving}
                onClose={closeAgentStats}
                onRetry={() => void loadDetail(agent())}
                onOpenChat={openChatFor(agent())}
              />
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
