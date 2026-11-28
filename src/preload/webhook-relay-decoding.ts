import { WEBHOOK_RELAY_CONNECTIONS, type WebhookRelayStatus } from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "@marion/contracts/runtime-values";
import { normalizeWebhookRelayUrl } from "@marion/contracts/webhook-relay-protocol";

export function decodeWebhookRelayStatus(value: unknown): WebhookRelayStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid webhook relay status.");
  const { configured, connected, url, connection } = value;
  if (!isBoolean(configured) || !isBoolean(connected)) throw new Error("Invalid webhook relay status.");
  if (!isOneOf(WEBHOOK_RELAY_CONNECTIONS, connection)) throw new Error("Invalid webhook relay connection.");
  if (url !== null && (!isString(url) || normalizeWebhookRelayUrl(url) !== url))
    throw new Error("Invalid webhook relay address.");
  return { configured, connected, url, connection };
}
