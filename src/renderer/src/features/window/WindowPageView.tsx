import { useText } from "@marion/ui/text";
import { createSignal, Loading, Match, Show, Switch } from "solid-js";
import { AgentUsagePanel, CrmPage, LibraryPanel, StatsPage, WorkflowsPage } from "../../lazy-views";
import { SkillsMarketplace } from "../../WorkspaceOverlays";
import { useAuth } from "../account/account-context";
import { SchedulePanel } from "../schedule/SchedulePanel";
import { useServers } from "../servers/servers-context";
import { SessionsPanel } from "../sessions/SessionsPanel";
import { usePlanLimitRows } from "../usage/plan-limit-rows";
import { UsageMachine } from "../usage/UsageMachine";
import { useUsage } from "../usage/usage-context";
import { SettingsPage } from "./SettingsPage";
import { type SettingsKind, useWindowPage } from "./window-page-context";

export function WindowPageView() {
  const { t } = useText();
  const windowPage = useWindowPage();
  const usage = useUsage();
  const auth = useAuth();
  const planLimitRows = usePlanLimitRows();
  const { servers, activeServer } = useServers();
  const [refreshingLimits, setRefreshingLimits] = createSignal(false);
  const [limitsError, setLimitsError] = createSignal<string | null>(null);
  const refreshPlanLimits = () => {
    const targetKey = auth.accountUsageTargetKey();
    if (!targetKey || refreshingLimits()) return;
    setRefreshingLimits(true);
    setLimitsError(null);
    void auth
      .refreshAccountUsage(targetKey)
      .catch((error: unknown) => {
        setLimitsError(error instanceof Error ? error.message : t("usage.planLimits.unavailable"));
      })
      .finally(() => setRefreshingLimits(false));
  };
  const settingsKind = (): SettingsKind | null => {
    const page = windowPage.page();
    if (page === "settings") return "personal";
    return page === "server-settings" ? "server" : null;
  };
  const hostName = (serverId: string) =>
    servers().find((server) => server.id === serverId)?.name ?? t("app.page.serverFallback");
  return (
    <Show
      when={settingsKind() ? null : usage.state.serverId}
      fallback={
        <Show when={settingsKind()} keyed fallback={<SkillsMarketplace />}>
          {(kind) => <SettingsPage kind={kind} />}
        </Show>
      }
    >
      {(serverId) => (
        <Switch
          fallback={
            <Loading>
              <AgentUsagePanel
                serverId={serverId()}
                hostName={hostName(serverId())}
                agentId={usage.state.agentId}
                onBack={usage.closeUsage}
                machine={<UsageMachine serverId={serverId()} />}
                planLimits={
                  serverId() === activeServer()?.id
                    ? {
                        rows: planLimitRows(),
                        loading: refreshingLimits(),
                        error: limitsError(),
                        lastRefreshedAt: auth.accountUsageLastRefreshedAt(),
                        onRefresh: refreshPlanLimits,
                      }
                    : undefined
                }
              />
            </Loading>
          }
        >
          <Match when={usage.state.view === "schedule"}>
            <SchedulePanel serverId={serverId()} hostName={hostName(serverId())} onBack={usage.closeUsage} />
          </Match>
          <Match when={usage.state.view === "sessions"}>
            <SessionsPanel hostName={hostName(serverId())} onBack={usage.closeUsage} />
          </Match>
          <Match when={usage.state.view === "workflows"}>
            <Loading>
              <WorkflowsPage serverId={serverId()} />
            </Loading>
          </Match>
          <Match when={usage.state.view === "library"}>
            <Loading>
              <LibraryPanel serverId={serverId()} />
            </Loading>
          </Match>
          <Match when={usage.state.view === "stats"}>
            <Loading>
              <StatsPage onBack={usage.closeUsage} />
            </Loading>
          </Match>
          <Match when={usage.state.view === "crm"}>
            <Loading>
              <CrmPage serverId={serverId()} />
            </Loading>
          </Match>
        </Switch>
      )}
    </Show>
  );
}
