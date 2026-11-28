import type { ChatWindowTarget } from "@openbot/contracts/ipc";
import { MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import { sidebarChannelWaits } from "@openbot/ui/features/sidebar/sidebar-agent-states";
import { withExecutiveFirst, withoutUnpinnedExecutive } from "@openbot/ui/features/sidebar/sidebar-pins";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { appPort } from "../../app-port";
import { type ChatHistoryEntry, chatHistoryKeys } from "../../chat-history";
import { useLayout } from "../../layout";
import { useNavigation } from "../../navigation";
import { usePlatform } from "../../platform";
import { useTurns } from "../../turns";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import type { ThreadWaits } from "../agent-threads/conversation-threads";
import { sidebarAgentThreads } from "../agent-threads/sidebar-agent-threads";
import { useAgentActions } from "../agents/agent-actions";
import { createAgentActivity } from "../agents/agent-activity";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { usePresence } from "../team/team-context";
import { SidebarUpdateIsland } from "../updates/SidebarUpdateIsland";
import { useWindowPage } from "../window/window-page-context";
import { DevWorktreeLabel } from "./DevWorktreeLabel";
import { createSidebarAlertCards, SidebarAlertCards } from "./SidebarAlertCards";
import { useSidebar } from "./sidebar-context";

export function WorkspaceSidebar() {
  const { t } = useText();
  const layout = useLayout();
  const platform = usePlatform();
  const channels = useChannels();
  const windowPage = useWindowPage();
  const { activeServer, activeServerId } = useServers();
  const [chatWindows, setChatWindows] = createSignal<ChatWindowTarget[]>([]);
  onSettled(() => {
    const unsubscribe = appPort().onChatWindows(setChatWindows);
    void appPort()
      .getChatWindows()
      .then(setChatWindows)
      .catch(() => undefined);
    return unsubscribe;
  });
  const windowAgentIds = createMemo(
    () => new Set(chatWindows().flatMap((target) => (target.serverId === activeServerId() ? [target.agentId] : []))),
  );
  const { openServerSettings, serverSettingsOpen } = useServerSettings();
  const { setSkillsMarketplaceOpen, openAppSettings } = useSettings();
  const [learningCount, setLearningCount] = createSignal(0);
  onSettled(() => {
    const stop = appPort().learning.onChanged((change) => setLearningCount(change.pendingCount));
    void appPort()
      .learning.overview()
      .then((overview) => setLearningCount(overview?.pendingCount ?? 0))
      .catch(() => undefined);
    return stop;
  });
  const {
    agentList,
    agentListConnecting,
    agentListSettled,
    activeAgent,
    agentSetupDraft,
    duplicatingAgentIds,
    openAgentSetup,
    userHiddenAgents,
    userPausedAgentIds,
    userHiddenAgentsWork,
    mutedAgentIds,
  } = useAgents();
  const {
    editAgent,
    duplicateAgent,
    duplicateSection,
    duplicatingSectionIds,
    deleteAgent,
    setAgentHiddenByUser,
    setAgentMuted,
  } = useAgentActions();
  const muteSupported = () => true;
  const hideAllowed = () => activeServer() !== undefined;
  const { pendingPrompts, approvals } = useTurns();
  const { agentUnreadReplies, markAgentChatRead, markAgentChatUnread, markAllAgentMessagesRead } = useConversation();
  const { teamPresence } = usePresence();
  const { selectAgent, setGlobalSearchVisibility, chatHistory } = useNavigation();
  const agentTasks = useAgentTasks();
  const agentThreads = useAgentThreads();
  const unreadAgentIds = createMemo(
    () => new Set(agentList().flatMap((agent) => ((agentUnreadReplies()[agent.id] ?? 0) > 0 ? [agent.id] : []))),
  );
  const newAgentThread = () =>
    agentTasks.available() && !platform.chatWindow
      ? (agentId: string) => {
          if (selectAgent(agentId)) agentThreads.startNew(agentId);
        }
      : undefined;
  const backTarget = (): { name: string } | null => {
    const pageBack = chatHistory.pageBack();
    if (pageBack) return { name: pageBack.name };
    return chatName(chatHistory.chatUnderPage() ?? chatHistory.previous());
  };
  const chatName = (entry: ChatHistoryEntry | undefined): { name: string } | null => {
    if (!entry) return null;
    if (entry.kind === "agent") return { name: agentList().find((agent) => agent.id === entry.id)?.name ?? "" };
    return { name: channels.state.channels.find((channel) => channel.id === entry.id)?.name ?? "" };
  };
  const {
    sidebarLayout,
    collapsedSidebarSectionIds,
    mutateSidebarLayout,
    toggleSidebarSection,
    sidebarTabIds,
    setSidebarTabIds,
    pinnedSidebarItems,
    sidebarPeopleOrder,
    pinSidebarItem,
    unpinSidebarItem,
    reorderPinnedSidebarItems,
    reorderSidebarPeople,
  } = useSidebar();
  const executiveAgentId = createMemo(() => agentList().find((agent) => agent.executive === true)?.id ?? null);
  const shownPinnedItems = createMemo(() => withExecutiveFirst(pinnedSidebarItems(), executiveAgentId()));
  const alertCards = createSidebarAlertCards(activeServer);
  createEffect(serverSettingsOpen, (open, wasOpen) => {
    if (!open && wasOpen) alertCards.refresh();
  });

  const visibleChannels = createMemo(() => channels.state.channels.filter((channel) => !channel.archived));

  const { agentStates: sidebarAgentStates, agentMoods } = createAgentActivity();

  const waits = createMemo((): ThreadWaits => {
    const prompts = Object.values(pendingPrompts());
    return {
      prompts: prompts.flatMap((event) => (event?.type === "prompt" ? [event] : [])),
      takeovers: prompts.flatMap((event) => (event?.type === "browser-takeover-requested" ? [event.request] : [])),
      approvals: approvals(),
    };
  });
  const channelWaits = createMemo(() => sidebarChannelWaits({ channels: visibleChannels(), ...waits() }));
  const activeAgentId = () => (channels.state.selectedId ? "" : (activeAgent()?.id ?? ""));
  const agentChatShown = (agentId: string) => agentId === activeAgentId() && !windowPage.conversationCovered();
  const sideThreads = createMemo(() =>
    platform.chatWindow
      ? undefined
      : sidebarAgentThreads({
          tasks: agentTasks,
          tabs: agentThreads,
          activeAgentId,
          waits,
          openThread: (agentId, threadId) => void selectAgent(agentId, threadId),
          onNew: newAgentThread(),
        }),
  );

  return (
    <Sidebar
      channels={visibleChannels()}
      deletedChannels={channels.state.channels.filter((channel) => channel.archived)}
      activeChannelId={channels.state.selectedId}
      onSelectChannel={(id) => void channels.open(id)}
      onEditChannel={(id) => void channels.editChannel(id)}
      onDeleteChannel={channels.deletionSupported() ? channels.remove : undefined}
      onRestoreChannel={channels.deletionSupported() ? channels.restore : undefined}
      showingArchivedChannels={channels.state.archived}
      onToggleArchivedChannels={channels.toggleArchived}
      onCreateChannel={channels.create}
      onMarkAllRead={() => {
        void markAllAgentMessagesRead();
        void channels.markAllRead();
      }}
      learning={{ count: learningCount(), onOpen: () => openAppSettings(null, "learning") }}
      hasUnread={
        agentList().some((agent) => !userPausedAgentIds().has(agent.id) && (agentUnreadReplies()[agent.id] ?? 0) > 0) ||
        channels.hasUnread()
      }
      serverName={activeServer()?.name ?? t("sidebar.topbar.localServer")}
      chatHistory={{
        back: backTarget(),
        forward: chatName(chatHistory.next()),
        keys: chatHistoryKeys(t),
        onBack: chatHistory.goBack,
        onForward: chatHistory.goForward,
      }}
      topbarDetail={<DevWorktreeLabel />}
      agents={agentList()}
      activeAgentId={activeAgentId()}
      showPeople={false}
      people={[]}
      directThreads={[]}
      activeDirectMemberId={null}
      agentStates={sidebarAgentStates()}
      channelWaits={channelWaits()}
      channelPreviewsPending={!channels.state.listed}
      agentMoods={agentMoods()}
      layout={sidebarLayout()}
      layoutMutable={true}
      chatOrder={layout.sidebarChatOrder()}
      onChatOrderChange={layout.setSidebarChatOrder}
      tabIds={sidebarTabIds()}
      onTabIdsChange={setSidebarTabIds}
      foldersSupported={true}
      collapsedSectionIds={collapsedSidebarSectionIds()}
      onMutateLayout={mutateSidebarLayout}
      sectionDuplicateSupported={true}
      duplicatingSectionIds={duplicatingSectionIds()}
      onDuplicateSection={duplicateSection}
      onToggleSection={toggleSidebarSection}
      pinnedItems={shownPinnedItems()}
      peopleOrder={sidebarPeopleOrder()}
      onPin={pinSidebarItem}
      onUnpin={unpinSidebarItem}
      onReorderPinned={(items) =>
        reorderPinnedSidebarItems(withoutUnpinnedExecutive(items, pinnedSidebarItems(), executiveAgentId()))
      }
      onReorderPeople={reorderSidebarPeople}
      onSelectAgent={(agentId) => selectAgent(agentId, agentChatShown(agentId) ? MAIN_THREAD_ID : undefined)}
      onSelectPerson={() => undefined}
      onCreateAgent={() => {
        channels.close();
        openAgentSetup();
      }}
      onEditAgent={editAgent}
      duplicateSupported={true}
      duplicatingAgentIds={duplicatingAgentIds()}
      onDuplicateAgent={duplicateAgent}
      onDeleteAgent={deleteAgent}
      userHiddenAgents={userHiddenAgents()}
      userHiddenAgentsWork={userHiddenAgentsWork()}
      unreadAgentIds={unreadAgentIds()}
      onMarkAgentRead={(agentId) => void markAgentChatRead(agentId)}
      onMarkAgentUnread={(agentId) => void markAgentChatUnread(agentId)}
      mutedAgentIds={muteSupported() ? mutedAgentIds() : undefined}
      onSetAgentMuted={muteSupported() ? (agentId, muted) => void setAgentMuted(agentId, muted) : undefined}
      onHideAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, true) : undefined}
      onRestoreAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, false) : undefined}
      onNewAgentThread={newAgentThread()}
      agentThreads={sideThreads()}
      onOpenAgentWindow={
        platform.landingPreview
          ? undefined
          : (agentId) => void appPort().openChatWindow({ serverId: activeServerId(), agentId })
      }
      windowAgentIds={windowAgentIds()}
      compact={layout.leftPanelCompact()}
      onExpand={layout.expandSidebar}
      onCollapse={() => layout.setSidebarClosed(true)}
      onOpenSearch={() => setGlobalSearchVisibility(true)}
      footer={
        <>
          <SidebarAlertCards
            cards={alertCards}
            serverName={activeServer()?.name ?? ""}
            members={teamPresence().members}
            onOpenStorage={(serverId) => openServerSettings(serverId, null, "storage")}
          />
          <SidebarUpdateIsland />
        </>
      }
      onOpenMarketplace={() => setSkillsMarketplaceOpen(true)}
      agentsConnecting={agentListConnecting()}
      emptyAction={
        agentList().length === 0 && agentListSettled()
          ? {
              label: t("sidebar.empty.firstAgent"),
              avatarSeed: agentSetupDraft().avatarSeed,
              avatarHue: agentSetupDraft().avatarHue,
              avatarColor: agentSetupDraft().avatarColor ?? null,
              onSelect: () => {
                channels.close();
                openAgentSetup();
              },
            }
          : undefined
      }
    />
  );
}
