import { isUpdateActivePhase } from "@marion/contracts/ipc";
import { PageRail, type PageRailPage } from "@marion/ui/features/window/PageRail";
import { useText } from "@marion/ui/text";
import { useLayout } from "../../layout";
import { WorkflowsPage } from "../../lazy-views";
import { usePlatform } from "../../platform";
import { useProviders } from "../../providers";
import { useTurns } from "../../turns";
import { swapView } from "../../view-swap";
import { useAuth } from "../account/account-context";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgents } from "../agents/agents-context";
import { useCustomAgents } from "../custom-agents/custom-agents-context";
import { serverHasStorage } from "../files/storage-usage";
import { useMarionCode } from "../marion-code/marion-code-context";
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
import { RailChangelogButton } from "./RailChangelogButton";
import { ThemeToggleButton } from "./ThemeToggleButton";
import { useWindowPage, windowPageKind } from "./window-page-context";

export function WorkspacePageRail(props: { hidden: boolean }) {
  const text = useText();
  const windowPage = useWindowPage();
  const marionCode = useMarionCode();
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
  const providers = useProviders();
  const providerUpdateNotice = () => {
    if (!activeServer()) return undefined;
    const waiting = providers.waitingProviderUpdates();
    const [first] = waiting;
    if (!first) return undefined;
    if (waiting.length === 1) return text.t("update.provider.available", { name: first.name });
    return text.t("update.provider.availableCount", { count: waiting.length });
  };
  const settingsNotice = () => updateNotice() ?? providerUpdateNotice();
  const leaveMarionCode = <T extends unknown[]>(action: (...args: T) => void) => {
    return (...args: T) => {
      marionCode.closeMarionCode();
      if (windowPageKind(windowPage.page()) === "settings") swapView(() => action(...args), "page");
      else action(...args);
    };
  };
  const openProviders = () => {
    const server = activeServer();
    if (!server) return undefined;
    return leaveMarionCode((button: HTMLElement) => openServerSettings(server.id, button, "providers"));
  };
  const crmShown = () => activeServer() !== undefined && usage.crmEnabled() === true;
  function crmRailAction(): ((button: HTMLElement) => void) | undefined {
    return crmShown() ? leaveMarionCode(windowPage.openCrm) : undefined;
  }
  function crmConnectorsAction(): ((button: HTMLElement) => void) | undefined {
    if (!crmShown()) return undefined;
    return leaveMarionCode((button) => windowPage.openCrm(button, true));
  }
  const current = (): PageRailPage | null => {
    if (marionCode.open()) return null;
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
  return (
    <PageRail
      hidden={props.hidden}
      current={current()}
      marionCodeOpen={marionCode.open()}
      onToggleMarionCode={marionCode.available ? () => marionCode.toggleMarionCode() : undefined}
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
          : leaveMarionCode((provider) => {
              setPendingPluginConnect(false);
              setPendingPluginSlug(provider);
              setSkillsMarketplaceOpen(true);
            })
      }
      onAgents={leaveMarionCode(() => windowPage.showAgents())}
      onWorkflows={simpleMode() ? undefined : leaveMarionCode(() => windowPage.openWorkflows(null))}
      onPreloadWorkflows={simpleMode() ? undefined : () => void WorkflowsPage.preload()}
      onSchedule={simpleMode() ? undefined : leaveMarionCode(windowPage.openSchedule)}
      onTasks={leaveMarionCode(windowPage.openTasks)}
      tasksBadge={tasksWaitingCount()}
      onSessions={simpleMode() ? undefined : leaveMarionCode(windowPage.openSessions)}
      onUsage={leaveMarionCode(windowPage.openUsage)}
      onStats={simpleMode() ? undefined : leaveMarionCode(windowPage.openStats)}
      onLibrary={
        simpleMode()
          ? undefined
          : serverHasStorage(activeServer())
            ? leaveMarionCode(windowPage.openLibrary)
            : undefined
      }
      onProviders={simpleMode() ? undefined : openProviders()}
      onCrm={simpleMode() ? undefined : crmRailAction()}
      onCrmConnectors={simpleMode() ? undefined : crmConnectorsAction()}
      hiddenItems={layout.railHidden()}
      onHiddenChange={layout.setRailHidden}
      onMarketplace={
        simpleMode()
          ? undefined
          : leaveMarionCode(() => {
              setSkillsMarketplaceOpen(true);
            })
      }
      uiMode={layout.uiMode()}
      onToggleUiMode={layout.toggleUiMode}
      onSettings={leaveMarionCode((button) => {
        const server = activeServer();
        if (updateNotice()) openAppSettings(button, "updates");
        else if (server && providerUpdateNotice()) openServerSettings(server.id, button, "providers");
        else windowPage.openSettings(button);
      })}
      settingsNotice={settingsNotice()}
      logo={logo()}
      help={<RailChangelogButton tooltipPlacement="right" onOpenChangelog={whatsNew.reopen} />}
      theme={<ThemeToggleButton class="window-rail-button" tooltipPlacement="right" />}
    />
  );
}
