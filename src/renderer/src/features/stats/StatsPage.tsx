import {
  LOCAL_SERVER_ID,
  type MarionStatsRange,
  type MarionStatsSummary,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Button, ErrorReference, IconButton, RefreshCw, SlidingTabs, toast } from "@marion/ui";
import { StatsDashboard } from "@marion/ui/features/stats/StatsDashboard";
import { statsCount, statsRangeLabels, statsRanges, statsRangeText } from "@marion/ui/features/stats/stats-view";
import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { useText } from "@marion/ui/text";
import { errorReference } from "@marion/user-errors";
import { createSignal, createStore, onSettled, Show } from "solid-js";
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
    const refresh = createBackgroundRefresh(() => load(true));
    const unsubscribe = port().agent.onScopedEvent(({ serverId, event }) => {
      if (serverId === LOCAL_SERVER_ID && event.type === "turn-completed") refresh.request();
    });
    return () => {
      generation++;
      refresh.dispose();
      unsubscribe();
    };
  });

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
      <div class="stats-page-body" aria-busy={state.phase === "loading" ? "true" : "false"}>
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
                onOpenAgent={(agentId) => {
                  selectAgent(agentId);
                }}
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
    </section>
  );
}
