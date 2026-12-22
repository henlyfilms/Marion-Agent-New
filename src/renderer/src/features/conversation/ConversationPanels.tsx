import { providerDisplayName } from "@marion/contracts/agent-providers";
import { LOCAL_SERVER_ID, type ServerSummary } from "@marion/contracts/ipc";
import { PanelResizer } from "@marion/ui/components/PanelResizer";
import { settingsPanelMaxWidth } from "@marion/ui/components/SettingsPanel";
import {
  BrowserPageCover,
  type BrowserPageMenu,
  type CoverBrowserPage,
} from "@marion/ui/features/browser/browser-page-cover";
import { BROWSER_NEW_TAB_URL, browserDisplayUrl } from "@marion/ui/features/browser/browser-suggestions";
import {
  isSidePanelPane,
  type SidePanelBrowsers,
  SidePanelHeader,
  SidePanelLauncher,
  type SidePanelMove,
  type SidePanelPane,
  type SidePanelPaneBadge,
  SidePanelToggle,
} from "@marion/ui/features/conversation/SidePanel";
import { SideQuestionPanel } from "@marion/ui/features/conversation/SideQuestionPanel";
import { SubagentPanel } from "@marion/ui/features/conversation/Subagents";
import { ThreadsPane } from "@marion/ui/features/conversation/threads/ThreadsPane";
import { VoicePill } from "@marion/ui/features/conversation/VoicePill";
import { McpSignInRelayDialog } from "@marion/ui/features/settings/McpSignInPage";
import { useText } from "@marion/ui/text";
import { actionToast } from "../../action-toast";
import { useChatBubbleStyle } from "../../chat-bubble-style-preference";
import {
  readSidePanelWidth,
  resetSidePanelWidth,
  SIDE_PANEL_DEFAULT,
  saveSidePanelWidth,
} from "../../components/side-panel-width";
import { deviceQuoteShortcut } from "../../send-shortcut-preference";
import { desktopBrowserProfileCalls } from "../browser/browser-profiles-port";
import { moveBrowserTab, orderedBrowserTabs } from "../browser/browser-tab-session";
import type { AgentFilesOptions } from "../files/AgentFilesSettings";
import type { ChatFilesSource } from "../files/ChatFilesPanel";
import { serverHasStorage } from "../files/storage-usage";
import { LinuxComputerPane } from "../linux-computer/LinuxComputerPane";
import { useRemoteChatContent } from "../servers/remote-chat-content";
import { codexLiveAccess } from "../speech/codex-live-access";
import { speechPort } from "../speech/speech-port";
import { cycleSpeechSpeed, speechSpeed } from "../speech/speech-speed";
import { openedAttachmentUrl } from "./attachment-preview";
import { ConversationHandsOff } from "./ConversationHandsOff";
import { ConversationSideThread } from "./ConversationSideThread";
import { isChatVisualAppShortcut } from "./chat-visual-shortcuts";
import { htmlAttachmentPageUrl } from "./chat-visual-url";
import { useConversationController } from "./conversation-controller-context";
import { type AgentNotificationLevelCalls, conversationRuntime } from "./conversation-runtime";
import { useConversationViewScope } from "./conversation-scope";
import { agentSkillsMode } from "./installed-skills-source";
import { desktopChatEventRoutinesApi } from "./routine-webhooks-api";
import { SidePanelPaneBoundary } from "./SidePanelPaneBoundary";
import { pageTabsShown, showPageTabs } from "./side-panel-page-tabs";
import { useSidePanelToggle } from "./side-panel-toggle";
import {
  lowerSplitShare,
  SIDE_MAIN_GROUP_MIN,
  SIDE_SPLIT_MIN,
  saveSideSplitLayout,
  setLowerSplitShare,
  setSideSplitShare,
  sideSplitShare,
} from "./side-split-layout";
import { type CodexLivePort, createCodexLiveConversation } from "./stores/codex-live-conversation-store";
import { MAX_SIDE_SPLITS } from "./stores/panels-store";
import type { VoiceConversationKind } from "./stores/voice-session-store";
import { useVoiceTalkKey } from "./voice-talk-key";
import { setVoiceTalkMode, useVoiceTalkMode } from "./voice-talk-mode";

const loadAgentSettingsPanel = () => import("./AgentSettingsPanel");

import { Portal } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, lazy, onSettled, Show, untrack } from "solid-js";
import { useLayout } from "../../layout";
import { BuilderModelsPane } from "../settings/BuilderModelsPane";
import { agentRuntimeDefaultsView, createModelDefaults } from "../settings/model-defaults-view";
import { agentFolderCalls, agentInstructionsCalls } from "./agent-folders-port";
import { appDefaultModels } from "./app-default-models";
import { conversationPort } from "./conversation-port";
import { conversationOwnerId } from "./stores/composer-store";

function VoiceConversationPane(pill: VoicePillPresence) {
  const controller = useConversationController();
  const { props, channel, handsOffShown } = useConversationViewScope();
  const running = untrack(() => {
    const ownerId = conversationOwnerId(props);
    return ownerId ? controller.voiceSessions.running(ownerId) : null;
  });
  if (untrack(handsOffShown)) return <VoiceConversation kind="transcribed" open={pill.open} onClosed={pill.onClosed} />;
  if (channel) return <VoiceConversation kind={running ?? "transcribed"} open={pill.open} onClosed={pill.onClosed} />;
  const codex = untrack(() => codexLiveAccess(props.agentStatus.providers) !== "signIn");
  const [kind, setKind] = createSignal<VoiceConversationKind | null>(running ?? (codex ? null : "transcribed"));
  if (!running && codex)
    void speechPort()
      .voice.getSpeechSettings()
      .then(
        (settings) => setKind(settings.codexLive ? "codex-live" : "transcribed"),
        () => setKind("transcribed"),
      );
  return (
    <Show when={kind()} keyed>
      {(next) => <VoiceConversation kind={next} open={pill.open} onClosed={pill.onClosed} />}
    </Show>
  );
}

interface VoicePillPresence {
  open: boolean;
  onClosed: () => void;
}

function VoiceConversation(paneProps: VoicePillPresence & { kind: VoiceConversationKind; port?: CodexLivePort }) {
  const controller = useConversationController();
  const { props, channel, startVoiceConversation, endVoiceConversation, handsOffShown } = useConversationViewScope();
  const agentId = untrack(() => conversationOwnerId(props));
  if (!agentId) return null;
  const serverId = untrack(() => props.server?.id ?? LOCAL_SERVER_ID);
  const kind = untrack(() => paneProps.kind);
  const port = untrack(() => paneProps.port);
  const conversation = controller.voiceSessions.open(agentId, kind, () =>
    kind === "codex-live"
      ? createCodexLiveConversation({ agentId, serverId, ...(port ? { port } : {}) })
      : startVoiceConversation(agentId),
  );
  const talkMode = useVoiceTalkMode();
  const handsOff = untrack(handsOffShown);
  createEffect(
    () => (handsOff ? "open" : talkMode()),
    (mode) => conversation.setTalkMode(mode),
  );
  const talkKey = useVoiceTalkKey(() => props.platform);
  const transcribed = kind === "transcribed";
  const replySpeed = () => (transcribed ? speechSpeed() : undefined);
  const cycleSpeed = transcribed ? cycleSpeechSpeed : undefined;
  const pillAgent = () => (channel ? channel.voiceAgent() : props.agent);
  if (handsOff)
    return (
      <Show when={props.agent}>{(agent) => <ConversationHandsOff conversation={conversation} agent={agent()} />}</Show>
    );
  return (
    <Show when={pillAgent()}>
      {(agent) => (
        <VoicePill
          agent={agent()}
          phase={conversation.phase()}
          muted={conversation.muted()}
          levels={conversation.levels()}
          error={conversation.error()}
          downloadProgress={conversation.downloadProgress()}
          onToggleMute={conversation.toggleMute}
          talkMode={talkMode()}
          onTalkModeChange={setVoiceTalkMode}
          talkKey={talkKey()}
          talking={conversation.talking()}
          onTalkStart={conversation.startTalking}
          onTalkEnd={conversation.stopTalking}
          onTalkCancel={conversation.cancelTalking}
          onInterrupt={conversation.interrupt}
          onEnd={endVoiceConversation}
          speed={replySpeed()}
          onCycleSpeed={cycleSpeed}
          open={paneProps.open}
          onClosed={paneProps.onClosed}
        />
      )}
    </Show>
  );
}

export function ConversationPanels(panelProps: { onOpenUsage?: ((trigger: HTMLButtonElement) => void) | undefined }) {
  const controller = useConversationController();
  const bubbleStyle = useChatBubbleStyle();
  const {
    agentReady,
    submitting: agentSubmitting,
    activateBrowserTab,
    activeBrowserTab,
    allBrowserTabs,
    agentActivity,
    browserSidebarOpen,
    browserExpandedOpen,
    browserWindowShown,
    browserCanDetach,
    openBrowserWindow,
    browserTabs,
    closeShownSidePanelFile,
    closeBrowserTab,
    downloadSidebarFile,
    revealSidebarFile,
    conversationPanelElement,
    filePreviewOpen,
    openBrowserAddress,
    openExternalMessageUrl,
    openRoutineRunMessage,
    openSharedFile,
    previewAttachment,
    openSidebarFileExternally,
    openWorkspaceFolder,
    openWorkspaceFolderEntry,
    previewQuoteId,
    previewFileKey,
    previewWorkspaceAgentId,
    quoteSelection,
    addPreviewPageText,
    setPreviewPageContext,
    sidebarFileBack,
    openSidebarFileBack,
    props,
    setActiveRightPanel,
    sidePanelWidth,
    setSidePanelWidth,
    handleRoutineSettingsRequest,
    sidebarFilePreview,
    skillSettingsRequest,
    clearSkillSettingsRequest,
    instructionsSettingsRequest,
    agentSettingRowRequest,
    handleAgentSettingRowRequest,
    routineSettingsRequest,
    settingsModel,
    settingsProvider,
    settingsReasoning,
    updateRuntimeSettings,
    fastMode,
    ultrafast,
    fastModeChange,
    messageLinkRelay,
    openMessageLinkRelay,
    pasteMessageLinkRelay,
    cancelMessageLinkRelay,
    activeRightPanel,
    sideSplits,
    paneSplit,
    moveSidePanelPane,
    sidePanel,
    sidePanelOpen,
    setSidePanelMaximized,
    openSidePanelPane,
    toggleSidePanel,
    closeSidePanelPane,
    leaveSidePanelPanes,
    registerSettingsLeaveGuard,
    openSidePanelFile,
    closeSidePanelFile,
    moveSidePanelFile,
    sideQuestion,
    setSideQuestionDraft,
    askSideQuestion,
    sideQuestionAnswers,
    useSideAnswer,
    installedSkills,
    installedSkillsLoadFailed,
    mcpServers,
    voiceConversationOpen,
    handsOffShown,
    panelSubagentId,
    shownPanelThreadId,
    openPanelThread,
    closePanelThread,
    movePanelThreadToChat,
    moveThreadToPanel,
    startNewThread,
    channel,
    replyJump,
  } = useConversationViewScope();
  const remoteChatContent = useRemoteChatContent();
  const { t, errorMessage } = useText();
  const layout = useLayout();
  const simpleMode = () => layout.uiMode() === "simple";
  const modelDefaults = createModelDefaults();
  const runtimeDefaults = () => {
    const defaults = modelDefaults();
    const agent = props.agent;
    if (!defaults || !agent) return undefined;
    const view = agentRuntimeDefaultsView(agent, defaults, props.modelOptions, t);
    return view && { ...view, defaultModels: appDefaultModels(defaults) };
  };
  const sidePanelToggle = useSidePanelToggle();
  const chatAgentKey = () => {
    const ownerId = conversationOwnerId(props);
    return ownerId ? `${props.server?.id ?? "local"}:${ownerId}` : null;
  };
  const voiceKey = () => {
    const key = (voiceConversationOpen() && chatAgentKey()) || null;
    return key && handsOffShown() ? `${key}:hands-off` : key;
  };
  const [voicePill, setVoicePill] = createSignal<{ key: string } | null>(null);
  const [voicePillClosing, setVoicePillClosing] = createSignal(false);
  createEffect(
    () => ({ key: voiceKey(), chat: chatAgentKey() }),
    ({ key, chat }) => {
      const shown = untrack(voicePill);
      if (key) {
        if (shown?.key !== key || untrack(voicePillClosing)) setVoicePill({ key });
        setVoicePillClosing(false);
      } else if (shown && shown.key === chat) setVoicePillClosing(true);
      else {
        setVoicePill(null);
        setVoicePillClosing(false);
      }
    },
  );
  const localAgentDefaults = () => (props.server !== undefined ? props.agentDefaults : undefined);
  const localFolderCalls = agentFolderCalls();

  const folderCalls = createMemo(() => (props.server !== undefined ? localFolderCalls : undefined));
  const openInstructionsLink = (url: string) => void openExternalMessageUrl(url);
  const localInstructions = { ...agentInstructionsCalls(), openLink: openInstructionsLink };
  const instructionsCalls = createMemo(() => (props.server !== undefined ? localInstructions : undefined));
  const routineRunCommand = createMemo(() =>
    props.server !== undefined ? window.marion.agent.automationRunCommand : undefined,
  );
  const agentMemoryLimit = (): number | undefined => (props.server !== undefined ? props.agentMemoryLimit : undefined);
  const browserProfileCalls = createMemo(() => {
    const serverId = props.server?.id;
    return serverId === undefined ? undefined : desktopBrowserProfileCalls(serverId);
  });
  const notificationLevelCalls = createMemo((): AgentNotificationLevelCalls | undefined => {
    const serverId = props.server?.id;
    if (serverId === undefined) return undefined;
    return {
      list: () => conversationPort().agent.listAgentNotificationLevels(serverId),
      subscribe: (listener) =>
        conversationPort().agent.onScopedEvent((scoped) => {
          if (scoped.serverId === serverId && scoped.event.type === "agent-notification-levels-changed")
            listener({ server: scoped.event.server, agents: scoped.event.agents });
        }),
    };
  });
  const openNotificationSettings = (trigger: HTMLElement) => {
    const serverId = props.server?.id;
    if (serverId) props.onOpenNotificationSettings?.(serverId, trigger);
  };
  let browserPreviewTrigger: HTMLButtonElement | undefined;
  const filesSource = (): ChatFilesSource | undefined => {
    if (channel) return { scope: "channel", channelId: channel.id };
    const threadId = props.agent?.threadId;
    return threadId ? { scope: "conversation", conversationId: threadId } : undefined;
  };
  const filesServer = () => {
    const server = props.server;
    return serverHasStorage(server) ? server : undefined;
  };
  const filesTitle = () => channel?.name() ?? props.agent?.name ?? "this chat";
  const workspaceAgents = createMemo(() => {
    if (!channel) return props.agent ? [props.agent] : [];
    const agentIds = channel.memberAgentIds();
    return props.agents.filter((agent) => agentIds.has(agent.id));
  });
  const openAgentWorkspace = (agentId: string) => openWorkspaceFolder(".", agentId, "tab");
  function showFileMessage(messageId: string) {
    if (channel) void replyJump.reveal(messageId, undefined, undefined);
    else void props.onOpenSearchMessage?.(messageId);
  }
  const channelBrowserPane = () => !channel || channel.browserOwner() !== null || browserTabs().length > 0;
  const sidePanelPanes = createMemo((): SidePanelPane[] => [
    ...(props.browserEnabled !== false && channelBrowserPane() ? (["browser"] as const) : []),
    ...(props.agent && !channel && props.server !== undefined ? (["computer"] as const) : []),
    ...(filesServer() && filesSource() ? (["files"] as const) : []),
    ...(props.agent && !channel && props.threads ? (["threads"] as const) : []),
    ...(props.agent || channel ? (["settings"] as const) : []),
    ...(props.server !== undefined ? (["builders"] as const) : []),
  ]);
  const panelSubagent = createMemo(() => {
    const subagentId = panelSubagentId();
    if (!subagentId) return undefined;
    const threads = props.threads;
    const sideMessages = (threads?.side.tabs ?? []).map(
      (tab) => threads?.side.thread(tab.id)?.conversation?.messages ?? [],
    );
    const openThreadMessages = threads?.conversation?.messages ?? [];
    for (const messages of [props.messages, openThreadMessages, ...sideMessages])
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const found = messages[index]?.subagents?.find((subagent) => subagent.id === subagentId);
        if (found) return found;
      }
    return undefined;
  });
  const sidePanelMaxWidth = () => settingsPanelMaxWidth(conversationPanelElement());
  const agentFiles = (server: ServerSummary | undefined, agentId: string): AgentFilesOptions | undefined => {
    if (!serverHasStorage(server)) return undefined;
    return {
      serverId: server.id,
      canManage: true,
      onOpenWorkspace: () =>
        void conversationPort()
          .storage.openLocation({ agentId })
          .catch((error) =>
            actionToast.error(t("conversation.panels.openWorkspaceFailed"), {
              ...{
                description: errorMessage(error, t("conversation.panels.tryAgain")),
              },
            }),
          ),
      onPreviewFile: (file) => void previewAttachment(file),
      onShowMessage: (messageId) => void openRoutineRunMessage(messageId),
      onOpenConversation: () => setActiveRightPanel("none"),
    };
  };
  createEffect(
    () => ({ expanded: browserExpandedOpen(), suspended: props.globalOverlayOpen }),
    ({ expanded, suspended }) => {
      if (!expanded || suspended) return;
      const frame = conversationPanelElement()?.closest<HTMLElement>(".app-frame, .simple-shell");
      if (!frame) return;
      const wasInert = frame.inert;
      frame.inert = true;
      return () => {
        frame.inert = wasInert;
      };
    },
  );
  createEffect(browserSidebarOpen, (open, previous) => {
    if (open && previous === false) onSettled(() => browserPreviewTrigger?.focus());
  });
  const selectedPane = () => (activeRightPanel() === "side-panel" ? null : sidePanel().selected);
  const [pageCovers, setPageCovers] = createSignal<readonly { menu: BrowserPageMenu | undefined }[]>([]);
  const coverBrowserPage: CoverBrowserPage = (menu) => {
    const entry = { menu };
    setPageCovers((entries) => [...entries, entry]);
    return () => setPageCovers((entries) => entries.filter((current) => current !== entry));
  };
  const browserServerId = () => props.server?.id ?? "";
  const pageTabs = createMemo(() => orderedBrowserTabs(browserServerId(), browserTabs()));
  const movePageTab = (tabId: string, index: number) => {
    const full = orderedBrowserTabs(browserServerId(), allBrowserTabs());
    const rest = pageTabs().filter((tab) => tab.id !== tabId);
    const without = full.filter((tab) => tab.id !== tabId);
    const next = rest[index];
    const last = rest.at(-1);
    const at = next
      ? without.findIndex((tab) => tab.id === next.id)
      : without.findIndex((tab) => tab.id === last?.id) + 1;
    moveBrowserTab(browserServerId(), full, tabId, at);
  };
  const browserPages = (browserSelected: () => boolean): SidePanelBrowsers => ({
    items: pageTabs().map((tab) => ({
      id: tab.id,
      title:
        tab.loading && !tab.title
          ? t("common.loading")
          : tab.title || browserDisplayUrl(tab.url) || t("browser.preview.pageFallback"),
      loading: tab.loading,
    })),
    selectedId: browserSelected() ? (activeBrowserTab()?.id ?? null) : null,
    onSelect: (tabId) => {
      openSidePanelPane("browser");
      if (activeBrowserTab()?.id !== tabId) activateBrowserTab(tabId);
    },
    onClose: (tabId) => {
      if (pageTabs().every((tab) => tab.id === tabId)) closeSidePanelPane("browser");
      void closeBrowserTab(tabId);
    },
    onMove: movePageTab,
  });
  const shownThread = () => (activeRightPanel() === "thread" ? shownPanelThreadId() : null);
  const browserPaneShown = () => activeRightPanel() === "browser" && props.browserEnabled !== false;
  const paneHasContent = (pane: SidePanelPane): boolean => {
    if (pane === "browser") return browserPaneShown();
    if (pane === "files") return filesServer() !== undefined && filesSource() !== undefined;
    if (pane === "question") return props.agent !== undefined;
    if (pane === "subagent") return true;
    return sidePanelPanes().includes(pane);
  };
  const mainPaneHasContent = (): boolean => {
    const mode = activeRightPanel();
    if (mode === "thread") return shownPanelThreadId() !== null;
    if (mode === "file-preview") return filePreviewOpen() && sidebarFilePreview() !== null;
    return isSidePanelPane(mode) && paneHasContent(mode);
  };
  const busyBrowserTabIds = createMemo(
    () => new Set(props.browserControlState.sessions.flatMap((session) => (session.tabId ? [session.tabId] : []))),
  );
  const launcherShown = () => sidePanelOpen() && !mainPaneHasContent();
  const shownFile = () => (filePreviewOpen() ? sidePanel().file : null);
  const openRoutineThread = async (routineId: string): Promise<boolean> => {
    const opened = (await props.threads?.onOpenRoutineThread(routineId)) ?? false;
    if (opened) setActiveRightPanel("none");
    return opened;
  };
  const sidePanelResizer = (controls: string) => (
    <PanelResizer
      class="right-panel-resizer"
      label={t("conversation.sidePanel.resize")}
      controls={controls}
      direction="right"
      value={sidePanelWidth()}
      defaultValue={SIDE_PANEL_DEFAULT}
      min={SIDE_PANEL_DEFAULT}
      max={sidePanelMaxWidth}
      onResize={setSidePanelWidth}
      onResizeEnd={saveSidePanelWidth}
      onParentResize={() => setSidePanelWidth(Math.round(Math.min(sidePanelMaxWidth(), readSidePanelWidth())))}
      onReset={() => {
        resetSidePanelWidth();
        setSidePanelWidth(SIDE_PANEL_DEFAULT);
      }}
    />
  );
  const sideThreadTabs = () => props.threads?.side.tabs ?? [];
  const moveSideThread = (id: string, index: number) => props.threads?.side.onMove(id, index);
  const sideThreadIds = createMemo(() => sideThreadTabs().map((thread) => thread.id));
  const listedThreads = createMemo(() => {
    const header = props.threads?.header;
    if (!header) return [];
    return [...header.tabs.filter((thread) => thread.kind === "draft"), ...header.threads];
  });
  const sidePanelBadges = createMemo((): Partial<Record<SidePanelPane, SidePanelPaneBadge>> => {
    const waiting = listedThreads().filter((thread) => thread.status.kind === "waiting").length;
    return waiting > 0
      ? { threads: { count: waiting, label: t("conversation.threads.waitingCount", { count: waiting }) } }
      : {};
  });
  const openListedThread = (id: string) => {
    if (sideThreadIds().includes(id)) movePanelThreadToChat(id);
    else props.threads?.header.onOpen(id);
  };
  const toggleListedThreadBeside = (id: string) => {
    if (sideThreadIds().includes(id)) movePanelThreadToChat(id);
    else moveThreadToPanel(id);
  };
  const keepPaneWidth = () => {};
  const mainPanes = () => sidePanelPanes().filter((pane) => !paneSplit(pane));
  const paneWidthChange = (split: boolean) => (split ? keepPaneWidth : setSidePanelWidth);
  const paneResizer = (split: boolean, controls: string) => (split ? undefined : sidePanelResizer(controls));
  const splitsShown = () => sidePanelOpen() && sideSplits().length > 0;
  const splitColumnHeight = () => {
    const element = conversationPanelElement();
    const header = element?.querySelector(":scope > .side-panel-header")?.getBoundingClientRect().height ?? 0;
    return Math.max(0, (element?.getBoundingClientRect().height ?? 0) - header);
  };
  const splitShare = () => {
    const count = sideSplits().length;
    return sideSplitShare(count) ?? count / (count + 1);
  };
  const splitAreaHeight = () => Math.round(splitShare() * splitColumnHeight());
  const splitAreaMax = () => splitColumnHeight() - SIDE_MAIN_GROUP_MIN;
  const shareOf = (height: number, whole: number) => Math.min(0.99, Math.max(0.01, height / whole));
  const resizeSplitArea = (height: number) => {
    const column = splitColumnHeight();
    if (column > 0) setSideSplitShare(sideSplits().length, shareOf(height, column));
  };
  const lowerGroupHeight = () => Math.round((lowerSplitShare() ?? 0.5) * splitAreaHeight());
  const resizeLowerGroup = (height: number) => {
    const area = splitAreaHeight();
    if (area > 0) setLowerSplitShare(shareOf(height, area));
  };
  const saveSplitResize = (resize: (height: number) => void) => (height: number) => {
    resize(height);
    saveSideSplitLayout();
  };
  const groupMoves = (group: number, tabCount: number): SidePanelMove[] => {
    const moves: SidePanelMove[] = [];
    if (tabCount > 1 && sideSplits().length < MAX_SIDE_SPLITS) moves.push("split");
    if (group >= 0) moves.push("up");
    if (group < sideSplits().length - 1) moves.push("down");
    return moves;
  };
  const moveFromGroup = (group: number) => (pane: SidePanelPane, move: SidePanelMove) =>
    moveSidePanelPane(
      pane,
      move === "split" ? { newGroupAt: group + 1 } : { group: move === "up" ? group - 1 : group + 1 },
    );
  const mainTabCount = () => sidePanel().panes.length + sidePanel().files.length + sideThreadTabs().length;
  const closeSplitGroup = (group: number) => {
    leaveSidePanelPanes([...(sideSplits()[group]?.panes ?? [])]);
  };
  const paneWindows = (): Partial<Record<SidePanelPane, () => void>> =>
    browserCanDetach()
      ? {
          browser: () => {
            openBrowserWindow();
            closeSidePanelPane("browser");
          },
        }
      : {};
  const filesPane = (split: boolean) => (
    <Show when={filesServer()}>
      {(server) => (
        <Show when={filesSource()}>
          {(source) => (
            <SidePanelPaneBoundary>
              <ChatFilesPanel
                serverId={server().id}
                source={source()}
                conversationTitle={filesTitle()}
                canManage
                onClose={() => closeSidePanelPane("files")}
                onPreviewFile={(file) => void previewAttachment(file)}
                onShowMessage={showFileMessage}
                workspaceAgents={workspaceAgents()}
                onOpenWorkspace={openAgentWorkspace}
                resizer={paneResizer(split, "conversation-files-panel")}
              />
            </SidePanelPaneBoundary>
          )}
        </Show>
      )}
    </Show>
  );
  const questionPane = (split: boolean) => (
    <Show when={props.agent}>
      {(agent) => (
        <SideQuestionPanel
          agent={agent()}
          bubbleStyle={bubbleStyle()}
          agents={props.agents}
          exchanges={sideQuestion().exchanges}
          skills={installedSkills()}
          skillsLoadFailed={installedSkillsLoadFailed()}
          mcpServers={mcpServers()}
          error={sideQuestion().error}
          draft={sideQuestion().draft}
          focusRequest={sideQuestion().focusRequest}
          onDraftChange={setSideQuestionDraft}
          onAsk={askSideQuestion}
          onUseAnswer={useSideAnswer}
          unavailableProvider={sideQuestionAnswers() ? undefined : providerDisplayName(agent().provider)}
          onClosePanel={() => closeSidePanelPane("question")}
          resizer={paneResizer(split, "side-question-panel")}
          onOpenLink={(url) => void openExternalMessageUrl(url)}
          macWindowControls={props.platform === "darwin"}
          remoteContent={remoteChatContent.enabled(props.server?.id ?? LOCAL_SERVER_ID)}
        />
      )}
    </Show>
  );
  const threadsPane = (split: boolean) => (
    <Show when={sidePanelPanes().includes("threads")}>
      <ThreadsPane
        threads={listedThreads()}
        activeId={props.threads?.header.activeId ?? ""}
        besideIds={sideThreadIds()}
        canStartNew={props.threads?.header.canStartNew ?? false}
        resizer={paneResizer(split, "threads-panel")}
        onOpen={openListedThread}
        onToggleBeside={toggleListedThreadBeside}
        onNew={startNewThread}
      />
    </Show>
  );
  const subagentPane = (split: boolean) => (
    <SubagentPanel
      subagent={panelSubagent()}
      agentName={props.agent?.name ?? ""}
      onClosePanel={() => closeSidePanelPane("subagent")}
      resizer={paneResizer(split, "subagent-panel")}
    />
  );
  const shownPages = (browserSelected: () => boolean) =>
    pageTabsShown(simpleMode()) ? browserPages(browserSelected) : undefined;
  const pageTabsChoice = {
    get shown() {
      return pageTabsShown(simpleMode());
    },
    onChange: showPageTabs,
  };
  const browserPane = (split: boolean) => (
    <SidePanelPaneBoundary>
      <BrowserPreviewSidebar
        tabs={browserTabs()}
        busyTabIds={busyBrowserTabIds()}
        hidden={browserExpandedOpen()}
        suspended={props.browserVisibilitySuspended || props.globalOverlayOpen}
        contextKey={`${props.server?.id ?? "local"}:${props.agent?.id ?? ""}`}
        maxWidth={sidePanelMaxWidth}
        onWidthChange={paneWidthChange(split)}
        onOpenTab={(tabId, trigger) => {
          browserPreviewTrigger = trigger;
          if (activeBrowserTab()?.id !== tabId) activateBrowserTab(tabId);
          setActiveRightPanel("browser-expanded");
        }}
        onCloseTab={(tabId) => void closeBrowserTab(tabId)}
        onNewTab={() => void openBrowserAddress(BROWSER_NEW_TAB_URL, true)}
        pageShown={pageTabsShown(simpleMode()) && browserTabs().length > 0 && !browserWindowShown()}
      >
        <BrowserFullViewAdapter
          pane={{
            open: browserSidebarOpen() && !browserExpandedOpen(),
            coveringMenus: pageCovers().map((entry) => entry.menu),
          }}
        />
      </BrowserPreviewSidebar>
    </SidePanelPaneBoundary>
  );
  const settingsPane = (split: boolean) => (
    <>
      {channel ? (
        <channel.SettingsPane
          maxWidth={sidePanelMaxWidth}
          onWidthChange={paneWidthChange(split)}
          onClose={() => closeSidePanelPane("settings")}
          registerLeaveGuard={registerSettingsLeaveGuard}
        />
      ) : null}
      <Show when={props.agent}>
        {(agent) => (
          <SidePanelPaneBoundary>
            <AgentSettingsPanel
              localHost={props.server !== undefined}
              routineRunCommand={routineRunCommand()}
              folders={folderCalls()}
              instructionsFile={instructionsCalls()}
              sessionSettingsEditable={props.server !== undefined}
              skillsMarketplaceOpen={props.skillsMarketplaceOpen}
              workspaceCovered={props.workspaceCovered}
              onAddFromMarketplace={props.server !== undefined ? props.onOpenMarketplace : undefined}
              skillsMode={agentSkillsMode(props.server)}
              skillsServerId={props.server?.id}
              previewWorkspaceFile={(path) =>
                conversationRuntime().agent.previewWorkspaceFile({ agentId: agent().id, path, exactPath: true })
              }
              tablesVisible={props.server !== undefined}
              autoApprove={props.agentAutoApproves}
              onUpdatePermissions={props.onUpdateAgentPermissions}
              computerUseEditable={props.server !== undefined}
              privateChatEditable={props.server !== undefined}
              automationEditable={props.server !== undefined}
              busyMessageModeEditable={props.server !== undefined}
              busyMessageDefaultIsHost={false}
              roleModeEditable={props.server !== undefined}
              newChatEditable={props.server !== undefined}
              quickAcknowledgementEditable={props.server !== undefined}
              builtinMemoryEditable={props.server !== undefined}
              fastMode={fastMode()}
              ultrafast={ultrafast()}
              onFastModeChange={fastModeChange()}
              backupModelsEditable={props.server !== undefined}
              usageLimited={props.usageLimited}
              providerFailed={props.providerFailed}
              defaultBusyMessageMode={props.defaultBusyMessageMode}
              agentDefaults={localAgentDefaults()}
              memoryLimit={agentMemoryLimit()}
              agents={props.agents}
              onStartNewChat={props.onClearAgentContext}
              onDeleteHistory={props.onDeleteAgentHistory}
              onDeleteAgent={props.onDeleteAgent}
              onCreateSkill={
                props.server !== undefined &&
                agentReady() &&
                !agentSubmitting() &&
                controller.voicePhase() === "idle" &&
                !controller.editingDeliveryId()
                  ? () => {
                      if (!props.agent || !props.server) return;
                      controller.startSkillCreation({ serverId: props.server.id, agentId: props.agent.id });
                      setActiveRightPanel("none");
                    }
                  : undefined
              }
              onTrySkill={
                props.server !== undefined &&
                agentReady() &&
                !agentSubmitting() &&
                controller.voicePhase() === "idle" &&
                !controller.editingDeliveryId()
                  ? (skill) => {
                      if (!props.agent || !props.server) return;
                      controller.appendSkillExample({ serverId: props.server.id, agentId: props.agent.id }, skill);
                      setActiveRightPanel("none");
                    }
                  : undefined
              }
              onOpenUsage={panelProps.onOpenUsage}
              onOpenApps={props.server !== undefined ? props.onOpenMarketplace : undefined}
              agent={agent()}
              runtimeSettings={{
                provider: settingsProvider(),
                model: settingsModel(),
                reasoningEffort: settingsReasoning(),
              }}
              runtimeDefaults={runtimeDefaults()}
              agentStatus={props.agentStatus}
              providerRuntimeStatuses={props.providerRuntimeStatuses}
              customProviders={props.customProviders}
              customAgents={props.customAgents}
              onDownloadProvider={props.onDownloadProvider}
              onCancelProviderDownload={props.onCancelProviderDownload}
              onConnectProvider={props.onConnectProvider}
              canConnectProvider={props.canConnectProvider}
              onManageProviders={props.onManageProviders}
              browserProfileCalls={props.server !== undefined ? browserProfileCalls() : undefined}
              onManageBrowserProfiles={props.onManageBrowserProfiles}
              notificationLevelCalls={notificationLevelCalls()}
              serverNotificationLevel={props.server?.notificationLevel}
              onOpenNotificationSettings={
                props.onOpenNotificationSettings && props.server ? openNotificationSettings : undefined
              }
              modelOptions={props.modelOptions}
              working={agentActivity() === "Working"}
              maxWidth={sidePanelMaxWidth}
              onClose={() => closeSidePanelPane("settings")}
              registerLeaveGuard={registerSettingsLeaveGuard}
              onWidthChange={paneWidthChange(split)}
              onUpdateAgent={props.onUpdateAgent}
              onUpdateRuntimeSettings={updateRuntimeSettings}
              onSetAgentAvatar={props.onSetAgentAvatar}
              skillSelectionRequest={skillSettingsRequest()?.agentId === agent().id ? skillSettingsRequest() : null}
              onSkillsClosed={() => clearSkillSettingsRequest(agent().id)}
              instructionsRequest={
                instructionsSettingsRequest()?.agentId === agent().id ? instructionsSettingsRequest() : null
              }
              settingReveal={agentSettingRowRequest()?.agentId === agent().id ? agentSettingRowRequest() : null}
              onSettingRevealHandled={handleAgentSettingRowRequest}
              routineSelectionRequest={
                routineSettingsRequest()?.agentId === agent().id ? routineSettingsRequest() : null
              }
              onRoutineSelectionRequestHandled={handleRoutineSettingsRequest}
              onOpenRoutineRun={props.onOpenSearchMessage ? openRoutineRunMessage : undefined}
              onOpenRoutineThread={props.threads ? openRoutineThread : undefined}
              files={agentFiles(props.server, agent().id)}
              eventRoutines={desktopChatEventRoutinesApi(props.server, undefined)}
            />
          </SidePanelPaneBoundary>
        )}
      </Show>
    </>
  );
  const computerPane = (split: boolean) => (
    <Show when={props.agent}>
      {(agent) => (
        <SidePanelPaneBoundary>
          <LinuxComputerPane
            agentId={agent().id}
            agentName={agent().name}
            resizer={paneResizer(split, "linux-computer-panel")}
          />
        </SidePanelPaneBoundary>
      )}
    </Show>
  );
  const buildersPane = (split: boolean) => (
    <SidePanelPaneBoundary>
      <BuilderModelsPane resizer={paneResizer(split, "builder-models-panel")} />
    </SidePanelPaneBoundary>
  );
  const splitPane = (pane: SidePanelPane) => {
    if (pane === "computer") return computerPane(true);
    if (pane === "builders") return buildersPane(true);
    if (pane === "files") return filesPane(true);
    if (pane === "question") return questionPane(true);
    if (pane === "threads") return threadsPane(true);
    if (pane === "subagent") return subagentPane(true);
    if (pane === "settings") return settingsPane(true);
    return <Show when={browserSidebarOpen()}>{browserPane(true)}</Show>;
  };
  return (
    <>
      <Show when={sidePanelOpen()}>
        <BrowserPageCover value={coverBrowserPage}>
          <SidePanelHeader
            panes={sidePanel().panes}
            selected={selectedPane()}
            available={mainPanes()}
            badges={sidePanelBadges()}
            maximized={sidePanel().maximized}
            settingsLabel={channel ? t("channel.settings.title") : undefined}
            onSelect={openSidePanelPane}
            onClose={(pane) => leaveSidePanelPanes([pane])}
            threads={{
              items: sideThreadTabs(),
              selectedId: shownThread(),
              onSelect: openPanelThread,
              onClose: closePanelThread,
              onMove: moveSideThread,
              onToChat: movePanelThreadToChat,
              onArchive: props.threads?.header.onArchive,
              onDelete: props.threads?.header.onDelete,
            }}
            files={{
              items: sidePanel().files,
              selectedKey: shownFile(),
              onSelect: openSidePanelFile,
              onClose: closeSidePanelFile,
              onMove: moveSidePanelFile,
            }}
            browsers={shownPages(() => selectedPane() === "browser")}
            pageTabs={pageTabsChoice}
            onToggleMaximized={() => setSidePanelMaximized(!sidePanel().maximized)}
            onCollapse={toggleSidePanel}
            outerToggle={(!simpleMode() || channel !== undefined) && sidePanelToggle() !== undefined}
            moves={groupMoves(-1, mainTabCount())}
            onMove={moveFromGroup(-1)}
            windows={paneWindows()}
            onNewBrowserTab={() => {
              openSidePanelPane("browser");
              void openBrowserAddress(BROWSER_NEW_TAB_URL, true);
            }}
          />
        </BrowserPageCover>
      </Show>

      <Show when={!simpleMode() || channel ? sidePanelToggle() : undefined}>
        {(toggle) => (
          <div class="side-panel-toggle-slot no-drag">
            <SidePanelToggle {...toggle()} />
          </div>
        )}
      </Show>

      <Show when={launcherShown()}>
        <aside
          id="side-panel-launcher"
          class="browser-panel side-panel-empty"
          aria-label={t("conversation.sidePanel.label")}
        >
          {sidePanelResizer("side-panel-launcher")}
          <SidePanelLauncher
            available={mainPanes()}
            badges={sidePanelBadges()}
            settingsLabel={channel ? t("channel.settings.title") : undefined}
            onOpen={openSidePanelPane}
          />
        </aside>
      </Show>

      <Show when={filePreviewOpen() && sidebarFilePreview()}>
        {(file) => {
          const attached = () => {
            const source = file().source;
            return source.kind === "attachment" ? source.attachment : null;
          };
          return (
            <SidePanelPaneBoundary>
              <FilePreviewPanel
                allowExternalOpen
                macWindowControls={props.platform === "darwin"}
                remoteContent={remoteChatContent.enabled(props.server?.id ?? LOCAL_SERVER_ID)}
                preview={file().preview}
                directory={file().directory ?? null}
                agents={props.agents}
                maxWidth={sidePanelMaxWidth}
                onWidthChange={setSidePanelWidth}
                onOpenLink={(url) => void openExternalMessageUrl(url)}
                onOpenSharedFile={(path) => openSharedFile(path, "here")}
                onOpenWorkspaceFile={previewWorkspaceAgentId() ? openWorkspaceFolderEntry : undefined}
                onOpenWorkspaceFolder={openWorkspaceFolder}
                onBack={sidebarFileBack() === null ? undefined : openSidebarFileBack}
                sourceUrl={openedAttachmentUrl(attached()?.previewUrl)}
                pageUrl={htmlAttachmentPageUrl(attached()) ?? file().preview?.pageUrl}
                fileKey={previewFileKey()}
                selectionQuoteId={previewQuoteId()}
                onPageQuote={(text) => {
                  const quoteId = previewQuoteId();
                  if (quoteId) quoteSelection(quoteId, text);
                }}
                onPageContext={(text) => {
                  const id = attached()?.id;
                  if (id) setPreviewPageContext(id, text);
                }}
                onPageMessage={addPreviewPageText}
                isPageAppShortcut={isChatVisualAppShortcut}
                quoteShortcut={deviceQuoteShortcut(props.platform)}
                onOpenExternally={openSidebarFileExternally}
                onDownload={downloadSidebarFile}
                onReveal={revealSidebarFile}
                onClose={closeShownSidePanelFile}
              />
            </SidePanelPaneBoundary>
          );
        }}
      </Show>

      <Show when={activeRightPanel() === "files"}>{filesPane(false)}</Show>

      <Show when={activeRightPanel() === "question"}>{questionPane(false)}</Show>

      <Show when={voicePill()} keyed>
        {(shown) => (
          <VoiceConversationPane
            open={!voicePillClosing()}
            onClosed={() => {
              if (voicePill() !== shown) return;
              setVoicePill(null);
              setVoicePillClosing(false);
            }}
          />
        )}
      </Show>

      <Show when={shownThread()} keyed>
        {(threadId) => <ConversationSideThread threadId={threadId} resizer={sidePanelResizer("side-thread-panel")} />}
      </Show>

      <Show when={activeRightPanel() === "threads"}>{threadsPane(false)}</Show>

      <Show when={activeRightPanel() === "subagent"}>{subagentPane(false)}</Show>

      <Show when={activeRightPanel() === "computer" && paneHasContent("computer")}>{computerPane(false)}</Show>

      <Show when={activeRightPanel() === "builders" && paneHasContent("builders")}>{buildersPane(false)}</Show>

      <Show when={browserPaneShown() || (browserExpandedOpen() && !paneSplit("browser"))}>{browserPane(false)}</Show>

      <Show when={browserSidebarOpen() || browserExpandedOpen()}>
        <Portal>
          <div class="ui-dialog-overlay browser-expanded-backdrop" hidden={!browserExpandedOpen()} aria-hidden="true" />
          <BrowserFullViewAdapter />
        </Portal>
      </Show>

      <Show when={browserWindowShown()}>
        <BrowserWindowBridge />
      </Show>

      <Show when={activeRightPanel() === "settings"}>{settingsPane(false)}</Show>

      <Show when={splitsShown()}>
        <BrowserPageCover value={coverBrowserPage}>
          <section id="side-splits" class="side-splits" data-side-split aria-label={t("conversation.sidePanel.groups")}>
            <PanelResizer
              class="side-splits-resizer"
              label={t("conversation.sidePanel.resizeGroups")}
              controls="side-splits"
              direction="bottom"
              value={splitAreaHeight()}
              defaultValue={splitAreaHeight()}
              min={SIDE_SPLIT_MIN * sideSplits().length}
              max={splitAreaMax}
              onResize={resizeSplitArea}
              onResizeEnd={saveSplitResize(resizeSplitArea)}
              onReset={() => {
                setSideSplitShare(sideSplits().length, null);
                saveSideSplitLayout();
              }}
            />
            <For each={sideSplits()} keyed={false}>
              {(group, index) => (
                <div class="side-split" id={`side-split-${index + 2}`}>
                  <Show when={index === 1}>
                    <PanelResizer
                      class="side-splits-resizer"
                      label={t("conversation.sidePanel.resizeGroup", { number: index + 2 })}
                      controls={`side-split-${index + 2}`}
                      direction="bottom"
                      value={lowerGroupHeight()}
                      defaultValue={Math.round(splitAreaHeight() / 2)}
                      min={SIDE_SPLIT_MIN}
                      max={() => splitAreaHeight() - SIDE_SPLIT_MIN}
                      onResize={resizeLowerGroup}
                      onResizeEnd={saveSplitResize(resizeLowerGroup)}
                      onReset={() => {
                        setLowerSplitShare(null);
                        saveSideSplitLayout();
                      }}
                    />
                  </Show>
                  <SidePanelHeader
                    split
                    label={t("conversation.sidePanel.group", { number: index + 2 })}
                    panes={group().panes}
                    selected={group().selected}
                    available={sidePanelPanes()}
                    badges={sidePanelBadges()}
                    maximized={false}
                    settingsLabel={channel ? t("channel.settings.title") : undefined}
                    onSelect={(pane) =>
                      group().panes.includes(pane) ? openSidePanelPane(pane) : moveSidePanelPane(pane, { group: index })
                    }
                    onClose={(pane) => leaveSidePanelPanes([pane])}
                    onToggleMaximized={keepPaneWidth}
                    onCollapse={() => closeSplitGroup(index)}
                    moves={groupMoves(index, group().panes.length)}
                    onMove={moveFromGroup(index)}
                    windows={paneWindows()}
                    onCloseGroup={() => closeSplitGroup(index)}
                    browsers={shownPages(() => group().selected === "browser")}
                    pageTabs={pageTabsChoice}
                  />
                  <div class="side-split-body">
                    <Show when={group().selected} keyed>
                      {(pane) => splitPane(pane)}
                    </Show>
                  </div>
                </div>
              )}
            </For>
          </section>
        </BrowserPageCover>
      </Show>

      <Show when={messageLinkRelay()} keyed>
        {(relay) => (
          <McpSignInRelayDialog
            name={relay.page.authorizeHost}
            hostName={props.server?.name ?? ""}
            page={relay.page}
            onOpen={openMessageLinkRelay}
            onPaste={pasteMessageLinkRelay}
            onCancel={cancelMessageLinkRelay}
          />
        )}
      </Show>
    </>
  );
}

const AgentSettingsPanel = lazy(loadAgentSettingsPanel);
const BrowserFullViewAdapter = lazy(() => import("./BrowserFullViewAdapter"));
const BrowserWindowBridge = lazy(() => import("./BrowserWindowBridge"));
const FilePreviewPanel = lazy(() => import("./FilePreviewPanel"));
const ChatFilesPanel = lazy(() => import("../files/ChatFilesPanel"));

const BrowserPreviewSidebar = lazy(() => import("./BrowserPreviewSidebar"));
