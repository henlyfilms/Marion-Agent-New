import type { ServerSummary } from "@marion/contracts/ipc";
import type {
  AgentWebhookSecret,
  EventActivity,
  EventRoutine,
  EventRoutineRef,
  EventStatus,
  ListEventActivityInput,
  ListEventRoutinesInput,
  SaveEventRoutineInput,
  SaveEventRoutineResult,
  SetWebhookSecretInput,
  WebhookSecret,
  WebhookTestResult,
} from "@marion/contracts/ipc-events";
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
}

export function desktopChatEventRoutinesApi(
  server: ServerSummary | undefined,
  runtime: ConversationRuntime | undefined,
): EventRoutinesApi | undefined {
  return !runtime && server !== undefined ? desktopEventRoutinesApi(server.id, true, true, true) : undefined;
}

export function desktopEventRoutinesApi(
  serverId: string,
  tests = false,
  senderSecret = false,
  agentSecret = false,
): EventRoutinesApi {
  const events = window.marion.events;
  return {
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
