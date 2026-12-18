import {
  PHONE_ACCESS_TAILSCALE_STATES,
  PHONE_ALERT_CHANNELS,
  type PHONE_ALERT_KINDS,
  PHONE_ALERT_OUTCOMES,
  type PhoneAccessStatus,
  type PhoneAlertDelivery,
  type PhoneAlertKind,
  type PhoneAlertSettings,
  type PhonePushKey,
  type PhoneShortCode,
  type UrgentAlertReport,
} from "@marion/contracts/ipc";
import {
  type DynamicRecord,
  isBoolean,
  isDynamicRecord,
  isNonNegativeInteger,
  isOneOf,
  isString,
} from "@marion/contracts/runtime-values";

function httpsUrlOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) throw new Error("Invalid phone access address.");
  let protocol = "";
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new Error("Invalid phone access address.");
  }
  if (protocol !== "https:") throw new Error("Invalid phone access address.");
  return value;
}

function decodeShortCode(value: unknown): PhoneShortCode {
  if (!isDynamicRecord(value) || !isString(value.code) || !/^\d{8}$/u.test(value.code))
    throw new Error("Invalid phone pairing code.");
  if (!isNonNegativeInteger(value.expiresAt)) throw new Error("Invalid phone pairing code.");
  return { code: value.code, expiresAt: value.expiresAt };
}

export function decodePhoneAccessStatus(value: unknown): PhoneAccessStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid phone access status.");
  const {
    enabled,
    serving,
    tailscale,
    url,
    pairingUrl,
    connectedDevices,
    pushDevices,
    marionCode,
    marionCodeTerminal,
    shortCode,
  } = value;
  if (!isBoolean(enabled) || !isBoolean(serving)) throw new Error("Invalid phone access status.");
  if (!isBoolean(marionCode) || !isBoolean(marionCodeTerminal)) throw new Error("Invalid phone access status.");
  if (!isOneOf(PHONE_ACCESS_TAILSCALE_STATES, tailscale)) throw new Error("Invalid phone access Tailscale state.");
  if (typeof connectedDevices !== "number" || !Number.isInteger(connectedDevices) || connectedDevices < 0)
    throw new Error("Invalid phone access device count.");
  if (!isNonNegativeInteger(pushDevices)) throw new Error("Invalid phone access device count.");
  const status: PhoneAccessStatus = {
    enabled,
    serving,
    tailscale,
    url: httpsUrlOrNull(url),
    pairingUrl: httpsUrlOrNull(pairingUrl),
    connectedDevices,
    pushDevices,
    marionCode,
    marionCodeTerminal,
  };
  if (shortCode !== undefined) status.shortCode = decodeShortCode(shortCode);
  return status;
}

function settingsFailure(): Error {
  return new Error("Invalid phone alert settings.");
}

function requireRecord(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) throw settingsFailure();
  return value;
}

function requireBoolean(value: unknown): boolean {
  if (!isBoolean(value)) throw settingsFailure();
  return value;
}

function requireText(value: unknown): string {
  if (!isString(value)) throw settingsFailure();
  return value;
}

function decodeKinds(value: unknown): Record<PhoneAlertKind, boolean> {
  const record = requireRecord(value);
  return {
    "action-card": requireBoolean(record["action-card"]),
    approval: requireBoolean(record.approval),
    blocked: requireBoolean(record.blocked),
    done: requireBoolean(record.done),
  } satisfies Record<(typeof PHONE_ALERT_KINDS)[number], boolean>;
}

export function decodePhoneAlertSettings(value: unknown): PhoneAlertSettings {
  const record = requireRecord(value);
  const push = requireRecord(record.push);
  const ntfy = requireRecord(record.ntfy);
  const imessage = requireRecord(record.imessage);
  return {
    showDetails: requireBoolean(record.showDetails),
    kinds: decodeKinds(record.kinds),
    push: { enabled: requireBoolean(push.enabled) },
    ntfy: {
      enabled: requireBoolean(ntfy.enabled),
      serverUrl: requireText(ntfy.serverUrl),
      topic: requireText(ntfy.topic),
      showDetails: requireBoolean(ntfy.showDetails),
      hasToken: requireBoolean(ntfy.hasToken),
    },
    imessage: {
      enabled: requireBoolean(imessage.enabled),
      recipient: requireText(imessage.recipient),
      onlyWhenPushFails: requireBoolean(imessage.onlyWhenPushFails),
    },
  };
}

function decodeDelivery(value: unknown): PhoneAlertDelivery {
  if (!isDynamicRecord(value)) throw new Error("Invalid phone alert result.");
  const { channel, outcome, devices, detail } = value;
  if (
    !isOneOf(PHONE_ALERT_CHANNELS, channel) ||
    !isOneOf(PHONE_ALERT_OUTCOMES, outcome) ||
    !isNonNegativeInteger(devices)
  )
    throw new Error("Invalid phone alert result.");
  if (detail !== null && !isString(detail)) throw new Error("Invalid phone alert result.");
  return { channel, outcome, devices, detail };
}

export function decodeUrgentAlertReport(value: unknown): UrgentAlertReport {
  if (!isDynamicRecord(value) || !Array.isArray(value.deliveries)) throw new Error("Invalid phone alert result.");
  return { deliveries: value.deliveries.map(decodeDelivery) };
}

export function decodePhonePushKey(value: unknown): PhonePushKey {
  if (!isDynamicRecord(value) || !isString(value.publicKey) || !/^[A-Za-z0-9_-]{80,100}$/u.test(value.publicKey))
    throw new Error("Invalid phone push key.");
  return { publicKey: value.publicKey };
}
