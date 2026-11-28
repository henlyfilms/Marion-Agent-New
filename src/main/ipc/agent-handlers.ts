import {
  isAgentModelOption,
  LOCAL_SERVER_ID,
  parseAgentAnalyticsInput,
  parseAskSideQuestion,
  parseChannelCommand,
  parseChannelRead,
  parseCreditsAskMutedInput,
  parseGenerateAgentProfile,
  parseHostAnalyticsInput,
  parseLocalBrowserSecretResponse,
  parseReadMediaApprovalInput,
  parseResetAgentSessionSetting,
  parseRespondToCreditsHoldInput,
  parseRespondToMediaApprovalInput,
  parseSaveAgentProfile,
  parseSaveSkillSuggestion,
  parseSetAgentHiddenInput,
  parseSetAgentNotificationLevelInput,
  parseSetAgentSessionSetting,
  parseSetOwnServerNotificationLevelInput,
  parseSetSidebarPinsInput,
  withWorkspaceOnlyLimit,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { pendingPromptsWithinLimits } from "@openbot/contracts/team-protocol/pending-prompts-v1";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { duplicateAgentIntoLayout } from "../../backend/agent/duplication-gate";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { canConfineProcesses } from "../../backend/process-confinement";
import type { SidebarLayoutStore } from "../../backend/sidebar-layout-store";
import { type AgentNotificationLevelStore, OWNER_NOTIFICATION_KEY } from "../agent-notification-level-store";
import type { NotificationChat } from "../desktop-notifications";
import type { LibraryFoldersService } from "../library-folders-service";
import type { LocalPerson } from "../local-person";
import type { CreditAsksControl } from "../media-approval-credits-preference-store";
import { runMessageDelete } from "../message-delete-refusal";
import { openMessageLink } from "../message-link-relay";
import { runMessagePin } from "../message-pin-refusal";
import type { ModelVisibility } from "../model-visibility";
import { OWNER_PIN_KEY, type SidebarPinStore } from "../sidebar-pin-store";
import type { SkillMarketplaceService } from "../skill-marketplace-service";
import {
  parseAcknowledgeFailedTurn,
  parseAgentId,
  parseAgentIdList,
  parseAgentTask,
  parseApprovalResponse,
  parseBranchAgentTask,
  parseBrowserTakeoverResponse,
  parseCancelAgentWait,
  parseCancelMessageLink,
  parseCancelQueuedMessage,
  parseChannelId,
  parseCreateAgent,
  parseDeleteChannelMessage,
  parseDeleteConversationMessage,
  parseInterrupt,
  parseListArchivedAgentTasks,
  parseMarkAgentTaskRead,
  parseMarkConversationRead,
  parseMarkConversationUnread,
  parseMessageReaction,
  parseOpenMessageLink,
  parseOptionalAgentId,
  parsePasteMessageLink,
  parsePromptResponse,
  parseQueueEdit,
  parseReadAgentTaskAround,
  parseReadAgentTaskPage,
  parseReadConversationPage,
  parseReadPendingApprovalInput,
  parseRenameAgentTask,
  parseReorderQueue,
  parseRunQueuedMessageAsTask,
  parseSearchConversationFiles,
  parseSearchConversationMessages,
  parseSendMessage,
  parseSetAgentAvatar,
  parseSetChannelImage,
  parseSetMessagePinned,
  parseSidebarFolderAction,
  parseStartAgentTask,
  parseSteerQueuedMessage,
  parseUpdateAgent,
  parseUpdateQueuedMessage,
  parseWithdrawFeedback,
} from "./agent-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

const modelLogger = createOpenBotLogger("provider-models");

function logRejectedModels<T>(models: T, source: "local" | "remote"): T {
  if (!Array.isArray(models)) return models;
  for (const model of models) {
    if (isAgentModelOption(model)) continue;
    modelLogger.warn("A model list member fails the contract, so the window refuses the list.", {
      source,
      provider: isDynamicRecord(model) && typeof model.provider === "string" ? model.provider : null,
      id: isDynamicRecord(model) && typeof model.id === "string" ? model.id : null,
    });
  }
  return models;
}

export interface AgentIpcDependencies {
  service: AgentService;
  sidebarLayout: SidebarLayoutStore;
  libraryFolders: Pick<LibraryFoldersService, "removeAgent">;
  sidebarPins: SidebarPinStore;
  person: LocalPerson;
  agentNotificationLevels: AgentNotificationLevelStore;
  skills: SkillMarketplaceService;
  openExternal: (url: string) => Promise<void>;
  modelVisibility: Pick<ModelVisibility, "picker">;
  closeChatNotifications: (serverId: string, chat: NotificationChat) => void;
  creditAsks: Pick<CreditAsksControl, "setMuted" | "mutedFor">;
}

export function agentIpcHandlers({
  service,
  sidebarLayout,
  libraryFolders,
  sidebarPins,
  person,
  agentNotificationLevels,
  skills,
  openExternal,
  modelVisibility,
  closeChatNotifications,
  creditAsks,
}: AgentIpcDependencies): Pick<IpcGroupHandlers, "agent"> {
  return {
    agent: {
      getStatus: scopedQueryHandler(() => service.getStatus()),
      getRuntimeSnapshot: scopedQueryHandler(() => service.getRuntimeSnapshot()),
      getHostAnalytics: scopedHandler(parseHostAnalyticsInput, (input) =>
        runCauseEffect(service.getHostAnalytics(input)),
      ),
      getAnalytics: scopedHandler(parseAgentAnalyticsInput, (input) => service.getAnalytics(input)),
      getUsage: scopedHandler(parseOptionalAgentId, (agentId) => runCauseEffect(service.getUsage(agentId))),
      listModels: scopedQueryHandler(async () =>
        withWorkspaceOnlyLimit(
          await runCauseEffect(modelVisibility.picker(logRejectedModels(service.listModels(), "local"))),
          !canConfineProcesses(),
        ),
      ),
      readAgentSessionSettings: scopedHandler(parseAgentId, (agentId) =>
        runCauseEffect(service.readAgentSessionSettings(agentId)),
      ),
      setAgentSessionSetting: scopedHandler(parseSetAgentSessionSetting, (input) =>
        runCauseEffect(service.setAgentSessionSetting(input)),
      ),
      resetAgentSessionSetting: scopedHandler(parseResetAgentSessionSetting, (input) =>
        runCauseEffect(service.resetAgentSessionSetting(input)),
      ),
      listHiddenAgents: scopedQueryHandler(() => service.listHiddenAgents()),
      setAgentHidden: scopedHandler(parseSetAgentHiddenInput, (input) => runCauseEffect(service.setAgentHidden(input))),
      listAgentNotificationLevels: scopedQueryHandler(() => agentNotificationLevels.snapshot(OWNER_NOTIFICATION_KEY)),
      setAgentNotificationLevel: scopedHandler(parseSetAgentNotificationLevelInput, (input) =>
        runCauseEffect(agentNotificationLevels.set(OWNER_NOTIFICATION_KEY, input)),
      ),
      setServerNotificationLevel: scopedHandler(parseSetOwnServerNotificationLevelInput, (input) =>
        runCauseEffect(agentNotificationLevels.setServer(OWNER_NOTIFICATION_KEY, input.level)),
      ),
      listAgents: scopedQueryHandler(() => service.listAgents()),
      listInstalledSkills: scopedHandler(parseAgentId, (agentId) =>
        runCauseEffect(skills.listInstalledForChatTags(agentId, { problems: true })),
      ),
      listChannels: scopedQueryHandler(() => service.channels.store.list(person.channelActor().id, true)),
      readChannel: scopedHandler(parseChannelRead, (input) =>
        service.channels.page(input.channelId, input.beforeSequence),
      ),
      channelCommand: scopedHandler(parseChannelCommand, (input) => {
        if (input.type === "read") closeChatNotifications(LOCAL_SERVER_ID, { channelId: input.channelId });
        return runCauseEffect(service.channels.command(input, person.channelActor()));
      }),
      deleteChannel: scopedHandler(parseChannelId, (channelId) => runCauseEffect(service.deleteChannel(channelId))),
      deleteChannelMessage: scopedHandler(parseDeleteChannelMessage, (input) =>
        runMessageDelete(service.channels.deleteMessage(input, { memberId: null, deleteAny: true })),
      ),
      setChannelImage: scopedHandler(parseSetChannelImage, (input) =>
        runCauseEffect(service.channels.setImage(input.channelId, input.image)),
      ),
      clearChannelContext: scopedHandler(parseChannelId, (channelId) =>
        runCauseEffect(service.clearChannelContext(channelId, person.channelActor())),
      ),
      deleteChannelHistory: scopedHandler(parseChannelId, (channelId) =>
        runCauseEffect(service.deleteChannelHistory(channelId)),
      ),
      compactChannelContext: scopedHandler(parseChannelId, (channelId) =>
        runCauseEffect(service.compactChannelContext(channelId)),
      ),
      channelCompactAvailability: scopedHandler(parseChannelId, (channelId) => ({
        available: service.channelCompactAvailable(channelId),
      })),
      getSidebarLayout: scopedQueryHandler(() => sidebarLayout.getSnapshot()),
      mutateSidebarLayout: scopedHandler(parseSidebarFolderAction, (action) =>
        runCauseEffect(sidebarLayout.mutate(action, service.sidebarChatIds())),
      ),
      getSidebarPins: scopedQueryHandler(() => sidebarPins.snapshot(OWNER_PIN_KEY)),
      setSidebarPins: scopedHandler(parseSetSidebarPinsInput, ({ items }) =>
        runCauseEffect(sidebarPins.set(OWNER_PIN_KEY, items)),
      ),
      seedSidebarPins: scopedHandler(parseSetSidebarPinsInput, ({ items }) =>
        runCauseEffect(sidebarPins.seed(OWNER_PIN_KEY, items)),
      ),
      generateProfile: scopedHandler(parseGenerateAgentProfile, (input) =>
        runCauseEffect(service.generateProfile(input, sidebarLayout.getSnapshot().sections)),
      ),
      askSideQuestion: scopedHandler(parseAskSideQuestion, (input) => runCauseEffect(service.askSideQuestion(input))),
      saveSkillSuggestion: scopedHandler(parseSaveSkillSuggestion, (input) =>
        runCauseEffect(service.saveSkillSuggestion(input)),
      ),
      saveProfile: scopedHandler(parseSaveAgentProfile, (input) =>
        runCauseEffect(service.saveProfile(input, sidebarLayout, person.conversationSender())),
      ),
      createAgent: scopedHandler(parseCreateAgent, (parsed) =>
        runCauseEffect(service.createAgent(parsed, undefined, undefined, person.conversationSender(), true)),
      ),
      duplicateAgent: scopedHandler(parseAgentId, (agentId) =>
        runCauseEffect(duplicateAgentIntoLayout(service, sidebarLayout, agentId)),
      ),
      updateAgent: scopedHandler(parseUpdateAgent, (input) => runCauseEffect(service.updateAgent(input))),
      setAvatar: scopedHandler(parseSetAgentAvatar, (parsed) =>
        runCauseEffect(service.setAvatar(parsed.agentId, parsed.image)),
      ),
      deleteAgent: scopedHandler(parseAgentId, async (agentId) => {
        await runCauseEffect(service.deleteAgent(agentId));
        await runCauseEffect(sidebarLayout.removeAgent(agentId));
        await runCauseEffect(libraryFolders.removeAgent(agentId));
      }),
      readConversation: scopedHandler(parseAgentId, (agentId) => runCauseEffect(person.readAgentConversation(agentId))),
      readConversationPage: scopedHandler(parseReadConversationPage, (parsed) =>
        runCauseEffect(person.readAgentConversationPage(parsed.agentId, parsed.anchor, parsed.limit)),
      ),
      openMessageLink: scopedHandler(parseOpenMessageLink, async ({ url }) => {
        await openMessageLink(url, openExternal);
        return null;
      }),
      pasteMessageLink: scopedHandler(parsePasteMessageLink, () =>
        Promise.reject(new Error(sourceText("error.mcp.relayEnded"))),
      ),
      cancelMessageLink: scopedHandler(parseCancelMessageLink, async () => undefined),
      searchConversationMessages: scopedHandler(parseSearchConversationMessages, (parsed) =>
        person.searchAgentConversationMessages(
          parsed.query,
          parsed.agentId,
          parsed.cursor,
          parsed.limit,
          parsed.includeSideThreads,
        ),
      ),
      searchConversationFiles: scopedHandler(parseSearchConversationFiles, (parsed) =>
        person.searchAgentConversationFiles(parsed.query, parsed.cursor, parsed.limit),
      ),
      listConversationReads: scopedQueryHandler(() => person.listAgentConversationReads()),
      markConversationRead: scopedHandler(parseMarkConversationRead, (parsed) => {
        closeChatNotifications(LOCAL_SERVER_ID, { agentId: parsed.agentId });
        return runCauseEffect(person.markAgentConversationRead(parsed));
      }),
      markConversationUnread: scopedHandler(parseMarkConversationUnread, (parsed) =>
        runCauseEffect(person.markAgentConversationUnread(parsed)),
      ),
      deleteConversationMessage: scopedHandler(parseDeleteConversationMessage, (input) =>
        runMessageDelete(service.deleteConversationMessage(input, { memberId: null, deleteAny: true })),
      ),
      withdrawFeedback: scopedHandler(parseWithdrawFeedback, (input) =>
        runCauseEffect(service.withdrawFeedback(input)),
      ),
      sendMessage: scopedHandler(parseSendMessage, (input) =>
        runCauseEffect(service.sendMessage(input, person.conversationSender())),
      ),
      setMessageReaction: scopedHandler(parseMessageReaction, (parsed) =>
        runCauseEffect(service.setMessageReaction(parsed, person.conversationSender())),
      ),
      listQueue: scopedHandler(parseAgentId, (agentId) => service.listQueue(agentId)),
      listActiveQueues: scopedHandler(parseAgentIdList, (agentIds) => {
        const known = new Set(service.listAgents().map((agent) => agent.id));
        return { queues: service.listActiveQueues(agentIds.filter((id) => known.has(id))), omitted: [] };
      }),
      listWaits: scopedHandler(parseAgentId, (agentId) => service.listWaits(agentId)),
      listPinnedMessages: scopedHandler(parseAgentId, (agentId) => service.listPinnedMessages(agentId)),
      setMessagePinned: scopedHandler(parseSetMessagePinned, (input) =>
        runMessagePin(service.setMessagePinned(input, { kind: "person", sender: null })),
      ),
      cancelWait: scopedHandler(parseCancelAgentWait, (parsed) => service.cancelWait(parsed.agentId, parsed.waitId)),
      listTasks: scopedHandler(parseAgentId, (agentId) => service.listTasks(agentId)),
      readTask: scopedHandler(parseAgentTask, (parsed) => service.readTask(parsed.agentId, parsed.taskId)),
      listArchivedTasks: scopedHandler(parseListArchivedAgentTasks, (input) => service.listArchivedTasks(input)),
      readTaskPage: scopedHandler(parseReadAgentTaskPage, (parsed) => service.readTaskPage(parsed)),
      readTaskAround: scopedHandler(parseReadAgentTaskAround, (parsed) => service.readTaskAround(parsed)),
      startTask: scopedHandler(parseStartAgentTask, (input) =>
        runCauseEffect(service.startTask(input, person.conversationSender())),
      ),
      runQueuedMessageAsTask: scopedHandler(parseRunQueuedMessageAsTask, (parsed) =>
        runCauseEffect(service.runQueuedMessageAsTask(parsed)),
      ),
      branchTask: scopedHandler(parseBranchAgentTask, (parsed) => runCauseEffect(person.branchAgentTask(parsed))),
      stopTask: scopedHandler(parseAgentTask, (parsed) => runCauseEffect(service.stopTask(parsed))),
      closeTask: scopedHandler(parseAgentTask, (parsed) => runCauseEffect(service.closeTask(parsed))),
      reopenTask: scopedHandler(parseAgentTask, (parsed) => service.reopenTask(parsed)),
      renameTask: scopedHandler(parseRenameAgentTask, (parsed) => service.renameTask(parsed, parsed.title)),
      deleteTask: scopedHandler(parseAgentTask, (parsed) => runCauseEffect(service.deleteTask(parsed))),
      listTaskReads: scopedHandler(parseAgentId, (agentId) => person.listAgentTaskReads(agentId)),
      markTaskRead: scopedHandler(parseMarkAgentTaskRead, (parsed) => person.markAgentTaskRead(parsed)),
      acknowledgeFailedTurn: scopedHandler(parseAcknowledgeFailedTurn, (parsed) =>
        service.acknowledgeFailedTurn(parsed.agentId, parsed.turnId),
      ),
      cancelQueuedMessage: scopedHandler(parseCancelQueuedMessage, (parsed) =>
        runCauseEffect(service.cancelQueuedMessage(parsed.agentId, parsed.deliveryId)),
      ),
      steerQueuedMessage: scopedHandler(parseSteerQueuedMessage, (parsed) =>
        runCauseEffect(service.steerQueuedMessage(parsed)),
      ),
      editQueuedMessage: scopedHandler(parseQueueEdit, ({ agentId, ...input }) =>
        runCauseEffect(service.editQueuedMessage(agentId, input, person.conversationSender())),
      ),
      updateQueuedMessage: scopedHandler(parseUpdateQueuedMessage, (parsed) =>
        runCauseEffect(service.updateQueuedMessage(parsed, person.conversationSender())),
      ),
      reorderQueue: scopedHandler(parseReorderQueue, (parsed) => runCauseEffect(service.reorderQueue(parsed))),
      interrupt: scopedHandler(parseInterrupt, (parsed) =>
        runCauseEffect(service.interrupt(parsed.agentId, parsed.turnId)),
      ),
      clearContext: scopedHandler(parseAgentId, (agentId) => runCauseEffect(service.clearAgentContext(agentId))),
      deleteHistory: scopedHandler(parseAgentId, (agentId) => runCauseEffect(service.deleteAgentHistory(agentId))),
      compactContext: scopedHandler(parseAgentId, (agentId) => runCauseEffect(service.compactAgentContext(agentId))),
      compactTaskContext: scopedHandler(parseAgentTask, (parsed) => runCauseEffect(service.compactTaskContext(parsed))),
      respondToPrompt: scopedHandler(parsePromptResponse, (parsed) => {
        const sender = person.conversationSender();
        return runCauseEffect(service.respondToPrompt(parsed, { ...(sender ? { sender } : {}), privileged: true }));
      }),
      respondToApproval: scopedHandler(parseApprovalResponse, (parsed) =>
        runCauseEffect(service.respondToApproval(parsed)),
      ),
      readPendingApproval: scopedHandler(parseReadPendingApprovalInput, ({ agentId, requestId }) => {
        const approval = service.pendingApproval(requestId);
        return approval?.agentId === agentId ? approval : null;
      }),
      readMediaApproval: scopedHandler(parseReadMediaApprovalInput, ({ agentId, requestId }) => ({
        media: service.pendingMediaApproval(agentId, requestId) ?? null,
        hold: service.pendingCreditsHold(agentId, requestId, true) ?? null,
      })),
      respondToMediaApproval: scopedHandler(parseRespondToMediaApprovalInput, (parsed) =>
        runCauseEffect(service.respondToMediaApproval(parsed)),
      ),
      respondToCreditsHold: scopedHandler(parseRespondToCreditsHoldInput, (parsed) =>
        runCauseEffect(service.respondToCreditsHold(parsed)),
      ),
      setCreditsAskMuted: scopedHandler(parseCreditsAskMutedInput, ({ muted }) =>
        runCauseEffect(creditAsks.setMuted(null, muted)),
      ),
      readCreditsAskMuted: scopedQueryHandler(() => ({ muted: creditAsks.mutedFor(null) })),
      listPendingPrompts: scopedQueryHandler(() => pendingPromptsWithinLimits(service.pendingPrompts())),
      respondToBrowserSecret: scopedHandler(parseLocalBrowserSecretResponse, (parsed) =>
        runCauseEffect(service.respondToBrowserSecret(parsed)),
      ),
      respondToBrowserTakeover: scopedHandler(parseBrowserTakeoverResponse, (parsed) =>
        runCauseEffect(service.respondToBrowserTakeover(parsed)),
      ),
    },
  };
}
