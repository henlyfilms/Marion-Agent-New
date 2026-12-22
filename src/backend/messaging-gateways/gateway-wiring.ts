import { isOutsideChatProvider, latestTurnAnswer } from "@marion/contracts/ipc";
import type { AgentService } from "../agent-service";
import { runCauseEffect } from "../effect-boundary";
import type { MarionDatabase } from "../marion-database";
import { DiscordGateway } from "./discord-gateway";
import type { GatewayDriver, GatewayDriverContext } from "./gateway-driver";
import { type ImapConnect, ImapGateway } from "./imap-gateway";
import { IMessageGateway, type IMessageSendPort } from "./imessage-gateway";
import { mailAuthServer } from "./mail-auth";
import type { GatewayAgentPort, GatewayDriverFactory } from "./messaging-gateways";
import { SlackGateway } from "./slack-gateway";
import { TelegramGateway } from "./telegram-gateway";

export interface GatewayDriverOptions {
  imessageDatabasePath: string;
  imessageSender: IMessageSendPort;
  testBases?: {
    telegram?: string;
    slack?: string;
    discord?: string;
    imapConnect?: ImapConnect;
    imapCommandTimeoutMs?: number;
    slackPingMs?: number;
    imessagePollMs?: number;
    telegramPollSeconds?: number;
  };
}

function port(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65_536 ? parsed : 993;
}

export function gatewayDrivers(options: GatewayDriverOptions): GatewayDriverFactory {
  const bases = options.testBases ?? {};
  return (platform, context: GatewayDriverContext): GatewayDriver | null => {
    const { secrets, fields, clock } = context;
    switch (platform) {
      case "telegram":
        return new TelegramGateway({
          token: secrets.botToken ?? "",
          clock,
          ...(bases.telegram ? { apiBase: bases.telegram } : {}),
          ...(bases.telegramPollSeconds === undefined ? {} : { pollSeconds: bases.telegramPollSeconds }),
        });
      case "slack":
        return new SlackGateway({
          appToken: secrets.appToken ?? "",
          botToken: secrets.botToken ?? "",
          clock,
          ...(bases.slack ? { apiBase: bases.slack } : {}),
          ...(bases.slackPingMs === undefined ? {} : { pingMs: bases.slackPingMs }),
        });
      case "discord":
        return new DiscordGateway({
          token: secrets.botToken ?? "",
          clock,
          ...(bases.discord ? { apiBase: bases.discord } : {}),
        });
      case "imessage":
        return new IMessageGateway({
          databasePath: options.imessageDatabasePath,
          sender: options.imessageSender,
          clock,
          ...(bases.imessagePollMs === undefined ? {} : { pollMs: bases.imessagePollMs }),
        });
      case "email":
        return new ImapGateway({
          settings: {
            host: fields.host ?? "",
            port: port(fields.port ?? ""),
            user: fields.user ?? "",
            password: secrets.password ?? "",
            mailbox: fields.mailbox || "INBOX",
            authServer: mailAuthServer(fields.authServer ?? "", fields.host ?? ""),
          },
          clock,
          ...(bases.imapConnect ? { connect: bases.imapConnect } : {}),
          ...(bases.imapCommandTimeoutMs === undefined ? {} : { commandTimeoutMs: bases.imapCommandTimeoutMs }),
        });
    }
  };
}

export function gatewayAgentPort(service: AgentService, database: MarionDatabase): GatewayAgentPort {
  return {
    enqueue: (input) =>
      runCauseEffect(
        service.enqueueRoutineHandoff({
          run: {
            id: input.idempotencyKey,
            routineId: input.routineId,
            routineName: input.sourceName,
            scheduledFor: new Date().toISOString(),
          },
          agentId: input.agentId,
          text: input.text,
          idempotencyKey: input.idempotencyKey,
          threadTitle: input.chatTitle,
        }),
      ),
    delivery: (deliveryId) => service.outsideDelivery(deliveryId),
    answer: (agentId, turnId) =>
      latestTurnAnswer(database.readTurnAssistantMessages(agentId, turnId), turnId)?.text ?? null,
    agentExists: (agentId) => service.listAgents().some((agent) => agent.id === agentId),
    agentLimitable: (agentId) => {
      const agent = service.listAgents().find((candidate) => candidate.id === agentId);
      return agent !== undefined && isOutsideChatProvider(agent.provider);
    },
  };
}
