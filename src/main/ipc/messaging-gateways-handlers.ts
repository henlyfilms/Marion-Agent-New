import {
  GATEWAY_LIMITS,
  GATEWAY_PLAIN_FIELDS,
  GATEWAY_PLATFORMS,
  GATEWAY_SECRET_FIELDS,
  GATEWAY_SENDER_KINDS,
  GATEWAY_SENDER_MODES,
  type GatewayPlatform,
  type GatewaySenderInput,
  type RemoveGatewaySenderInput,
  type SaveGatewayInput,
} from "@marion/contracts/ipc";
import { isOneOf, isString } from "@marion/contracts/runtime-values";
import type { MessagingGateways } from "../../backend/messaging-gateways/messaging-gateways";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject, optionalBoolean, requireString } from "./validation";

function platformOf(value: unknown): GatewayPlatform {
  if (!isOneOf(GATEWAY_PLATFORMS, value)) throw new Error("Unknown messaging connection.");
  return value;
}

function textFields(value: unknown, keys: readonly string[], limit: number): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new Error("Messaging connection fields must be an object.");
  const fields: Record<string, string> = {};
  for (const key of keys) {
    const entry = value[key];
    if (entry === undefined) continue;
    if (!isString(entry) || entry.length > limit) throw new Error("A messaging connection field is not valid.");
    fields[key] = entry;
  }
  return fields;
}

function parseSave(value: unknown): SaveGatewayInput {
  if (!isObject(value)) throw new Error("Messaging connection settings are required.");
  const platform = platformOf(value.platform);
  const enabled = optionalBoolean(value.enabled, "enabled");
  const secrets = textFields(value.secrets, GATEWAY_SECRET_FIELDS[platform], GATEWAY_LIMITS.secret);
  const fields = textFields(value.fields, GATEWAY_PLAIN_FIELDS[platform], GATEWAY_LIMITS.field);
  const agentId =
    value.agentId === undefined ? undefined : value.agentId === null ? null : requireString(value.agentId, "agentId");
  return {
    platform,
    ...(enabled === undefined ? {} : { enabled }),
    ...(secrets ? { secrets } : {}),
    ...(fields ? { fields } : {}),
    ...(agentId === undefined ? {} : { agentId }),
  };
}

function parseSender(value: unknown): GatewaySenderInput {
  if (!isObject(value)) throw new Error("A sender is required.");
  if (!isOneOf(GATEWAY_SENDER_KINDS, value.kind) || !isOneOf(GATEWAY_SENDER_MODES, value.mode))
    throw new Error("A sender is not valid.");
  return {
    platform: platformOf(value.platform),
    id: requireString(value.id, "id", GATEWAY_LIMITS.senderId),
    kind: value.kind,
    name: isString(value.name) ? value.name.slice(0, GATEWAY_LIMITS.senderName) : "",
    mode: value.mode,
  };
}

function parseRemove(value: unknown): RemoveGatewaySenderInput {
  if (!isObject(value)) throw new Error("A sender is required.");
  return { platform: platformOf(value.platform), id: requireString(value.id, "id", GATEWAY_LIMITS.senderId) };
}

export function messagingGatewaysIpcHandlers(gateways: MessagingGateways): Pick<IpcGroupHandlers, "messagingGateways"> {
  return {
    messagingGateways: {
      list: handler(() => gateways.list()),
      save: payloadHandler(parseSave, (input) => gateways.save(input)),
      test: payloadHandler(platformOf, (platform) => gateways.test(platform)),
      forget: payloadHandler(platformOf, (platform) => gateways.forget(platform)),
      allow: payloadHandler(parseSender, (input) => gateways.allow(input)),
      removeSender: payloadHandler(parseRemove, (input) => gateways.removeSender(input.platform, input.id)),
      places: handler(() => gateways.places()),
    },
  };
}
