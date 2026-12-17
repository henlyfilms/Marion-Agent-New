import { isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const GATEWAY_PLATFORMS = ["telegram", "slack", "discord", "imessage", "email"] as const;
export type GatewayPlatform = (typeof GATEWAY_PLATFORMS)[number];

export const OUTSIDE_CHAT_PROVIDERS = ["codex", "claude", "ollama"] as const;

export function isOutsideChatProvider(provider: string): boolean {
  return isOneOf(OUTSIDE_CHAT_PROVIDERS, provider);
}

const GATEWAY_STATES = [
  "off",
  "not-set-up",
  "connecting",
  "connected",
  "reconnecting",
  "error",
  "needs-access",
  "paused",
] as const;
export type GatewayState = (typeof GATEWAY_STATES)[number];

const GATEWAY_ERROR_REASONS = [
  "token",
  "intent",
  "conflict",
  "network",
  "access",
  "rate",
  "server",
  "refused",
  "mailbox",
  "target",
  "provider",
] as const;
export type GatewayErrorReason = (typeof GATEWAY_ERROR_REASONS)[number];

export const GATEWAY_SENDER_KINDS = ["contact", "group"] as const;
export type GatewaySenderKind = (typeof GATEWAY_SENDER_KINDS)[number];

export const GATEWAY_SENDER_MODES = ["reply", "read"] as const;
type GatewaySenderMode = (typeof GATEWAY_SENDER_MODES)[number];

export const GATEWAY_SECRET_FIELDS: Readonly<Record<GatewayPlatform, readonly string[]>> = {
  telegram: ["botToken"],
  slack: ["appToken", "botToken"],
  discord: ["botToken"],
  imessage: [],
  email: ["password"],
};

export const GATEWAY_PLAIN_FIELDS: Readonly<Record<GatewayPlatform, readonly string[]>> = {
  telegram: [],
  slack: [],
  discord: [],
  imessage: [],
  email: ["host", "port", "user", "mailbox", "authServer"],
};

export const GATEWAY_LIMITS = {
  secret: 512,
  field: 256,
  senderId: 256,
  senderName: 120,
  senders: 200,
  blocked: 50,
} as const;

export interface GatewayAllowedSender {
  id: string;
  kind: GatewaySenderKind;
  name: string;
  mode: GatewaySenderMode;
}

export const GATEWAY_BLOCK_REASONS = ["unverified"] as const;
export type GatewayBlockReason = (typeof GATEWAY_BLOCK_REASONS)[number];

export interface GatewayBlockedSender {
  id: string;
  chatId: string;
  name: string;
  attempts: number;
  lastAt: string;
  reason: GatewayBlockReason | null;
}

export interface GatewayView {
  platform: GatewayPlatform;
  enabled: boolean;
  savedSecrets: string[];
  fields: Record<string, string>;
  state: GatewayState;
  reason: GatewayErrorReason | null;
  accountName: string | null;
  agentId: string | null;
  allowed: GatewayAllowedSender[];
  blocked: GatewayBlockedSender[];
  sendsAnswers: boolean;
}

export interface SaveGatewayInput {
  platform: GatewayPlatform;
  enabled?: boolean;
  secrets?: Record<string, string>;
  fields?: Record<string, string>;
  agentId?: string | null;
}

export interface GatewaySenderInput {
  platform: GatewayPlatform;
  id: string;
  kind: GatewaySenderKind;
  name: string;
  mode: GatewaySenderMode;
}

export interface RemoveGatewaySenderInput {
  platform: GatewayPlatform;
  id: string;
}

export interface GatewayTestResult {
  ok: boolean;
  reason: GatewayErrorReason | null;
  accountName: string | null;
}

export interface GatewayPlace {
  connectionId: string;
  placeId: string;
  platform: GatewayPlatform;
  connection: string;
  name: string;
}

export function gatewayConnectionId(platform: GatewayPlatform): string {
  return `gateway:${platform}`;
}

export function gatewayPlatformOf(connectionId: string): GatewayPlatform | null {
  const platform = connectionId.startsWith("gateway:") ? connectionId.slice("gateway:".length) : "";
  return isOneOf(GATEWAY_PLATFORMS, platform) ? platform : null;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isDynamicRecord(value) && Object.values(value).every(isString);
}

function isAllowedSender(value: unknown): value is GatewayAllowedSender {
  return (
    isDynamicRecord(value) &&
    isString(value.id) &&
    isOneOf(GATEWAY_SENDER_KINDS, value.kind) &&
    isString(value.name) &&
    isOneOf(GATEWAY_SENDER_MODES, value.mode)
  );
}

function isBlockedSender(value: unknown): value is GatewayBlockedSender {
  return (
    isDynamicRecord(value) &&
    isString(value.id) &&
    isString(value.chatId) &&
    isString(value.name) &&
    isNumber(value.attempts) &&
    isString(value.lastAt) &&
    (value.reason === null || isOneOf(GATEWAY_BLOCK_REASONS, value.reason))
  );
}

export function isGatewayView(value: unknown): value is GatewayView {
  return (
    isDynamicRecord(value) &&
    isOneOf(GATEWAY_PLATFORMS, value.platform) &&
    typeof value.enabled === "boolean" &&
    Array.isArray(value.savedSecrets) &&
    value.savedSecrets.every(isString) &&
    isStringRecord(value.fields) &&
    isOneOf(GATEWAY_STATES, value.state) &&
    (value.reason === null || isOneOf(GATEWAY_ERROR_REASONS, value.reason)) &&
    (value.accountName === null || isString(value.accountName)) &&
    (value.agentId === null || isString(value.agentId)) &&
    Array.isArray(value.allowed) &&
    value.allowed.every(isAllowedSender) &&
    Array.isArray(value.blocked) &&
    value.blocked.every(isBlockedSender) &&
    typeof value.sendsAnswers === "boolean"
  );
}

export function isGatewayTestResult(value: unknown): value is GatewayTestResult {
  return (
    isDynamicRecord(value) &&
    typeof value.ok === "boolean" &&
    (value.reason === null || isOneOf(GATEWAY_ERROR_REASONS, value.reason)) &&
    (value.accountName === null || isString(value.accountName))
  );
}

export function isGatewayPlace(value: unknown): value is GatewayPlace {
  return (
    isDynamicRecord(value) &&
    isString(value.connectionId) &&
    isString(value.placeId) &&
    isOneOf(GATEWAY_PLATFORMS, value.platform) &&
    isString(value.connection) &&
    isString(value.name)
  );
}
