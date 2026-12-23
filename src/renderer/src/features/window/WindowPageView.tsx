import { LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { useText } from "@marion/ui/text";
import { createSignal, Loading, Match, Show, Switch } from "solid-js";
import { AgentUsagePanel, CrmPage, LibraryPanel, StatsPage, WorkflowsPage } from "../../lazy-views";
import { SkillsMarketplace } from "../../WorkspaceOverlays";
import { useAuth } from "../account/account-context";
import { useOptionalMarionCode } from "../marion-code/marion-code-context";
import { SchedulePanel } from "../schedule/SchedulePanel";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { SessionsPanel } from "../sessions/SessionsPanel";
import { useSettings } from "../settings/settings-context";
import { usePlanLimitRows } from "../usage/plan-limit-rows";
import { UsageMachine } from "../usage/UsageMachine";
import { useUsage } from "../usage/usage-context";
import { useUsageLimitActions } from "../usage/usage-limit-actions";
import { SettingsPage } from "./SettingsPage";
import type { ShownWindowView } from "./shown-window-view";
import type { SettingsKind } from "./window-page-context";

export function WindowPageView(props: { view: ShownWindowView }) {
  const { t } = useText();
  const usage = useUsage();
  const auth = useAuth();
  const planLimitRows = usePlanLimitRows();
  const { servers, activeServer } = useServers();
  const limitActions = useUsageLimitActions(planLimitRows, () => refreshPlanLimits());
  const marionCode = useOptionalMarionCode();
  const { setPendingPluginSlug, setPendingPluginConnect, setSkillsMarketplaceOpen, openAppSettingRow } = useSettings();
  const { openServerSettings } = useServerSettings();
  const [refreshingLimits, setRefreshingLimits] = createSignal(false);
  const [limitsError, setLimitsError] = createSignal<string | null>(null);
  const refreshPlanLimits = () => {
    const targetKey = auth.accountUsageTargetKey();
    if (!targetKey || refreshingLimits()) return;
    setRefreshingLimits(true);
    setLimitsError(null);
    void auth
      .refreshAccountUsage(targetKey, true)
      .catch((error: unknown) => {
        setLimitsError(error instanceof Error ? error.message : t("usage.planLimits.unavailable"));
      })
      .finally(() => setRefreshingLimits(false));
  };
  const settingsKind = (): SettingsKind | null => {
    const page = props.view.page;
    if (page === "settings") return "personal";
    return page === "server-settings" ? "server" : null;
  };
  const hostName = (serverId: string) =>
    servers().find((server) => server.id === serverId)?.name ?? t("app.page.serverFallback");
  return (
    <Show
      when={settingsKind() ? null : props.view.serverId}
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
                agentId={props.view.agentId}
                onBack={usage.closeUsage}
                machine={<UsageMachine serverId={serverId()} />}
                limits={
                  serverId() === activeServer()?.id
                    ? {
                        rows: planLimitRows(),
                        loading: refreshingLimits(),
                        error: limitsError(),
                        lastRefreshedAt: auth.accountUsageLastRefreshedAt(),
                        onRefresh: refreshPlanLimits,
                        actions: limitActions(),
                      }
                    : undefined
                }
                environments={servers().map((server) => ({ id: server.id, name: server.name }))}
                onEnvironment={(id) => usage.openUsage(id, null)}
                covered={marionCode?.open() === true}
                billingRequested={usage.billingRequested()}
                onBillingShown={usage.takeBillingRequest}
                onOpenApp={(appId) => {
                  setPendingPluginConnect(false);
                  setPendingPluginSlug(appId);
                  setSkillsMarketplaceOpen(true);
                }}
                onOpenProviders={() => openServerSettings(activeServer()?.id ?? LOCAL_SERVER_ID, null, "providers")}
                onOpenLifeSettings={() => openAppSettingRow("connections", "settings.connections.marionLife.key.title")}
                onSetPrices={marionCode ? (model) => marionCode.openMarionCodeUsagePrices(model) : undefined}
              />
            </Loading>
          }
        >
          <Match when={props.view.page === "schedule"}>
            <SchedulePanel serverId={serverId()} hostName={hostName(serverId())} onBack={usage.closeUsage} />
          </Match>
          <Match when={props.view.page === "sessions"}>
            <SessionsPanel hostName={hostName(serverId())} onBack={usage.closeUsage} />
          </Match>
          <Match when={props.view.page === "workflows"}>
            <Loading>
              <WorkflowsPage serverId={serverId()} />
            </Loading>
          </Match>
          <Match when={props.view.page === "library"}>
            <Loading>
              <LibraryPanel serverId={serverId()} />
            </Loading>
          </Match>
          <Match when={props.view.page === "stats"}>
            <Loading>
              <StatsPage onBack={usage.closeUsage} />
            </Loading>
          </Match>
          <Match when={props.view.page === "crm"}>
            <Loading>
              <CrmPage serverId={serverId()} />
            </Loading>
          </Match>
        </Switch>
      )}
    </Show>
  );
}
