import { isUpdateActivePhase } from "@marion/contracts/ipc";
import { PageRail, type PageRailPage } from "@marion/ui/features/window/PageRail";
import { useText } from "@marion/ui/text";
import { createEffect } from "solid-js";
import { appPort } from "../../app-port";
import { useLayout } from "../../layout";
import { WorkflowsPage } from "../../lazy-views";
import { usePlatform } from "../../platform";
import { useTurns } from "../../turns";
import { isPageAllowedInUiMode } from "../../ui-mode";
import { useAuth } from "../account/account-context";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgents } from "../agents/agents-context";
import { useCustomAgents } from "../custom-agents/custom-agents-context";
import { serverHasStorage } from "../files/storage-usage";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { collectWaitingOnYou } from "../tasks/waiting-on-you";
import { useUpdates } from "../updates/updates-context";
import { useWhatsNew } from "../updates/whats-new-context";
import { usePlanLimitRows } from "../usage/plan-limit-rows";
import { useUsage } from "../usage/usage-context";
import { createWorkflowMediaCredits } from "../workflows/workflow-media-credits";
import { desktopMediaCredits } from "../workflows/workflows-port";
import { RailHelpMenu } from "./RailHelpMenu";
import { useWindowPage } from "./window-page-context";

export function WorkspacePageRail(props: { hidden: boolean }) {
  const text = useText();
  const windowPage = useWindowPage();
  const { openAppSettings, setSkillsMarketplaceOpen, setPendingPluginSlug, setPendingPluginConnect } = useSettings();
  const usage = useUsage();
  const updates = useUpdates();
  const layout = useLayout();
  const whatsNew = useWhatsNew();
  const { activeServer } = useServers();
  const platform = usePlatform();
  const { openServerSettings, serverSettingsTarget, serverSettingsShownSection } = useServerSettings();
  const logo = () => {
    const info = platform.appInfo();
    return info && info.platform !== "darwin" ? { variant: info.variant } : undefined;
  };
  const usageRows = usePlanLimitRows();
  const auth = useAuth();
  const { agentList } = useAgents();
  const agentTasks = useAgentTasks();
  const { approvals, pendingPrompts } = useTurns();
  const tasksWaitingCount = () => {
    const agents = agentList();
    const tasks = agents.flatMap((agent) => agentTasks.snapshot(agent.id)?.tasks ?? []);
    return collectWaitingOnYou({
      approvals: approvals(),
      pendingPrompts: pendingPrompts(),
      agents,
      tasks,
    }).length;
  };
  const mediaCredits = createWorkflowMediaCredits(
    () => (windowPage.page() === "workflows" ? usage.state.serverId : null),
    desktopMediaCredits,
  );
  const { customAgentUsage } = useCustomAgents();
  const localAgentUsage = () => (activeServer() !== undefined ? customAgentUsage() : []);
  const updateNotice = () => {
    const phase = updates.status().phase;
    if (!layout.leftPanelCompact() || !isUpdateActivePhase(phase)) return undefined;
    return text.t(phase === "ready" || phase === "installing" ? "account.update.ready" : "account.update.available");
  };
  const tasksAvailable = () => {
    const server = activeServer();
    return !server || true || true;
  };
  const openProviders = () => {
    const server = activeServer();
    if (!server) return undefined;
    return (button: HTMLElement) => openServerSettings(server.id, button, "providers");
  };
  const crmShown = () => activeServer() !== undefined && usage.crmEnabled() === true;
  function crmRailAction(): ((button: HTMLElement) => void) | undefined {
    return crmShown() ? windowPage.openCrm : undefined;
  }
  function crmConnectorsAction(): ((button: HTMLElement) => void) | undefined {
    if (!crmShown()) return undefined;
    return (button) => windowPage.openCrm(button, true);
  }
  const current = (): PageRailPage | null => {
    const page = windowPage.page();
    if (page === "agents") return "agents";
    if (page === "server-settings") {
      const providers =
        serverSettingsShownSection() === "providers" && serverSettingsTarget()?.id === activeServer()?.id;
      return providers ? "providers" : null;
    }
    return page;
  };
  const simpleMode = () => layout.uiMode() === "simple";
  createEffect(
    () => [windowPage.page(), layout.uiMode()] as const,
    ([page, mode]) => {
      if (!isPageAllowedInUiMode(page, mode)) {
        windowPage.showAgents();
      }
    },
  );
  return (
    <PageRail
      hidden={props.hidden}
      current={current()}
      pinned={layout.railPinned()}
      onPinChange={layout.setRailPinned}
      usageRows={usageRows()}
      usageLastRefreshedAt={auth.accountUsageLastRefreshedAt()}
      onUsageHover={() => void auth.refreshAccountUsageIfStale()}
      customAgentUsage={localAgentUsage()}
      mediaCredits={simpleMode() ? [] : mediaCredits()}
      onMediaCredits={
        simpleMode()
          ? undefined
          : (provider) => {
              setPendingPluginConnect(false);
              setPendingPluginSlug(provider);
              setSkillsMarketplaceOpen(true);
            }
      }
      onAgents={() => windowPage.showAgents()}
      onWorkflows={simpleMode() ? undefined : () => windowPage.openWorkflows(null)}
      onPreloadWorkflows={simpleMode() ? undefined : () => void WorkflowsPage.preload()}
      onSchedule={simpleMode() ? undefined : windowPage.openSchedule}
      onTasks={tasksAvailable() ? windowPage.openTasks : undefined}
      tasksBadge={tasksWaitingCount()}
      onSessions={simpleMode() ? undefined : windowPage.openSessions}
      onUsage={windowPage.openUsage}
      onStats={simpleMode() ? undefined : windowPage.openStats}
      onLibrary={simpleMode() ? undefined : serverHasStorage(activeServer()) ? windowPage.openLibrary : undefined}
      onProviders={simpleMode() ? undefined : openProviders()}
      onCrm={simpleMode() ? undefined : crmRailAction()}
      onCrmConnectors={simpleMode() ? undefined : crmConnectorsAction()}
      hiddenItems={layout.railHidden()}
      onHiddenChange={layout.setRailHidden}
      onMarketplace={
        simpleMode()
          ? undefined
          : () => {
              setSkillsMarketplaceOpen(true);
            }
      }
      uiMode={layout.uiMode()}
      onToggleUiMode={layout.toggleUiMode}
      onSettings={(button) => (updateNotice() ? openAppSettings(button, "updates") : windowPage.openSettings(button))}
      settingsNotice={updateNotice()}
      logo={logo()}
      help={
        <RailHelpMenu version={whatsNew.state.version} onOpenWhatsNew={whatsNew.reopen} onOpenUrl={appPort().openUrl} />
      }
    />
  );
}
