import type { ServerSummary } from "@openbot/contracts/ipc";
import type {
  AgentWebhookSecret,
  EventActivity,
  EventRoutine,
  EventRoutineRef,
  EventRoutineRun,
  EventStatus,
  ListEventActivityInput,
  ListEventRoutineRunsInput,
  ListEventRoutinesInput,
  SaveEventRoutineInput,
  SaveEventRoutineResult,
  SetWebhookSecretInput,
  WebhookSecret,
  WebhookTestResult,
} from "@openbot/contracts/ipc-events";
import {
  remoteRoutineRecovery,
  serverCanAdminister,
  serverGivesWebhookSecretToAgent,
  serverSendsWebhookTests,
  serverSetsWebhookSenderSecret,
} from "../servers/server-capabilities";
import type { ConversationRuntime } from "./conversation-runtime";

export interface RoutineWebhooksApi {
  getStatus: () => Promise<EventStatus>;
  rotateSecret: (input: EventRoutineRef) => Promise<WebhookSecret>;
  listActivity: (input: ListEventActivityInput) => Promise<EventActivity[]>;
  readonly sendTestEvent?: ((input: EventRoutineRef) => Promise<WebhookTestResult>) | undefined;
  readonly setSecret?: ((input: SetWebhookSecretInput) => Promise<void>) | undefined;
  readonly giveSecretToAgent?: ((input: EventRoutineRef) => Promise<AgentWebhookSecret>) | undefined;
}

export interface EventRoutinesApi extends RoutineWebhooksApi {
  listRoutines: (input: ListEventRoutinesInput) => Promise<EventRoutine[]>;
  saveRoutine: (input: SaveEventRoutineInput) => Promise<SaveEventRoutineResult>;
  deleteRoutine: (input: EventRoutineRef) => Promise<void>;
  testRoutine: (input: EventRoutineRef) => Promise<void>;
  readonly listRuns?: ((input: ListEventRoutineRunsInput) => Promise<EventRoutineRun[]>) | undefined;
}

export function desktopChatEventRoutinesApi(
  server: ServerSummary | undefined,
  runtime: ConversationRuntime | undefined,
): EventRoutinesApi | undefined {
  return !runtime && serverCanAdminister(server, "events-v1")
    ? desktopEventRoutinesApi(
        server.id,
        remoteRoutineRecovery(server),
        serverSendsWebhookTests(server),
        serverSetsWebhookSenderSecret(server),
        serverGivesWebhookSecretToAgent(server),
      )
    : undefined;
}

export function desktopEventRoutinesApi(
  serverId: string,
  recovery = false,
  tests = false,
  senderSecret = false,
  agentSecret = false,
): EventRoutinesApi {
  const events = window.openbot.events;
  return {
    ...(recovery ? { listRuns: (input: ListEventRoutineRunsInput) => events.listRoutineRuns(input, serverId) } : {}),
    ...(tests ? { sendTestEvent: (input: EventRoutineRef) => events.sendTestEvent(input, serverId) } : {}),
    ...(senderSecret ? { setSecret: (input: SetWebhookSecretInput) => events.setSecret(input, serverId) } : {}),
    ...(agentSecret
      ? { giveSecretToAgent: (input: EventRoutineRef) => events.giveSecretToAgent(input, serverId) }
      : {}),
    getStatus: () => events.getStatus(serverId),
    listRoutines: (input) => events.listRoutines(input, serverId),
    saveRoutine: (input) => events.saveRoutine(input, serverId),
    deleteRoutine: (input) => events.deleteRoutine(input, serverId),
    testRoutine: (input) => events.testRoutine(input, serverId),
    rotateSecret: (input) => events.rotateSecret(input, serverId),
    listActivity: (input) => events.listActivity(input, serverId),
  };
}
