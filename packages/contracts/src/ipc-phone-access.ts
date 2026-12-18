export const PHONE_ACCESS_TAILSCALE_STATES = ["not-installed", "not-connected", "not-linked", "linked"] as const;

export type PhoneAccessTailscaleState = (typeof PHONE_ACCESS_TAILSCALE_STATES)[number];

export const PHONE_ACCESS_LOCAL_PORT = 8791;

export const PHONE_ACCESS_HTTPS_PORT = 10443;

export const PHONE_MARION_CODE_LOCAL_PORT = 8792;

export const PHONE_MARION_CODE_HTTPS_PORT = 10445;

export const PHONE_UNPAIR_PATH = "/__marion/unpair";

export const PHONE_ENABLE_ALERTS_EVENT = "marion-phone:enable-alerts";

export const PHONE_ALERTS_CHANGED_EVENT = "marion-phone:alerts-changed";

export const PHONE_REFRESH_DATA_EVENT = "marion-phone:refresh-data";

export const PHONE_BUILD_HEADER = "X-Marion-Build";

export const PHONE_BUILD_META = "marion-build";

export interface PhoneShortCode {
  code: string;
  expiresAt: number;
}

export interface PhoneAccessStatus {
  enabled: boolean;
  serving: boolean;
  tailscale: PhoneAccessTailscaleState;
  url: string | null;
  pairingUrl: string | null;
  connectedDevices: number;
  pushDevices: number;
  marionCode: boolean;
  marionCodeTerminal: boolean;
  shortCode?: PhoneShortCode;
}

export interface SetPhoneAccessInput {
  enabled: boolean;
}

export interface SetPhoneMarionCodeInput {
  enabled: boolean;
  terminal: boolean;
}

export const PHONE_ALERT_KINDS = ["action-card", "approval", "blocked", "done"] as const;

export type PhoneAlertKind = (typeof PHONE_ALERT_KINDS)[number];

export const PHONE_ALERT_CHANNELS = ["push", "ntfy", "imessage"] as const;

export type PhoneAlertChannel = (typeof PHONE_ALERT_CHANNELS)[number];

export interface PhoneDeepLink {
  agentId: string;
  threadId: string | null;
  channelId?: string;
}

export interface UrgentAlert {
  kind: PhoneAlertKind;
  title: string;
  body: string;
  deepLink: PhoneDeepLink | null;
}

export interface PhoneAlertSettings {
  showDetails: boolean;
  kinds: Record<PhoneAlertKind, boolean>;
  push: { enabled: boolean };
  ntfy: { enabled: boolean; serverUrl: string; topic: string; showDetails: boolean; hasToken: boolean };
  imessage: { enabled: boolean; recipient: string; onlyWhenPushFails: boolean };
}

export interface SetPhoneAlertSettingsInput {
  showDetails: boolean;
  kinds: Record<PhoneAlertKind, boolean>;
  push: { enabled: boolean };
  ntfy: { enabled: boolean; serverUrl: string; topic: string; showDetails: boolean; token?: string | null };
  imessage: { enabled: boolean; recipient: string; onlyWhenPushFails: boolean };
}

export const PHONE_ALERT_OUTCOMES = ["sent", "skipped", "failed"] as const;

type PhoneAlertOutcome = (typeof PHONE_ALERT_OUTCOMES)[number];

export interface PhoneAlertDelivery {
  channel: PhoneAlertChannel;
  outcome: PhoneAlertOutcome;
  devices: number;
  detail: string | null;
}

export interface UrgentAlertReport {
  deliveries: PhoneAlertDelivery[];
}

export interface SendTestAlertInput {
  channel: PhoneAlertChannel;
}

export interface PhonePushKey {
  publicKey: string;
}

export interface PhonePushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PhonePushUnsubscribeInput {
  endpoint: string;
}
