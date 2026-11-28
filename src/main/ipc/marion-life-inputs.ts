import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AddComposioServerInput,
  COMPOSIO_KEY_LIMIT,
  MARION_LIFE_KEY_LIMIT,
  type SetMarionLifeKeyInput,
  type SetMarionLifeOptionsInput,
} from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import { isObject, optionalBoolean, requireString } from "./validation";

export function parseSetMarionLifeKey(value: unknown): SetMarionLifeKeyInput {
  if (!isObject(value)) throw new Error("Marion Life key is required.");
  if (value.key === null) return { key: null };
  if (!isString(value.key)) throw new Error("Marion Life key must be text.");
  if (value.key.length > MARION_LIFE_KEY_LIMIT) throw new Error("Marion Life key is too long.");
  return { key: value.key };
}

export function parseSetMarionLifeOptions(value: unknown): SetMarionLifeOptionsInput {
  if (!isObject(value)) throw new Error("Marion Life options are required.");
  const enabled = optionalBoolean(value.enabled, "enabled");
  const outboxEnabled = optionalBoolean(value.outboxEnabled, "outboxEnabled");
  const heartbeatEnabled = optionalBoolean(value.heartbeatEnabled, "heartbeatEnabled");
  if (enabled === undefined && outboxEnabled === undefined && heartbeatEnabled === undefined)
    throw new Error("Pass at least one Marion Life option.");
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(outboxEnabled === undefined ? {} : { outboxEnabled }),
    ...(heartbeatEnabled === undefined ? {} : { heartbeatEnabled }),
  };
}

export function parseAddComposioServer(value: unknown): AddComposioServerInput {
  if (!isObject(value)) throw new Error("Composio server is required.");
  const url = requireString(value.url, "Composio URL", INPUT_LIMITS.mcpUrl);
  const apiKey = isString(value.apiKey) ? value.apiKey : "";
  if (apiKey.length > COMPOSIO_KEY_LIMIT) throw new Error("Composio API key is too long.");
  return { url, apiKey };
}
