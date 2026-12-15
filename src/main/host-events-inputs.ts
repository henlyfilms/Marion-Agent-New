import {
  type EventRoutineOwner,
  type EventRoutineRef,
  isEventRoutineOwner,
  isEventRoutineTriggerInput,
  type ListEventActivityInput,
  type ListEventRoutinesInput,
  type SaveEventRoutineInput,
  type SetWebhookSecretInput,
} from "@marion/contracts/ipc-events";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";

const invalidEventInput = () => new Error(sourceText("error.backend.webhookSettingsInvalid"));

function requiredString(value: unknown, maximum: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) throw invalidEventInput();
  return value;
}

function record(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) throw invalidEventInput();
  return value;
}

function owner(value: unknown): EventRoutineOwner {
  if (!isEventRoutineOwner(value)) throw invalidEventInput();
  return { kind: value.kind, id: requiredString(value.id, 128) };
}

export function parseListEventRoutines(value: unknown): ListEventRoutinesInput {
  return { owner: owner(record(value).owner) };
}

export function parseEventRoutineRef(value: unknown): EventRoutineRef {
  const input = record(value);
  return { id: requiredString(input.id, 128), owner: owner(input.owner) };
}

export function parseSetWebhookSecret(value: unknown): SetWebhookSecretInput {
  const input = record(value);
  return { id: requiredString(input.id, 128), owner: owner(input.owner), secret: requiredString(input.secret, 1024) };
}

export function parseSaveEventRoutine(value: unknown): SaveEventRoutineInput {
  const input = record(value);
  const { trigger } = input;
  if (!isEventRoutineTriggerInput(trigger)) throw invalidEventInput();
  if (typeof input.active !== "boolean") throw invalidEventInput();
  if (input.limitPolicy !== undefined && input.limitPolicy !== "wait" && input.limitPolicy !== "skip") {
    throw invalidEventInput();
  }
  if (input.missedPolicy !== undefined && input.missedPolicy !== "skip" && input.missedPolicy !== "run-once") {
    throw invalidEventInput();
  }
  if (input.runIn !== undefined && input.runIn !== "chat" && input.runIn !== "thread") throw invalidEventInput();
  if (input.lowPriority !== undefined && typeof input.lowPriority !== "boolean") throw invalidEventInput();
  return {
    ...(input.id === undefined ? {} : { id: requiredString(input.id, 128) }),
    owner: owner(input.owner),
    name: requiredString(input.name, 256),
    instruction: requiredString(input.instruction, 100_000),
    active: input.active,
    timezone: requiredString(input.timezone, 128),
    trigger:
      trigger.kind === "schedule"
        ? { kind: "schedule", schedule: trigger.schedule }
        : {
            kind: "webhook",
            eventType: trigger.eventType,
            filters: trigger.filters.map(({ pointer, value }) => ({ pointer, value })),
          },
    ...(input.limitPolicy === undefined ? {} : { limitPolicy: input.limitPolicy }),
    ...(input.missedPolicy === undefined ? {} : { missedPolicy: input.missedPolicy }),
    ...(input.runIn === undefined ? {} : { runIn: input.runIn }),
    ...(input.lowPriority === undefined ? {} : { lowPriority: input.lowPriority }),
  };
}

export function parseListEventActivity(value: unknown): ListEventActivityInput {
  const input = record(value);
  const scope = { owner: owner(input.owner), routineId: requiredString(input.routineId, 128) };
  if (input.limit === undefined) return scope;
  if (typeof input.limit !== "number" || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500) {
    throw invalidEventInput();
  }
  return { ...scope, limit: input.limit };
}
