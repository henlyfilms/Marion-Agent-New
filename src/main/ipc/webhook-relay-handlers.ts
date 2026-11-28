import type { SaveWebhookRelayInput } from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import {
  WEBHOOK_RELAY_TOKEN_MAX_LENGTH,
  WEBHOOK_RELAY_URL_MAX_LENGTH,
} from "@openbot/contracts/webhook-relay-protocol";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { WebhookRelaySettings } from "../webhook-relay-settings";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject, requireString } from "./validation";

function parseSaveWebhookRelay(value: unknown): SaveWebhookRelayInput {
  if (!isObject(value)) throw new Error("Webhook relay settings are required.");
  const url = requireString(value.url, "Webhook relay URL", WEBHOOK_RELAY_URL_MAX_LENGTH);
  if (value.token === null || value.token === undefined) return { url, token: null };
  if (!isString(value.token)) throw new Error("Webhook relay token must be text.");
  if (value.token.length > WEBHOOK_RELAY_TOKEN_MAX_LENGTH) throw new Error("Webhook relay token is too long.");
  return { url, token: value.token.length === 0 ? null : value.token };
}

export function webhookRelayIpcHandlers(settings: WebhookRelaySettings): Pick<IpcGroupHandlers, "webhookRelay"> {
  return {
    webhookRelay: {
      getStatus: handler(() => settings.status()),
      save: payloadHandler(parseSaveWebhookRelay, (input) => runCauseEffect(settings.save(input))),
      remove: handler(() => runCauseEffect(settings.remove())),
      test: handler(() => runCauseEffect(settings.test())),
    },
  };
}
