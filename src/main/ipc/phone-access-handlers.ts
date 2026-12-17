import {
  PHONE_ALERT_CHANNELS,
  PHONE_ALERT_KINDS,
  type PhoneAlertKind,
  type PhonePushSubscriptionInput,
  type PhonePushUnsubscribeInput,
  type SendTestAlertInput,
  type SetPhoneAccessInput,
  type SetPhoneAlertSettingsInput,
  type SetPhoneMarionCodeInput,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { PhoneAccess } from "../phone-access/phone-access";
import type { PhoneAlerts } from "../phone-access/phone-alerts";
import { phoneSafeStatus } from "../phone-access/phone-status";
import { eventHandler, eventPayloadHandler, handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject, requireString } from "./validation";

const URL_LIMIT = 2048;
const TEXT_LIMIT = 200;
const TOKEN_LIMIT = 512;

function parseSetPhoneAccess(value: unknown): SetPhoneAccessInput {
  if (!isObject(value) || typeof value.enabled !== "boolean") throw new Error("Phone access needs an on or off value.");
  return { enabled: value.enabled };
}

function parseSetMarionCode(value: unknown): SetPhoneMarionCodeInput {
  if (!isObject(value) || typeof value.enabled !== "boolean" || typeof value.terminal !== "boolean")
    throw new Error("Marion Code on the phone needs on or off values.");
  return { enabled: value.enabled, terminal: value.terminal };
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`Phone alert settings need ${field} to be on or off.`);
  return value;
}

function requireRecord(value: unknown, field: string) {
  if (!isObject(value)) throw new Error(`Phone alert settings need ${field}.`);
  return value;
}

function parseKinds(value: unknown): Record<PhoneAlertKind, boolean> {
  const record = requireRecord(value, "kinds");
  const kinds = { "action-card": false, approval: false, blocked: false, done: false };
  for (const kind of PHONE_ALERT_KINDS) kinds[kind] = requireBoolean(record[kind], kind);
  return kinds;
}

function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new Error(`Phone alert settings need ${field}.`);
  if (value.length > maxLength) throw new Error(`${field} is too long.`);
  return value;
}

function parseToken(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  return requireText(value, "ntfy token", TOKEN_LIMIT);
}

function parseAlertSettings(value: unknown): SetPhoneAlertSettingsInput {
  const record = requireRecord(value, "values");
  const push = requireRecord(record.push, "push");
  const ntfy = requireRecord(record.ntfy, "ntfy");
  const imessage = requireRecord(record.imessage, "iMessage");
  const token = parseToken(ntfy.token);
  return {
    showDetails: requireBoolean(record.showDetails, "show details"),
    kinds: parseKinds(record.kinds),
    push: { enabled: requireBoolean(push.enabled, "push") },
    ntfy: {
      enabled: requireBoolean(ntfy.enabled, "ntfy"),
      serverUrl: requireText(ntfy.serverUrl, "ntfy server", URL_LIMIT),
      topic: requireText(ntfy.topic, "ntfy topic", TEXT_LIMIT),
      showDetails: requireBoolean(ntfy.showDetails, "ntfy details"),
      ...(token === undefined ? {} : { token }),
    },
    imessage: {
      enabled: requireBoolean(imessage.enabled, "iMessage"),
      recipient: requireText(imessage.recipient, "iMessage recipient", TEXT_LIMIT),
      onlyWhenPushFails: requireBoolean(imessage.onlyWhenPushFails, "iMessage fallback"),
    },
  };
}

function parseTestAlert(value: unknown): SendTestAlertInput {
  if (!isObject(value) || !isOneOf(PHONE_ALERT_CHANNELS, value.channel))
    throw new Error("A test alert needs a known channel.");
  return { channel: value.channel };
}

function parseSubscription(value: unknown): PhonePushSubscriptionInput {
  const record = requireRecord(value, "push details");
  const keys = requireRecord(record.keys, "push keys");
  return {
    endpoint: requireString(record.endpoint, "push endpoint", URL_LIMIT),
    keys: {
      p256dh: requireString(keys.p256dh, "push key", TEXT_LIMIT),
      auth: requireString(keys.auth, "push secret", TEXT_LIMIT),
    },
  };
}

function parseUnsubscribe(value: unknown): PhonePushUnsubscribeInput {
  const record = requireRecord(value, "push details");
  return { endpoint: requireString(record.endpoint, "push endpoint", URL_LIMIT) };
}

type Method<Owner, Name extends keyof Owner> = Owner[Name] extends (...args: infer Args) => infer Result
  ? (...args: Args) => Result
  : never;

export interface PhoneAccessIpc {
  readonly status: Method<PhoneAccess, "status">;
  readonly setEnabled: Method<PhoneAccess, "setEnabled">;
  readonly linkTailscale: Method<PhoneAccess, "linkTailscale">;
  readonly resetPairing: Method<PhoneAccess, "resetPairing">;
  readonly setMarionCode: Method<PhoneAccess, "setMarionCode">;
  readonly pushSubscribe: Method<PhoneAccess, "pushSubscribe">;
  readonly pushUnsubscribe: Method<PhoneAccess, "pushUnsubscribe">;
  readonly alerts: {
    readonly settings: Method<PhoneAlerts, "settings">;
    readonly setSettings: Method<PhoneAlerts, "setSettings">;
    readonly sendTest: Method<PhoneAlerts, "sendTest">;
    readonly publicKey: Method<PhoneAlerts, "publicKey">;
  };
}

export function phoneAccessIpcHandlers(phoneAccess: PhoneAccessIpc): Pick<IpcGroupHandlers, "phoneAccess"> {
  const alerts = phoneAccess.alerts;
  return {
    phoneAccess: {
      getStatus: eventHandler(() => runCauseEffect(phoneAccess.status())),
      setEnabled: eventPayloadHandler(parseSetPhoneAccess, (_event, input) =>
        runCauseEffect(phoneAccess.setEnabled(input.enabled)),
      ),
      linkTailscale: eventHandler(() => runCauseEffect(phoneAccess.linkTailscale())),
      resetPairing: eventHandler(() => runCauseEffect(phoneAccess.resetPairing())),
      setMarionCode: eventPayloadHandler(parseSetMarionCode, (_event, input) =>
        runCauseEffect(phoneAccess.setMarionCode(input.enabled, input.terminal)),
      ),
      getAlertSettings: eventHandler(() => alerts.settings()),
      setAlertSettings: eventPayloadHandler(parseAlertSettings, (_event, input) =>
        runCauseEffect(alerts.setSettings(input)),
      ),
      sendTestAlert: eventPayloadHandler(parseTestAlert, (_event, input) =>
        runCauseEffect(alerts.sendTest(input.channel)),
      ),
      pushKey: handler(() => runCauseEffect(alerts.publicKey()).then((publicKey) => ({ publicKey }))),
      pushSubscribe: payloadHandler(parseSubscription, (input) =>
        runCauseEffect(phoneAccess.pushSubscribe(input)).then(phoneSafeStatus),
      ),
      pushUnsubscribe: payloadHandler(parseUnsubscribe, (input) =>
        runCauseEffect(phoneAccess.pushUnsubscribe(input.endpoint)).then(phoneSafeStatus),
      ),
    },
  };
}
