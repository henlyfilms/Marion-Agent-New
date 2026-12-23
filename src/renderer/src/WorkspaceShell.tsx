import type { OwnerProfile } from "@marion/contracts/ipc";
import {
  ConversationLoadNotice,
  ServerConnectionNotice,
  ServerPanelLoadNotice,
  serverWorkspacePhase,
} from "@marion/ui/features/servers/ServerConnectionNotice";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { useAccountUsagePolling } from "./features/account/account-usage-polling";
import { AgentDockHost, useAgentDockPlacement } from "./features/agent-dock/AgentDockHost";
import { useAgents } from "./features/agents/agents-context";
import { WorkspaceAgentSetup } from "./features/agents/WorkspaceAgentSetup";
import { useChannels } from "./features/channels/channels-context";
import { WorkspaceChannelConversation } from "./features/channels/WorkspaceChannelConversation";
import { ConnectorsProvider } from "./features/connectors/connectors-context";
import { useConversation } from "./features/conversation/conversation-context";
import { WorkspaceConversation } from "./features/conversation/WorkspaceConversation";
import { useCustomAgentUsagePolling } from "./features/custom-agents/custom-agent-usage-polling";
import { useHandsOffEntry } from "./features/hands-off/hands-off-entry";
import { MarionCodeWorkspace } from "./features/marion-code/MarionCodeWorkspace";
import { useMarionCode } from "./features/marion-code/marion-code-context";
import { createRoutineTimezonePrompt, desktopRoutineZoneTargets } from "./features/schedule/routine-timezone-prompt";
import { ComputerNotice } from "./features/servers/ComputerNotice";
import { MacStepCards } from "./features/servers/MacStepCards";
import { useRemoteChatContent } from "./features/servers/remote-chat-content";
import { useServerScope } from "./features/servers/server-scope";
import { useServers } from "./features/servers/servers-context";
import { useSettings } from "./features/settings/settings-context";
import { WorkspaceSidebar } from "./features/sidebar/WorkspaceSidebar";
import { SimpleWorkspaceShell } from "./features/simple/SimpleWorkspaceShell";
import { LocalMemoryNotice } from "./features/stats/LocalMemoryNotice";
import { TasksPanel } from "./features/tasks/TasksPanel";
import { useUsage } from "./features/usage/usage-context";
import { finishRestartedStart, startsAfterRestart } from "./features/window/restarted-start";
import { SettingsPage } from "./features/window/SettingsPage";
import { createShownWindowView } from "./features/window/shown-window-view";
import { WindowBackdrop } from "./features/window/WindowBackdrop";
import { WindowPageView } from "./features/window/WindowPageView";
import { WorkspacePageRail } from "./features/window/WorkspacePageRail";
import { useWindowPage, windowPageKind } from "./features/window/window-page-context";
import { useWorkspaceShortcuts } from "./features/window/workspace-shortcuts";
import { useLayout } from "./layout";
import { keepScrollAcrossModeSwitch } from "./mode-switch-scroll";
import { usePlatform } from "./platform";
import { startupLoadingScene } from "./startup-animation-preference";
import { isPageAllowedInUiMode } from "./ui-mode";
import { WorkspaceFrame } from "./WorkspaceFrame";
import { WorkspaceOverlays } from "./WorkspaceOverlays";

export function WorkspaceShell(props: {
  account: () => OwnerProfile;
  behindSplash?: () => boolean;
  onStartupReady?: () => void;
}) {
  const platform = usePlatform();
  const chatWindow = platform.chatWindow !== null;
  const { t } = useText();
  const scope = useServerScope();
  const settings = useSettings();
  const channels = useChannels();
  const channelOpen = () => channels.state.selectedId !== null;
  const windowPage = useWindowPage();
  const marionCode = useMarionCode();
  const usage = useUsage();
  useAccountUsagePolling();
  useCustomAgentUsagePolling();
  const layout = useLayout();
  const { activeServer, servers, serversLoaded } = useServers();
  const remoteChatContent = useRemoteChatContent();
  const agentDockPlacement = useAgentDockPlacement();
  const windowAgentDock = () => agentDockPlacement() === "window" && activeServer() !== undefined;
  const { agentSetupOpen, activeAgent, agentList, agentListSettled, openAgentSetup } = useAgents();
  const { conversations, retryConversation } = useConversation();
  const activeConversation = () => conversations[activeAgent()?.id ?? ""];
  const simpleMode = () => !chatWindow && layout.uiMode() === "simple";
  const shownView = createShownWindowView({
    page: windowPage.page,
    serverId: () => usage.state.serverId,
    agentId: () => usage.state.agentId,
    simpleMode,
    preload: !chatWindow,
  });
  const middlePane = createMemo(() => {
    if (chatWindow) return "agent";
    if (shownView().page === "tasks") return "tasks";
    if (agentSetupOpen()) return "agent-setup";
    if (channelOpen()) return "channel";
    return "agent";
  });
  const agentChatOpen = () => middlePane() === "agent";
  if (chatWindow) {
    createEffect(
      () => activeAgent()?.name,
      (name) => {
        if (name) document.title = name;
      },
    );
    createEffect(
      () =>
        activeServer()?.state === "online" &&
        agentListSettled() &&
        !agentList().some((agent) => agent.id === platform.chatWindow?.agentId),
      (gone) => {
        if (gone) window.close();
      },
    );
  }
  createEffect(
    () => usage.state.serverId !== null && usage.state.view === "crm" && usage.crmEnabled() === false,
    (unsupported) => {
      if (unsupported) usage.closeUsage();
    },
  );
  createEffect(
    () => [windowPage.page(), layout.uiMode()] as const,
    ([page, mode]) => {
      if (!isPageAllowedInUiMode(page, mode)) {
        windowPage.showAgents();
      }
    },
  );
  const connectionFailure = () => (scope.connection.failed ? scope.connection.failure : null);
  const retryConversationLoad = () => {
    retryConversation();
  };
  const retry = () => {
    scope.retry();
  };
  const connectionShown = () => !scope.connection.synced;
  const connectionPhase = () =>
    serverWorkspacePhase({
      updating: activeServer()?.hostRestart?.state === "restarting",
      blocked: false,
      waiting: scope.connection.failed,
      loading: activeServer()?.state === "online",
      hasContent: scope.connection.synced,
    });
  const fullWindowLoading = () =>
    connectionShown() &&
    !scope.connection.synced &&
    (connectionPhase() === "loading" || connectionPhase() === "connecting") &&
    (!serversLoaded() ||
      activeServer()?.state === "online" ||
      activeServer()?.state === "connecting" ||
      activeServer()?.state === "offline");
  const [loadingCover, setLoadingCover] = createSignal(false);
  const [coverOpen, setCoverOpen] = createSignal(false);
  const chatHeld = () => !!props.behindSplash?.() || (loadingCover() && !coverOpen());
  const agentChatMounted = createMemo<boolean>(
    (mounted) => !chatHeld() && (agentChatOpen() || (mounted === true && middlePane() === "tasks")),
  );
  createEffect(
    () =>
      !platform.landingPreview &&
      !startsAfterRestart() &&
      fullWindowLoading() &&
      !loadingCover() &&
      !props.behindSplash?.(),
    (show) => {
      if (!show) return;
      setCoverOpen(false);
      setLoadingCover(true);
    },
  );
  createEffect(fullWindowLoading, (loading) => {
    if (!loading) finishRestartedStart();
  });
  createEffect(
    () => (fullWindowLoading() ? undefined : props.onStartupReady),
    (onStartupReady) => {
      onStartupReady?.();
    },
  );
  const connectionNotice = (cover = false, screen = true) => (
    <ServerConnectionNotice
      screen={screen}
      loadingScene={startupLoadingScene()}
      name={activeServer()?.name ?? ""}
      initial={cover || !scope.connection.synced}
      ready={cover ? !fullWindowLoading() : undefined}
      onExited={cover ? () => setLoadingCover(false) : undefined}
      onMountViews={cover ? () => setCoverOpen(true) : undefined}
      detail={connectionFailure()?.message ?? null}
      reference={connectionFailure()?.reference ?? null}
      updateVersion={activeServer()?.hostRestart?.version ?? null}
      phase={connectionPhase()}
      fullWindow={fullWindowLoading()}
      remainingSeconds={
        scope.connection.recovery.phase === "waiting" || scope.connection.recovery.phase === "cooldown"
          ? scope.connection.recovery.remainingSeconds
          : 0
      }
      busy={
        activeServer()?.state === "connecting" ||
        (activeServer()?.state === "online" && scope.connection.recovery.phase === "connecting")
      }
      onRetry={retry}
    />
  );

  if (!chatWindow && marionCode.available) {
    createEffect(settings.appSettingsOpenRequest, () => marionCode.closeMarionCode(), { defer: true });
    createEffect(layout.uiMode, () => marionCode.closeMarionCode(), { defer: true });
    createEffect(windowPage.chatOpenRequest, () => marionCode.closeMarionCode(), { defer: true });
    createEffect(agentSetupOpen, (open) => {
      if (open) marionCode.closeMarionCode();
    });
  }

  if (!chatWindow) {
    const handsOffEntry = useHandsOffEntry();
    useWorkspaceShortcuts({
      handsOff: () => {
        if (!activeServer() || platform.landingPreview) return false;
        return handsOffEntry.enter();
      },
      newAgent: () => {
        if (!activeServer() || platform.landingPreview) return false;
        marionCode.closeMarionCode();
        channels.close();
        openAgentSetup();
        return true;
      },
      toggleSidebar: () => {
        if (layout.uiMode() === "simple") return layout.toggleSimpleSidebar();
        if (layout.sidebarClosed()) layout.expandSidebar();
        else layout.setSidebarClosed(true);
        return true;
      },
      showShortcuts: () => {
        settings.openAppSettings(undefined, "keyboard");
        return true;
      },
      toggleMarionCode: () => {
        if (!marionCode.available) return false;
        marionCode.toggleMarionCode();
        return true;
      },
    });
    createRoutineTimezonePrompt(() => desktopRoutineZoneTargets(servers()));
  }

  const sharedConnectionNotices = () => (
    <>
      <Show when={connectionShown() && !fullWindowLoading()}>{connectionNotice()}</Show>
      <ComputerNotice />
      <MacStepCards />
      <Show when={!chatWindow && !fullWindowLoading()}>
        <LocalMemoryNotice />
      </Show>
      <Show when={scope.loaded() && agentChatOpen()}>
        <ConversationLoadNotice
          name={activeAgent()?.name ?? ""}
          loading={!activeConversation()?.loaded && activeConversation()?.loading === true}
          error={activeConversation()?.loadError ?? null}
          onRetry={retryConversationLoad}
        />
      </Show>
      <Show when={scope.loaded() && scope.connection.panelsFailed}>
        <ServerPanelLoadNotice
          busy={scope.connection.panelsLoading}
          onRetry={() => {
            void scope.retryPanels();
          }}
        />
      </Show>
    </>
  );

  const sharedMainPanes = () => (
    <>
      <Show when={middlePane() === "tasks" ? shownView().serverId : null}>
        {(serverId) => (
          <TasksPanel
            serverId={serverId()}
            hostName={servers().find((server) => server.id === serverId())?.name ?? t("app.page.serverFallback")}
            onBack={usage.closeUsage}
          />
        )}
      </Show>
      <Show when={middlePane() === "agent-setup"}>
        <WorkspaceAgentSetup />
      </Show>
      <Show when={agentChatMounted()}>
        <WorkspaceConversation account={props.account} />
      </Show>
      <Show when={middlePane() === "channel"}>
        <WorkspaceChannelConversation account={props.account} />
      </Show>
    </>
  );

  const sharedAfter = () => (
    <>
      <WorkspaceOverlays account={props.account} />
      <Show when={!chatWindow}>
        <AgentDockHost />
      </Show>
    </>
  );

  const WorkspaceModes = () => {
    const mainPanes = sharedMainPanes();
    const after = sharedAfter();
    const shownSimple = keepScrollAcrossModeSwitch(simpleMode);
    createEffect(
      () => ({ simple: simpleMode(), request: windowPage.chatOpenRequest() }),
      ({ simple }) => {
        if (!simple) windowPage.takeChatRequest();
      },
    );
    return (
      <Show
        when={shownSimple()}
        fallback={
          <>
            <WorkspacePageRail hidden={chatWindow} />
            <WorkspaceFrame
              class={chatWindow ? "app-frame-chat-window" : windowAgentDock() ? "app-frame-agent-dock" : undefined}
              compact={layout.leftPanelCompact()}
              hidden={marionCode.open()}
              inert={marionCode.open()}
              initialLoading={!serversLoaded() || !scope.connection.synced}
              connection={sharedConnectionNotices()}
              windowPage={shownView().page}
              left={
                <Show when={!chatWindow}>
                  <WorkspaceSidebar />
                </Show>
              }
              page={<WindowPageView view={shownView()} />}
              after={after}
            >
              {mainPanes}
            </WorkspaceFrame>
          </>
        }
      >
        <SimpleWorkspaceShell
          hiddenBehindMarionCode={marionCode.open()}
          account={props.account}
          windowPage={shownView().page}
          initialLoading={!serversLoaded() || !scope.connection.synced}
          connection={sharedConnectionNotices()}
          page={<WindowPageView view={shownView()} />}
          settingsOpen={windowPageKind(windowPage.page()) === "settings"}
          settings={<SettingsPage kind={windowPage.page() === "server-settings" ? "server" : "personal"} />}
          after={after}
        >
          {mainPanes}
        </SimpleWorkspaceShell>
      </Show>
    );
  };

  return (
    <ConnectorsProvider>
      <WindowBackdrop remoteContent={servers().every((server) => remoteChatContent.enabled(server.id))} />
      <div
        class={[
          "app-window",
          {
            "app-window-simple": simpleMode(),
            "app-window-marion-code-open": !chatWindow && marionCode.open(),
          },
        ]}
      >
        <WorkspaceModes />
        <Show when={marionCode.available}>
          <MarionCodeWorkspace simpleMode={simpleMode()} />
        </Show>
        <Show when={loadingCover()}>{connectionNotice(true)}</Show>
        <Show when={fullWindowLoading() && !loadingCover() && props.behindSplash?.()}>
          {connectionNotice(true, false)}
        </Show>
      </div>
    </ConnectorsProvider>
  );
}
