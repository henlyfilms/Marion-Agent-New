import type { ConnectorMessagingPlatform } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MessagingService } from "../../backend/messaging/messaging-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseAddMessagingOrchestratorInput,
  parseAddTelegramOrchestratorInput,
  parseAnswerWhatsAppRequestInput,
  parseConnectTelegramChatInput,
  parseHostAddMessagingOrchestratorInput,
  parseHostMessagingConnectInput,
  parseHostMessagingPlatformInput,
  parseHostMessagingWorkspaceInput,
  parseHostSetMessagingEnabledInput,
  parseMessagingWorkspaceInput,
  parseRemoveWhatsAppSenderInput,
  parseSetDiscordAccessInput,
  parseSetMessagingEnabledInput,
  parseSetWhatsAppOwnNumberInput,
  parseSetWhatsAppSenderReadOnlyInput,
  parseSetWhatsAppStatusReactionsInput,
  parseSetWhatsAppWorkingMessageInput,
  parseStartWhatsAppLinkInput,
  parseWhatsAppSenderInput,
} from "./messaging-inputs";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

interface MessagingIpcDependencies {
  messaging: Pick<
    MessagingService,
    | "slackOverview"
    | "connectSlackWorkspace"
    | "disconnectSlackWorkspace"
    | "discordOverview"
    | "connectDiscordGuild"
    | "disconnectDiscordGuild"
    | "reconnect"
    | "setEnabled"
    | "addOrchestrator"
    | "telegramOverview"
    | "connectTelegramChat"
    | "disconnectTelegramChat"
    | "addTelegramOrchestrator"
    | "discordAccess"
    | "listDiscordRoles"
    | "setDiscordAccess"
    | "whatsappOverview"
    | "whatsappLinkState"
    | "startWhatsAppLink"
    | "cancelWhatsAppLink"
    | "disconnectWhatsAppNumber"
    | "addWhatsAppOrchestrator"
    | "listWhatsAppGroups"
    | "addWhatsAppSender"
    | "removeWhatsAppSender"
    | "answerWhatsAppRequest"
    | "setWhatsAppOwnNumber"
    | "setWhatsAppWorkingMessage"
    | "setWhatsAppStatusReactions"
    | "setWhatsAppSenderReadOnly"
  >;
}

export function messagingIpcHandlers({ messaging }: MessagingIpcDependencies): Pick<IpcGroupHandlers, "messaging"> {
  const overview = (platform: ConnectorMessagingPlatform) =>
    platform === "slack"
      ? messaging.slackOverview()
      : platform === "discord"
        ? messaging.discordOverview()
        : messaging.telegramOverview();

  return {
    messaging: {
      getSlackOverview: handler(() => messaging.slackOverview()),
      connectSlackWorkspace: handler(() => runCauseEffect(Effect.asVoid(messaging.connectSlackWorkspace(true)))),
      disconnectSlackWorkspace: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.disconnectSlackWorkspace(workspaceId)),
      ),
      reconnectSlackWorkspace: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect("slack", workspaceId, true))),
      ),
      setSlackEnabled: payloadHandler(parseSetMessagingEnabledInput, ({ workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled("slack", workspaceId, enabled)),
      ),
      addSlackOrchestrator: payloadHandler(parseAddMessagingOrchestratorInput, (input) =>
        runCauseEffect(messaging.addOrchestrator("slack", input)),
      ),
      getDiscordOverview: handler(() => messaging.discordOverview()),
      connectDiscordGuild: handler(() => runCauseEffect(Effect.asVoid(messaging.connectDiscordGuild(true)))),
      disconnectDiscordGuild: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.disconnectDiscordGuild(workspaceId)),
      ),
      reconnectDiscordGuild: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect("discord", workspaceId, true))),
      ),
      setDiscordEnabled: payloadHandler(parseSetMessagingEnabledInput, ({ workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled("discord", workspaceId, enabled)),
      ),
      addDiscordOrchestrator: payloadHandler(parseAddMessagingOrchestratorInput, (input) =>
        runCauseEffect(messaging.addOrchestrator("discord", input)),
      ),
      getDiscordAccess: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.discordAccess(workspaceId)),
      ),
      listDiscordRoles: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.listDiscordRoles(workspaceId)),
      ),
      setDiscordAccess: payloadHandler(parseSetDiscordAccessInput, (input) =>
        runCauseEffect(messaging.setDiscordAccess(input)),
      ),
      getTelegramOverview: handler(() => messaging.telegramOverview()),
      connectTelegramChat: payloadHandler(parseConnectTelegramChatInput, ({ place }) =>
        runCauseEffect(Effect.asVoid(messaging.connectTelegramChat(place, true))),
      ),
      disconnectTelegramChat: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.disconnectTelegramChat(workspaceId)),
      ),
      reconnectTelegramChat: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect("telegram", workspaceId, true))),
      ),
      setTelegramEnabled: payloadHandler(parseSetMessagingEnabledInput, ({ workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled("telegram", workspaceId, enabled)),
      ),
      addTelegramOrchestrator: payloadHandler(parseAddTelegramOrchestratorInput, (input) =>
        runCauseEffect(messaging.addTelegramOrchestrator(input)),
      ),
      getWhatsAppOverview: handler(() => messaging.whatsappOverview()),
      startWhatsAppLink: payloadHandler(parseStartWhatsAppLinkInput, (input) =>
        runCauseEffect(messaging.startWhatsAppLink(input)),
      ),
      getWhatsAppLinkState: handler(() => messaging.whatsappLinkState()),
      cancelWhatsAppLink: handler(() => runCauseEffect(messaging.cancelWhatsAppLink())),
      disconnectWhatsAppNumber: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.disconnectWhatsAppNumber(workspaceId)),
      ),
      reconnectWhatsAppNumber: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect("whatsapp", workspaceId, true))),
      ),
      setWhatsAppEnabled: payloadHandler(parseSetMessagingEnabledInput, ({ workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled("whatsapp", workspaceId, enabled)),
      ),
      addWhatsAppOrchestrator: payloadHandler(parseAddTelegramOrchestratorInput, (input) =>
        runCauseEffect(messaging.addWhatsAppOrchestrator(input)),
      ),
      listWhatsAppGroups: payloadHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.listWhatsAppGroups(workspaceId)),
      ),
      addWhatsAppSender: payloadHandler(parseWhatsAppSenderInput, ({ workspaceId, sender }) =>
        runCauseEffect(messaging.addWhatsAppSender(workspaceId, sender)),
      ),
      removeWhatsAppSender: payloadHandler(parseRemoveWhatsAppSenderInput, ({ workspaceId, senderId }) =>
        runCauseEffect(messaging.removeWhatsAppSender(workspaceId, senderId)),
      ),
      answerWhatsAppRequest: payloadHandler(parseAnswerWhatsAppRequestInput, ({ workspaceId, code, approve }) =>
        runCauseEffect(messaging.answerWhatsAppRequest(workspaceId, code, approve)),
      ),
      setWhatsAppOwnNumber: payloadHandler(parseSetWhatsAppOwnNumberInput, ({ workspaceId, ownNumber }) =>
        runCauseEffect(messaging.setWhatsAppOwnNumber(workspaceId, ownNumber)),
      ),
      setWhatsAppWorkingMessage: payloadHandler(
        parseSetWhatsAppWorkingMessageInput,
        ({ workspaceId, workingMessage }) =>
          runCauseEffect(messaging.setWhatsAppWorkingMessage(workspaceId, workingMessage)),
      ),
      setWhatsAppSenderReadOnly: payloadHandler(
        parseSetWhatsAppSenderReadOnlyInput,
        ({ workspaceId, senderId, readOnly }) =>
          runCauseEffect(messaging.setWhatsAppSenderReadOnly(workspaceId, senderId, readOnly)),
      ),
      setWhatsAppStatusReactions: payloadHandler(
        parseSetWhatsAppStatusReactionsInput,
        ({ workspaceId, statusReactions }) =>
          runCauseEffect(messaging.setWhatsAppStatusReactions(workspaceId, statusReactions)),
      ),
      hostOverview: scopedHandler(parseHostMessagingPlatformInput, ({ platform }) => overview(platform)),
      hostConnect: scopedHandler(parseHostMessagingConnectInput, ({ platform, place }) =>
        runCauseEffect(
          Effect.asVoid(
            platform === "slack"
              ? messaging.connectSlackWorkspace(true)
              : platform === "discord"
                ? messaging.connectDiscordGuild(true)
                : messaging.connectTelegramChat(place ?? "group", true),
          ),
        ),
      ),
      hostDisconnect: scopedHandler(parseHostMessagingWorkspaceInput, ({ platform, workspaceId }) =>
        runCauseEffect(
          platform === "slack"
            ? messaging.disconnectSlackWorkspace(workspaceId)
            : platform === "discord"
              ? messaging.disconnectDiscordGuild(workspaceId)
              : messaging.disconnectTelegramChat(workspaceId),
        ),
      ),
      hostReconnect: scopedHandler(parseHostMessagingWorkspaceInput, ({ platform, workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect(platform, workspaceId, true))),
      ),
      hostSetEnabled: scopedHandler(parseHostSetMessagingEnabledInput, ({ platform, workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled(platform, workspaceId, enabled)),
      ),
      hostAddOrchestrator: scopedHandler(parseHostAddMessagingOrchestratorInput, ({ platform, workspaceId }) =>
        runCauseEffect(
          platform === "telegram" || workspaceId === null
            ? messaging.addTelegramOrchestrator({})
            : messaging.addOrchestrator(platform, { workspaceId }),
        ),
      ),
      hostGetDiscordAccess: scopedHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.discordAccess(workspaceId)),
      ),
      hostListDiscordRoles: scopedHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.listDiscordRoles(workspaceId)),
      ),
      hostSetDiscordAccess: scopedHandler(parseSetDiscordAccessInput, (input) =>
        runCauseEffect(messaging.setDiscordAccess(input)),
      ),
      hostGetWhatsAppOverview: scopedQueryHandler(() => messaging.whatsappOverview()),
      hostStartWhatsAppLink: scopedHandler(parseStartWhatsAppLinkInput, (input) =>
        runCauseEffect(messaging.startWhatsAppLink(input)),
      ),
      hostGetWhatsAppLinkState: scopedQueryHandler(() => messaging.whatsappLinkState()),
      hostCancelWhatsAppLink: scopedQueryHandler(() => runCauseEffect(messaging.cancelWhatsAppLink())),
      hostDisconnectWhatsAppNumber: scopedHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.disconnectWhatsAppNumber(workspaceId)),
      ),
      hostReconnectWhatsAppNumber: scopedHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(Effect.asVoid(messaging.reconnect("whatsapp", workspaceId, true))),
      ),
      hostSetWhatsAppEnabled: scopedHandler(parseSetMessagingEnabledInput, ({ workspaceId, enabled }) =>
        runCauseEffect(messaging.setEnabled("whatsapp", workspaceId, enabled)),
      ),
      hostAddWhatsAppOrchestrator: scopedQueryHandler(() => runCauseEffect(messaging.addWhatsAppOrchestrator({}))),
      hostListWhatsAppGroups: scopedHandler(parseMessagingWorkspaceInput, ({ workspaceId }) =>
        runCauseEffect(messaging.listWhatsAppGroups(workspaceId)),
      ),
      hostAddWhatsAppSender: scopedHandler(parseWhatsAppSenderInput, ({ workspaceId, sender }) =>
        runCauseEffect(messaging.addWhatsAppSender(workspaceId, sender)),
      ),
      hostRemoveWhatsAppSender: scopedHandler(parseRemoveWhatsAppSenderInput, ({ workspaceId, senderId }) =>
        runCauseEffect(messaging.removeWhatsAppSender(workspaceId, senderId)),
      ),
      hostAnswerWhatsAppRequest: scopedHandler(parseAnswerWhatsAppRequestInput, ({ workspaceId, code, approve }) =>
        runCauseEffect(messaging.answerWhatsAppRequest(workspaceId, code, approve)),
      ),
      hostSetWhatsAppOwnNumber: scopedHandler(parseSetWhatsAppOwnNumberInput, ({ workspaceId, ownNumber }) =>
        runCauseEffect(messaging.setWhatsAppOwnNumber(workspaceId, ownNumber)),
      ),
      hostSetWhatsAppWorkingMessage: scopedHandler(
        parseSetWhatsAppWorkingMessageInput,
        ({ workspaceId, workingMessage }) =>
          runCauseEffect(messaging.setWhatsAppWorkingMessage(workspaceId, workingMessage)),
      ),
      hostSetWhatsAppStatusReactions: scopedHandler(
        parseSetWhatsAppStatusReactionsInput,
        ({ workspaceId, statusReactions }) =>
          runCauseEffect(messaging.setWhatsAppStatusReactions(workspaceId, statusReactions)),
      ),
      hostSetWhatsAppSenderReadOnly: scopedHandler(
        parseSetWhatsAppSenderReadOnlyInput,
        ({ workspaceId, senderId, readOnly }) =>
          runCauseEffect(messaging.setWhatsAppSenderReadOnly(workspaceId, senderId, readOnly)),
      ),
    },
  };
}
