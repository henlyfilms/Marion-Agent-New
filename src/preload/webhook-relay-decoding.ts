import { WEBHOOK_RELAY_CONNECTIONS, type WebhookRelayStatus } from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { normalizeWebhookRelayUrl } from "@openbot/contracts/webhook-relay-protocol";

export function decodeWebhookRelayStatus(value: unknown): WebhookRelayStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid webhook relay status.");
  const { configured, connected, url, connection } = value;
  if (!isBoolean(configured) || !isBoolean(connected)) throw new Error("Invalid webhook relay status.");
  if (!isOneOf(WEBHOOK_RELAY_CONNECTIONS, connection)) throw new Error("Invalid webhook relay connection.");
  if (url !== null && (!isString(url) || normalizeWebhookRelayUrl(url) !== url))
    throw new Error("Invalid webhook relay address.");
  return { configured, connected, url, connection };
}
