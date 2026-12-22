import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import {
  type AgentEvent,
  type AgentRuntimeSnapshot,
  type BrowserDisplayState,
  type ChannelSummary,
  type ChatWindowTarget,
  type ClientAgentSummary,
  type HiddenAgentsSnapshot,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
  latestTurnAnswer,
  type MissionAlert,
  type ServerNotificationLevel,
  type ServerSummary,
  type SpeechModelStatus,
  type UrgentAlert,
  type VoiceLiveEvent,
  type VoiceModelStatus,
  type VoiceServerSettings,
  type VoiceStreamTranscript,
} from "@marion/contracts/ipc";
import type { MachineAlertEvent } from "@marion/contracts/team-protocol/machine-resources-v1";
import type { AppFormat, AppTranslate } from "@marion/i18n";
import { createMarionLogger, redactText, toLogValue } from "@marion/logging";
import {
  type AgentNotificationChannel,
  agentEventAgentId,
  agentEventCanNotify,
  agentEventNeedsUser,
  agentEventRequestThread,
  notificationForAgentEvent,
  notificationForUsageLimit,
  notificationRequestKey,
  settledRequestKeys,
  teammateTurnCompleted,
} from "@marion/team-client/agent-notifications";
import { channelReplyNotifications, newChannelReplies } from "@marion/team-client/channel-notifications";
import { BrowserWindow, Notification } from "electron";
import { isNoUpdateAnswer } from "../backend/agent/routine-quiet-runs";
import type { AgentService } from "../backend/agent-service";
import { runCauseEffect } from "../backend/effect-boundary";
import type { WorkflowNotice } from "../backend/workflows/workflows";
import {
  closeRetainedNotification,
  desktopAgentEventLevel,
  type NotificationChat,
  RETAINED_NOTIFICATION_LIMIT,
  releaseWhenNotificationGone,
  showRetainedNotification,
} from "./desktop-notifications";
import type { LocalPerson } from "./local-person";
import { ownerWatches } from "./owner-presence";
import { broadcastToRenderers, sendToRenderer } from "./renderer-ipc";

const logger = createMarionLogger("renderer-forwarders");

type NotifyLevel = (
  agentLevels: ReadonlyMap<string, ServerNotificationLevel> | null,
  hiddenAgentIds?: ReadonlySet<string> | null,
) => ServerNotificationLevel | null;

export interface RendererForwarderDependencies {
  getMainWindow: () => BrowserWindow | null;
  getChatWindows: () => BrowserWindow[];
  chatWindowTarget: (window: BrowserWindow) => ChatWindowTarget | null;
  getAgentService: () => Pick<AgentService, "listAgents" | "listHiddenAgents" | "readTask" | "channels"> | null;
  getLocalPerson: () => LocalPerson | null;
  localServerName: () => string | null;
  localServerNotificationLevel: () => ServerNotificationLevel;
  ownAgentNotificationLevels: () => ReadonlyMap<string, ServerNotificationLevel>;
  showMainWindow: (window: BrowserWindow) => void;
  getTranslate: () => AppTranslate;
  getFormat: () => AppFormat;
  desktopNotificationsEnabled: () => boolean;
  notificationPreviewEnabled: () => boolean;
  openMainWindow: () => Promise<BrowserWindow>;
  urgentAlert: (alert: UrgentAlert) => void;
  ownerAway: () => boolean;
}

const ANSWER_LOOKUP_LIMIT = 20;
const WORKFLOW_NOTICE_LENGTH = 200;
const CHANNEL_READ_GAP_MS = 250;

export function createRendererForwarders({
  getMainWindow,
  getChatWindows,
  chatWindowTarget,
  getAgentService,
  getLocalPerson,
  localServerName,
  localServerNotificationLevel,
  showMainWindow,
  getTranslate,
  getFormat,
  desktopNotificationsEnabled,
  notificationPreviewEnabled,
  ownAgentNotificationLevels,
  openMainWindow,
  urgentAlert,
  ownerAway,
}: RendererForwarderDependencies) {
  function liveMainWindow(): BrowserWindow | null {
    const window = getMainWindow();
    return window && !window.isDestroyed() ? window : null;
  }

  function appWindows(): (BrowserWindow | null)[] {
    const chats = getChatWindows().filter((window) => !window.isDestroyed());
    return [liveMainWindow(), ...chats];
  }

  function appFocused(): boolean {
    return (
      liveMainWindow()?.isFocused() === true ||
      getChatWindows().some((chatWindow) => !chatWindow.isDestroyed() && chatWindow.isFocused())
    );
  }

  function openApp(then: (window: BrowserWindow) => void): void {
    const current = liveMainWindow();
    if (current) {
      showMainWindow(current);
      then(current);
      return;
    }
    void openMainWindow()
      .then((window) => {
        showMainWindow(window);
        then(window);
      })
      .catch((error: unknown) =>
        logger.error("The main window could not open from a notification.", toLogValue(error)),
      );
  }

  function windowShowsConversation(window: BrowserWindow | null, serverId: string, agentId: string | null): boolean {
    if (agentId === null || window === null) return true;
    const chat = chatWindowTarget(window);
    return chat === null || (chat.serverId === serverId && chat.agentId === agentId);
  }

  function forwardAgentEvent(serverId: string, event: AgentEvent, bufferedLive = false): void {
    const scoped = bufferedLive ? { serverId, event, bufferedLive } : { serverId, event };
    const agentId = conversationAgentId(event);
    for (const target of appWindows()) {
      if (windowShowsConversation(target, serverId, agentId)) {
        sendToRenderer(target, IPC_ENDPOINTS.agent.scopedEvent, scoped);
      }
    }
    void notifyAgentEvent(serverId, event).catch((error: unknown) =>
      logger.warn("An agent notification could not be shown.", toLogValue(error)),
    );
    if (event.type === "channels-changed") refreshChannels(serverId);
  }

  const channelLists = new Map<string, ChannelSummary[]>();
  const channelReads = new Map<string, boolean>();
  const channelNotifications = new Map<string, Notification>();
  const chatNotifications = new Map<string, Set<Notification>>();

  function chatKey(serverId: string, chat: NotificationChat): string {
    return "channelId" in chat ? `${serverId}\nchannel:${chat.channelId}` : `${serverId}\nagent:${chat.agentId}`;
  }

  function trackChatNotification(serverId: string, chat: NotificationChat, notification: Notification): void {
    const key = chatKey(serverId, chat);
    const shown = chatNotifications.get(key) ?? new Set<Notification>();
    chatNotifications.set(key, shown);
    shown.add(notification);
    for (const oldest of shown) {
      if (shown.size <= RETAINED_NOTIFICATION_LIMIT) break;
      shown.delete(oldest);
    }
    const release = () => {
      shown.delete(notification);
      if (shown.size === 0 && chatNotifications.get(key) === shown) chatNotifications.delete(key);
    };
    releaseWhenNotificationGone(notification, release);
  }

  function closeChatNotifications(serverId: string, chat: NotificationChat): void {
    if (!appFocused()) return;
    const key = chatKey(serverId, chat);
    const shown = chatNotifications.get(key);
    if (!shown) return;
    chatNotifications.delete(key);
    for (const notification of shown) closeRetainedNotification(notification);
  }

  function localServer(serverId: string): Pick<ServerSummary, "notificationsMuted" | "notificationLevel"> | undefined {
    if (serverId !== LOCAL_SERVER_ID) return undefined;
    return { notificationsMuted: false, notificationLevel: localServerNotificationLevel() };
  }

  function replyLevel(serverId: string) {
    const server = localServer(serverId);
    if (!desktopNotificationsEnabled() || !server || server.notificationsMuted) return null;
    return server.notificationLevel;
  }

  function refreshChannels(serverId: string): void {
    if (replyLevel(serverId) !== "all") {
      channelLists.delete(serverId);
      return;
    }
    if (channelReads.has(serverId)) {
      channelReads.set(serverId, true);
      return;
    }
    channelReads.set(serverId, false);
    void (async () => {
      do {
        channelReads.set(serverId, false);
        const startedAt = Date.now();
        const next = await readChannels(serverId);
        if (next) await notifyChannelReplies(serverId, next);
        const gap = CHANNEL_READ_GAP_MS - (Date.now() - startedAt);
        if (channelReads.get(serverId) && gap > 0) await delay(gap, undefined, { ref: false });
      } while (channelReads.get(serverId));
    })()
      .catch((error: unknown) => logger.warn("Channel replies could not be read for notifications.", toLogValue(error)))
      .finally(() => channelReads.delete(serverId));
  }

  async function readChannels(serverId: string): Promise<ChannelSummary[] | null> {
    if (serverId !== LOCAL_SERVER_ID) return null;
    const actor = getLocalPerson()?.channelActor();
    return actor ? (getAgentService()?.channels.store.list(actor.id, true) ?? null) : null;
  }

  async function notifyChannelReplies(serverId: string, next: ChannelSummary[]): Promise<void> {
    const previous = channelLists.get(serverId) ?? null;
    channelLists.set(serverId, next);
    if (!previous || !Notification.isSupported()) return;
    const level = () => (appFocused() ? null : replyLevel(serverId));
    if (level() !== "all" || newChannelReplies(previous, next).length === 0) return;
    const agents = notificationAgents(serverId);
    const levelLookup = agentNotificationLevels(serverId);
    const agentLevels = levelLookup instanceof Promise ? await levelLookup : levelLookup;
    const current = level();
    if (!current) return;
    const replies = channelReplyNotifications(previous, next, {
      agents,
      translate: getTranslate(),
      level: current,
      agentLevels,
      redact: notificationPreviewEnabled() ? redactText : null,
    });
    for (const reply of replies) {
      const key = `${serverId}\n${reply.channelId}`;
      const notification = new Notification({ title: reply.title, body: reply.body });
      const shown = channelNotifications.get(key);
      if (shown) closeRetainedNotification(shown);
      channelNotifications.set(key, notification);
      const release = () => {
        if (channelNotifications.get(key) === notification) channelNotifications.delete(key);
      };
      releaseWhenNotificationGone(notification, release);
      notification.on("click", () =>
        openApp((window) =>
          sendToRenderer(window, IPC_ENDPOINTS.notifications.opened, {
            serverId,
            agentId: reply.agentId,
            threadId: null,
            channelId: reply.channelId,
          }),
        ),
      );
      trackChatNotification(serverId, { channelId: reply.channelId }, notification);
      showRetainedNotification(notification);
    }
  }

  function eventChannel(
    serverId: string,
    event: AgentEvent,
  ): AgentNotificationChannel | null | Promise<AgentNotificationChannel | null> {
    const threadId = agentEventRequestThread(event);
    if (threadId === null) return null;
    if (serverId !== LOCAL_SERVER_ID) return null;
    const store = getAgentService()?.channels.store;
    const channelId = store?.channelForThread(threadId);
    return store && channelId ? { id: channelId, name: store.get(channelId).name } : null;
  }

  function notificationAgents(serverId: string): ClientAgentSummary[] {
    if (serverId !== LOCAL_SERVER_ID) return [];
    return getAgentService()?.listAgents() ?? [];
  }

  function agentNotificationLevels(
    serverId: string,
  ): ReadonlyMap<string, ServerNotificationLevel> | Promise<ReadonlyMap<string, ServerNotificationLevel>> {
    if (serverId === LOCAL_SERVER_ID) return ownAgentNotificationLevels();
    return new Map();
  }

  function userHiddenAgentIds(serverId: string): ReadonlySet<string> | Promise<ReadonlySet<string>> {
    const ids = (snapshot: HiddenAgentsSnapshot | undefined) =>
      new Set(snapshot?.agents.map((agent) => agent.agentId) ?? []);
    return ids(serverId === LOCAL_SERVER_ID ? getAgentService()?.listHiddenAgents() : undefined);
  }

  const requestNotifications = new Map<string, Notification | null>();

  function withdrawRequestNotification(key: string): void {
    if (!requestNotifications.has(key)) return;
    const notification = requestNotifications.get(key);
    requestNotifications.delete(key);
    if (notification) closeRetainedNotification(notification);
  }

  function withdrawResolvedNotification(serverId: string, event: AgentEvent): void {
    if (event.type !== "agent-input-resolved" && event.type !== "browser-takeover-resolved") return;
    const key = notificationRequestKey(serverId, event);
    if (key) withdrawRequestNotification(key);
  }

  function withdrawSettledNotifications(serverId: string, snapshot: AgentRuntimeSnapshot): void {
    for (const key of settledRequestKeys(serverId, snapshot, requestNotifications.keys()))
      withdrawRequestNotification(key);
  }

  async function notifyAgentEvent(serverId: string, received: AgentEvent): Promise<void> {
    withdrawResolvedNotification(serverId, received);
    if (received.type === "mission-alert") {
      forwardMissionAlert(serverId, received.alert);
      return;
    }
    if (received.type === "thread-turn-completed" && !received.routine) return;
    if (teammateTurnCompleted(received)) return;
    const routineTaskId = received.type === "thread-turn-completed" ? received.taskId : null;
    const event = received.type === "thread-turn-completed" ? received.turn : received;
    if (!agentEventCanNotify(event) && event.type !== "usage-limit-reached" && event.type !== "subagent-failed") return;
    const notifyLevel: NotifyLevel = (agentLevels, hiddenAgentIds = null) => {
      const server = localServer(serverId);
      if (appFocused() || !server) return null;
      return desktopAgentEventLevel(event, server, desktopNotificationsEnabled(), agentLevels, hiddenAgentIds);
    };
    if (agentEventNeedsUser(event)) sendUrgentAlert(serverId, event);
    const agentId = event.type === "usage-limit-reached" ? null : agentEventAgentId(event);
    const mostOpen = agentId === null ? null : new Map([[agentId, "all" as const]]);
    if (!notifyLevel(mostOpen) || !Notification.isSupported()) return;
    const requestKey = notificationRequestKey(serverId, event);
    if (!requestKey) return showAgentNotification(serverId, event, notifyLevel, null, routineTaskId);
    if (!requestNotifications.has(requestKey)) requestNotifications.set(requestKey, null);
    try {
      await showAgentNotification(serverId, event, notifyLevel, requestKey, null);
    } finally {
      if (requestNotifications.get(requestKey) === null) requestNotifications.delete(requestKey);
    }
  }

  async function showAgentNotification(
    serverId: string,
    event: AgentEvent,
    notifyLevel: NotifyLevel,
    requestKey: string | null,
    routineTaskId: string | null,
  ): Promise<void> {
    const preview = notificationPreviewEnabled();
    const answer =
      preview && event.type === "turn-completed" && event.status === "completed"
        ? routineTaskId
          ? routineTurnAnswer(event.agentId, routineTaskId, event.turnId)
          : turnAnswer(serverId, event.agentId, event.turnId)
        : null;
    const agents = notificationAgents(serverId);
    const reply = answer ? await answer : null;
    const lookup = eventChannel(serverId, event);
    const channel = lookup instanceof Promise ? await lookup : lookup;
    const levelLookup = agentNotificationLevels(serverId);
    const levels = levelLookup instanceof Promise ? await levelLookup : levelLookup;
    const open = notifyLevel(levels);
    const hiddenLookup =
      open === "all" && event.type !== "usage-limit-reached" && !agentEventNeedsUser(event)
        ? userHiddenAgentIds(serverId)
        : null;
    const level =
      hiddenLookup === null
        ? open
        : notifyLevel(levels, hiddenLookup instanceof Promise ? await hiddenLookup : hiddenLookup);
    const content = !level
      ? null
      : event.type === "usage-limit-reached"
        ? notificationForUsageLimit(event, agents, getTranslate(), getFormat(), level)
        : notificationForAgentEvent(
            event,
            agents,
            getTranslate(),
            level,
            preview && notificationPreviewEnabled() ? { reply, redact: redactText } : null,
            channel,
          );
    if (!content || (requestKey && !requestNotifications.has(requestKey))) return;
    const notification = new Notification({ title: content.title, body: content.body });
    if (requestKey) {
      const previous = requestNotifications.get(requestKey);
      if (previous) closeRetainedNotification(previous);
      requestNotifications.set(requestKey, notification);
      for (const oldest of requestNotifications.keys()) {
        if (requestNotifications.size <= RETAINED_NOTIFICATION_LIMIT) break;
        requestNotifications.delete(oldest);
      }
      const release = () => {
        if (requestNotifications.get(requestKey) === notification) requestNotifications.delete(requestKey);
      };
      releaseWhenNotificationGone(notification, release);
    }
    notification.on("click", () =>
      openApp((current) =>
        sendToRenderer(current, IPC_ENDPOINTS.notifications.opened, {
          serverId,
          agentId: content.agentId,
          threadId: content.threadId,
          ...(content.channelId ? { channelId: content.channelId } : {}),
        }),
      ),
    );
    const ownThreadId = agents.find((agent) => agent.id === content.agentId)?.threadId ?? null;
    if (content.channelId) trackChatNotification(serverId, { channelId: content.channelId }, notification);
    else if (!routineTaskId && (ownThreadId === null || ownThreadId === content.threadId))
      trackChatNotification(serverId, { agentId: content.agentId }, notification);
    showRetainedNotification(notification);
  }

  async function turnAnswer(serverId: string, agentId: string, turnId: string): Promise<string | null> {
    const page =
      serverId === LOCAL_SERVER_ID
        ? getLocalPerson()?.readAgentConversationPage(agentId, { type: "latest" }, ANSWER_LOOKUP_LIMIT)
        : undefined;
    if (!page) return null;
    const loaded = await runCauseEffect(page).catch((error: unknown) => {
      logger.warn("The reply for a notification could not be read.", toLogValue(error));
      return null;
    });
    const answer = loaded && latestTurnAnswer(loaded.messages, turnId)?.text;
    return answer && !isNoUpdateAnswer(answer) ? answer : null;
  }

  function routineTurnAnswer(agentId: string, taskId: string, turnId: string): string | null {
    try {
      const snapshot = getAgentService()?.readTask(agentId, taskId);
      const answer = snapshot && latestTurnAnswer(snapshot.messages, turnId)?.text;
      return answer && !isNoUpdateAnswer(answer) ? answer : null;
    } catch (error) {
      logger.warn("The routine reply for a notification could not be read.", toLogValue(error));
      return null;
    }
  }

  function ownerWatching(): boolean {
    return ownerWatches({ focused: appFocused(), away: ownerAway() });
  }

  function forwardMissionAlert(serverId: string, alert: MissionAlert): void {
    if (ownerWatching()) return;
    const translate = getTranslate();
    const title = translate(alert.kind === "blocked" ? "notification.missionBlocked" : "notification.missionEnded");
    const body = redactText(alert.reason ? `${alert.objective}: ${alert.reason}` : alert.objective).trim();
    if (localServer(serverId))
      urgentAlert({
        kind: alert.kind,
        title,
        body,
        deepLink: { agentId: alert.agentId, threadId: alert.threadId },
      });
    if (!desktopNotificationsEnabled() || !Notification.isSupported()) return;
    const shownBody = notificationPreviewEnabled() ? body : translate("notification.missionBody");
    const notification = new Notification({
      title,
      body:
        shownBody.length > WORKFLOW_NOTICE_LENGTH ? `${shownBody.slice(0, WORKFLOW_NOTICE_LENGTH - 1)}…` : shownBody,
    });
    notification.on("click", () =>
      openApp((current) =>
        sendToRenderer(current, IPC_ENDPOINTS.notifications.opened, {
          serverId,
          agentId: alert.agentId,
          threadId: alert.threadId,
        }),
      ),
    );
    showRetainedNotification(notification);
  }

  const alertedRequests = new Set<string>();

  function sendUrgentAlert(serverId: string, event: AgentEvent): void {
    const server = localServer(serverId);
    if (ownerWatching() || !server) return;
    const requestKey = notificationRequestKey(serverId, event);
    if (requestKey !== null) {
      if (alertedRequests.has(requestKey)) return;
      alertedRequests.add(requestKey);
      for (const oldest of alertedRequests) {
        if (alertedRequests.size <= RETAINED_NOTIFICATION_LIMIT * 4) break;
        alertedRequests.delete(oldest);
      }
    }
    const agentId = agentEventAgentId(event);
    const levels = ownAgentNotificationLevels();
    if (!desktopAgentEventLevel(event, server, true, levels)) return;
    const content = notificationForAgentEvent(
      event,
      notificationAgents(serverId),
      getTranslate(),
      "needs-me",
      null,
      null,
    );
    if (!content || agentId === null) return;
    urgentAlert({
      kind: event.type === "prompt" ? "action-card" : "approval",
      title: content.title,
      body: content.body,
      deepLink: { agentId: content.agentId, threadId: content.threadId },
    });
  }

  function forwardWorkflowNotice(notice: WorkflowNotice): void {
    if (!desktopNotificationsEnabled()) return;
    const translate = getTranslate();
    const preview = notificationPreviewEnabled() ? redactText(notice.text).trim() : "";
    const fallback =
      notice.kind === "approval"
        ? translate("notification.workflowApproval")
        : translate("notification.workflowOutput");
    const body =
      preview.length > WORKFLOW_NOTICE_LENGTH
        ? `${preview.slice(0, WORKFLOW_NOTICE_LENGTH - 1)}…`
        : preview || fallback;
    const notification = new Notification({ title: notice.workflowTitle, body });
    notification.on("click", () =>
      openApp((current) =>
        sendToRenderer(current, IPC_ENDPOINTS.notifications.workflowOpened, {
          serverId: LOCAL_SERVER_ID,
          workflowId: notice.workflowId,
        }),
      ),
    );
    showRetainedNotification(notification);
  }

  const shownMachineAlerts = new Set<string>();

  function forwardMachineAlert(serverId: string, event: MachineAlertEvent): void {
    const key = `${serverId}\n${event.alertId}`;
    if (shownMachineAlerts.has(key)) return;
    shownMachineAlerts.add(key);
    for (const oldest of shownMachineAlerts) {
      if (shownMachineAlerts.size <= RETAINED_NOTIFICATION_LIMIT) break;
      shownMachineAlerts.delete(oldest);
    }
    if (!desktopNotificationsEnabled() || !Notification.isSupported()) return;
    const server = localServer(serverId);
    if (!server || server.notificationsMuted || server.notificationLevel === "nothing") return;
    const name = localServerName() ?? hostname();
    const translate = getTranslate();
    const { percent } = getFormat();
    const params = { server: name, percent: percent(event.percent / 100), level: percent(event.level / 100) };
    const title =
      event.metric === "disk"
        ? translate("notification.machineAlert.disk", params)
        : event.metric === "memory"
          ? translate("notification.machineAlert.memory", params)
          : translate("notification.machineAlert.cpu", params);
    const notification = new Notification({ title, body: translate("notification.machineAlert.body", params) });
    notification.on("click", () => openApp(() => undefined));
    showRetainedNotification(notification);
  }

  function forwardBrowserDisplayState(serverId: string, state: BrowserDisplayState): void {
    if (serverId !== LOCAL_SERVER_ID) return;
    broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.browser.displayState, state);
  }

  function forwardUpdateStatus(status: import("@marion/contracts/ipc").UpdateStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.update.event, status);
  }

  function forwardUpdatePreference(preference: import("@marion/contracts/ipc").UpdatePreference): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.update.preference, preference);
  }

  function forwardVoiceModelStatus(status: VoiceModelStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.modelStatus, status);
  }

  function forwardSpeechModelStatus(status: SpeechModelStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.speechModelStatus, status);
  }

  function forwardVoiceServerSettings(settings: VoiceServerSettings | null): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.serverSettings, settings);
  }

  function forwardVoiceStreamTranscript(transcript: VoiceStreamTranscript): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.streamTranscript, transcript);
  }

  function forwardVoiceLiveEvent(event: VoiceLiveEvent, memberId: string | null = null): void {
    if (memberId !== null) return;
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.voice.liveEvent, event);
  }

  function forwardProviderRuntimeStatus(snapshot: import("@marion/contracts/ipc").ProviderRuntimeSnapshot): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.providerRuntimes.event, snapshot);
  }

  function forwardGitHubConnectorStatus(status: import("@marion/contracts/ipc").GitHubConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.githubConnector.changed, status);
  }

  function forwardLinkAccountStatus(status: import("@marion/contracts/ipc").LinkAccountStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.linkAccount.changed, status);
  }

  function forwardOnePasswordConnectorStatus(status: import("@marion/contracts/ipc").OnePasswordConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.onePasswordConnector.changed, status);
  }

  function forwardBitwardenConnectorStatus(status: import("@marion/contracts/ipc").BitwardenConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.bitwardenConnector.changed, status);
  }

  function forwardGmailConnectorStatus(status: import("@marion/contracts/ipc").GmailConnectorStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.gmailConnector.changed, status);
  }

  function forwardPasswordManagerStatus(status: import("@marion/contracts/ipc").PasswordManagerStatus): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.passwordManagers.changed, status);
  }

  function forwardVaultState(state: import("@marion/contracts/ipc").VaultState): void {
    for (const window of appWindows()) sendToRenderer(window, IPC_ENDPOINTS.vault.changed, state);
  }

  function forwardAttachmentImportProgress(progress: import("@marion/contracts/ipc").AttachmentImportProgress): void {
    for (const target of appWindows()) sendToRenderer(target, IPC_ENDPOINTS.attachmentImports.importProgress, progress);
  }

  return {
    closeChatNotifications,
    forwardAgentEvent,
    withdrawSettledNotifications,
    forwardWorkflowNotice,
    forwardMachineAlert,
    forwardBrowserDisplayState,
    forwardUpdateStatus,
    forwardUpdatePreference,
    forwardVoiceModelStatus,
    forwardVoiceStreamTranscript,
    forwardVoiceLiveEvent,
    forwardSpeechModelStatus,
    forwardVoiceServerSettings,
    forwardProviderRuntimeStatus,
    forwardGitHubConnectorStatus,
    forwardLinkAccountStatus,
    forwardOnePasswordConnectorStatus,
    forwardBitwardenConnectorStatus,
    forwardGmailConnectorStatus,
    forwardPasswordManagerStatus,
    forwardVaultState,
    forwardAttachmentImportProgress,
  };
}

function conversationAgentId(event: AgentEvent): string | null {
  switch (event.type) {
    case "conversation-delta":
    case "turn-progress":
    case "turn-model-loading":
      return event.agentId;
    case "conversation":
      return event.snapshot.agentId;
    case "conversation-page":
      return event.page.agentId;
    default:
      return null;
  }
}
