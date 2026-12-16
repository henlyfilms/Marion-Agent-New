import {
  PHONE_ALERT_KINDS,
  type PhoneAlertKind,
  type PhoneAlertSettings,
  type SetPhoneAlertSettingsInput,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { PreferenceStore } from "../preference-file";

export const PHONE_ALERT_SETTINGS_FILE = "phone-alert-settings-v1.json";

export type StoredPhoneAlertSettings = Omit<PhoneAlertSettings, "ntfy"> & {
  ntfy: Omit<PhoneAlertSettings["ntfy"], "hasToken">;
};

const DEFAULT_PHONE_ALERT_SETTINGS: StoredPhoneAlertSettings = {
  showDetails: true,
  kinds: { "action-card": true, approval: true, blocked: true, done: true },
  push: { enabled: true },
  ntfy: { enabled: false, serverUrl: "https://ntfy.sh", topic: "", showDetails: false },
  imessage: { enabled: false, recipient: "", onlyWhenPushFails: true },
};

const NTFY_TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const RECIPIENT_PATTERN = /^(?:\+?[0-9 ()-]{6,20}|[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24})$/u;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type PhoneAlertSettingsProblem = "ntfy-url" | "ntfy-topic" | "recipient" | "shape";

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function kindsFrom(value: unknown): Record<PhoneAlertKind, boolean> {
  const record = isDynamicRecord(value) ? value : {};
  const kinds = { ...DEFAULT_PHONE_ALERT_SETTINGS.kinds };
  for (const kind of PHONE_ALERT_KINDS) kinds[kind] = flag(record[kind], kinds[kind]);
  return kinds;
}

function decodeStoredPhoneAlertSettings(parsed: unknown): StoredPhoneAlertSettings | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  const defaults = DEFAULT_PHONE_ALERT_SETTINGS;
  const push = isDynamicRecord(parsed.push) ? parsed.push : {};
  const ntfy = isDynamicRecord(parsed.ntfy) ? parsed.ntfy : {};
  const imessage = isDynamicRecord(parsed.imessage) ? parsed.imessage : {};
  return {
    showDetails: flag(parsed.showDetails, defaults.showDetails),
    kinds: kindsFrom(parsed.kinds),
    push: { enabled: flag(push.enabled, defaults.push.enabled) },
    ntfy: {
      enabled: flag(ntfy.enabled, defaults.ntfy.enabled),
      serverUrl: text(ntfy.serverUrl, defaults.ntfy.serverUrl),
      topic: text(ntfy.topic, defaults.ntfy.topic),
      showDetails: flag(ntfy.showDetails, defaults.ntfy.showDetails),
    },
    imessage: {
      enabled: flag(imessage.enabled, defaults.imessage.enabled),
      recipient: text(imessage.recipient, defaults.imessage.recipient),
      onlyWhenPushFails: flag(imessage.onlyWhenPushFails, defaults.imessage.onlyWhenPushFails),
    },
  };
}

export function phoneAlertSettingsStore(path: string): PreferenceStore<StoredPhoneAlertSettings> {
  return new PreferenceStore({
    path,
    defaultValue: DEFAULT_PHONE_ALERT_SETTINGS,
    decode: decodeStoredPhoneAlertSettings,
  });
}

function ntfyServerUrlAllowed(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function ntfyTopicAllowed(value: string): boolean {
  return NTFY_TOPIC_PATTERN.test(value);
}

function imessageRecipientAllowed(value: string): boolean {
  return RECIPIENT_PATTERN.test(value.trim());
}

export function settingsProblem(input: SetPhoneAlertSettingsInput): PhoneAlertSettingsProblem | null {
  const serverUrl = input.ntfy.serverUrl.trim();
  const topic = input.ntfy.topic.trim();
  const recipient = input.imessage.recipient.trim();
  if (serverUrl !== "" && !ntfyServerUrlAllowed(serverUrl)) return "ntfy-url";
  if (topic !== "" && !ntfyTopicAllowed(topic)) return "ntfy-topic";
  if (input.ntfy.enabled && (serverUrl === "" || topic === "")) return topic === "" ? "ntfy-topic" : "ntfy-url";
  if (recipient !== "" && !imessageRecipientAllowed(recipient)) return "recipient";
  if (input.imessage.enabled && recipient === "") return "recipient";
  return null;
}

export function storedFromInput(input: SetPhoneAlertSettingsInput): StoredPhoneAlertSettings {
  return {
    showDetails: input.showDetails,
    kinds: { ...input.kinds },
    push: { enabled: input.push.enabled },
    ntfy: {
      enabled: input.ntfy.enabled,
      serverUrl: input.ntfy.serverUrl.trim().replace(/\/+$/u, ""),
      topic: input.ntfy.topic.trim(),
      showDetails: input.ntfy.showDetails,
    },
    imessage: {
      enabled: input.imessage.enabled,
      recipient: input.imessage.recipient.trim(),
      onlyWhenPushFails: input.imessage.onlyWhenPushFails,
    },
  };
}
