export const WEBHOOK_TIMESTAMP_HEADER = "x-marion-timestamp";
export const WEBHOOK_DELIVERY_ID_HEADER = "x-marion-delivery-id";
export const WEBHOOK_SIGNATURE_HEADER = "x-marion-signature";

export const WEBHOOK_MAX_CLOCK_SKEW_SECONDS = 5 * 60;

export const WEBHOOK_ROUTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
export const WEBHOOK_TIMESTAMP_PATTERN = /^[0-9]{1,12}$/u;
export const WEBHOOK_DELIVERY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const WEBHOOK_SIGNATURE_PATTERN = /^sha256=[A-Fa-f0-9]{64}$/u;

export const STANDARD_WEBHOOKS_FORMAT = "standard-webhooks";
export const STANDARD_WEBHOOK_HEADER_SETS = [
  { deliveryId: "webhook-id", timestamp: "webhook-timestamp", signature: "webhook-signature" },
  { deliveryId: "svix-id", timestamp: "svix-timestamp", signature: "svix-signature" },
] as const;
export const STANDARD_WEBHOOK_SIGNATURE_PATTERN =
  /^[a-z0-9]{1,8},[A-Za-z0-9+/=]{1,128}(?: [a-z0-9]{1,8},[A-Za-z0-9+/=]{1,128}){0,7}$/u;

export const WEBHOOK_ROUTES_LIMIT = 64;

export const WEBHOOK_DELIVERY_BODY_BYTES_LIMIT = 64 * 1024;

export type WebhookDeliveryStatus = 200 | 202 | 400 | 401 | 404 | 413 | 429 | 503;

const WEBHOOK_DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = [200, 202, 400, 401, 404, 413, 429, 503];

export const WEBHOOK_RELAY_PROTOCOL_VERSION = 1;
export const WEBHOOK_RELAY_HOST_PATH = "/v1/host";
export const WEBHOOK_RELAY_WEBHOOKS_PATH = "/v1/webhooks";
export const WEBHOOK_RELAY_ANSWER_TIMEOUT_MS = 2_500;
export const WEBHOOK_RELAY_HELLO_TIMEOUT_MS = 10_000;
const WEBHOOK_RELAY_TOKEN_MIN_LENGTH = 16;
export const WEBHOOK_RELAY_TOKEN_MAX_LENGTH = 512;
export const WEBHOOK_RELAY_URL_MAX_LENGTH = 2_048;
export const WEBHOOK_RELAY_PING = JSON.stringify({ type: "ping" });
export const WEBHOOK_RELAY_PONG = JSON.stringify({ type: "pong" });

export const WEBHOOK_RELAY_CLOSE = {
  unauthorized: 4001,
  unsupportedVersion: 4002,
  replaced: 4003,
  invalidMessage: 4004,
  helloTimeout: 4008,
} as const;

export const MARION_WEBHOOK_HEADERS = {
  timestamp: WEBHOOK_TIMESTAMP_HEADER,
  deliveryId: WEBHOOK_DELIVERY_ID_HEADER,
  signature: WEBHOOK_SIGNATURE_HEADER,
} as const;

export const GITHUB_WEBHOOK_HEADERS = {
  event: "x-github-event",
  deliveryId: "x-github-delivery",
  signature: "x-hub-signature-256",
} as const;

export const MARION_WEBHOOK_FORMAT = "marion";
export const GITHUB_WEBHOOK_FORMAT = "github";
export const GITHUB_EVENT_PATTERN = /^[a-z0-9_]{1,64}$/u;

export type WebhookRelayFormat =
  | typeof MARION_WEBHOOK_FORMAT
  | typeof STANDARD_WEBHOOKS_FORMAT
  | typeof GITHUB_WEBHOOK_FORMAT;

const TOKEN_PATTERN = /^[\x21-\x7e]+$/u;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/u;
const BODY_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/u;
const BODY_BASE64_LIMIT = Math.ceil(WEBHOOK_DELIVERY_BODY_BYTES_LIMIT / 3) * 4;

export type WebhookRelayHostMessage =
  | { type: "hello"; version: number; token: string }
  | { type: "routes"; routeIds: string[] }
  | { type: "webhook-delivery-result"; requestId: string; status: WebhookDeliveryStatus }
  | { type: "ping" };

export interface WebhookRelayDelivery {
  type: "webhook-delivery";
  requestId: string;
  routeId: string;
  timestamp: string;
  deliveryId: string;
  signature: string;
  bodyBase64: string;
  format: WebhookRelayFormat;
  event?: string;
}

export type WebhookRelayServerMessage = { type: "ready" } | { type: "pong" } | WebhookRelayDelivery;

type JsonRecord = { readonly [key: string]: string | number | boolean | null | object | undefined };

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(text: string): JsonRecord | null {
  try {
    const parsed = JSON.parse(text);
    return isJsonRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function matches(value: JsonRecord[string], pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export function isWebhookRelayToken(value: string): boolean {
  return (
    value.length >= WEBHOOK_RELAY_TOKEN_MIN_LENGTH &&
    value.length <= WEBHOOK_RELAY_TOKEN_MAX_LENGTH &&
    TOKEN_PATTERN.test(value)
  );
}

function isDeliveryStatus(value: JsonRecord[string]): value is WebhookDeliveryStatus {
  return typeof value === "number" && WEBHOOK_DELIVERY_STATUSES.some((status) => status === value);
}

function routeIdList(value: JsonRecord[string]): string[] | null {
  if (!Array.isArray(value) || value.length > WEBHOOK_ROUTES_LIMIT) return null;
  const routeIds: string[] = [];
  for (const item of value) {
    if (!matches(item, WEBHOOK_ROUTE_ID_PATTERN)) return null;
    routeIds.push(item);
  }
  return routeIds;
}

export function decodeWebhookRelayHostMessage(text: string): WebhookRelayHostMessage | null {
  const value = parseRecord(text);
  if (!value) return null;
  switch (value.type) {
    case "hello":
      return typeof value.version === "number" &&
        Number.isInteger(value.version) &&
        typeof value.token === "string" &&
        value.token.length <= WEBHOOK_RELAY_TOKEN_MAX_LENGTH
        ? { type: "hello", version: value.version, token: value.token }
        : null;
    case "routes": {
      const routeIds = routeIdList(value.routeIds);
      return routeIds ? { type: "routes", routeIds } : null;
    }
    case "webhook-delivery-result":
      return matches(value.requestId, REQUEST_ID_PATTERN) && isDeliveryStatus(value.status)
        ? { type: "webhook-delivery-result", requestId: value.requestId, status: value.status }
        : null;
    case "ping":
      return { type: "ping" };
    default:
      return null;
  }
}

export function webhookSignaturePattern(format: WebhookRelayFormat): RegExp {
  return format === STANDARD_WEBHOOKS_FORMAT ? STANDARD_WEBHOOK_SIGNATURE_PATTERN : WEBHOOK_SIGNATURE_PATTERN;
}

function relayFormat(value: JsonRecord[string]): WebhookRelayFormat | null {
  return value === MARION_WEBHOOK_FORMAT || value === STANDARD_WEBHOOKS_FORMAT || value === GITHUB_WEBHOOK_FORMAT
    ? value
    : null;
}

function decodeDelivery(value: JsonRecord): WebhookRelayDelivery | null {
  const format = relayFormat(value.format);
  if (
    !format ||
    !matches(value.requestId, REQUEST_ID_PATTERN) ||
    !matches(value.routeId, WEBHOOK_ROUTE_ID_PATTERN) ||
    !matches(value.timestamp, WEBHOOK_TIMESTAMP_PATTERN) ||
    !matches(value.deliveryId, WEBHOOK_DELIVERY_ID_PATTERN) ||
    !matches(value.signature, webhookSignaturePattern(format)) ||
    !matches(value.bodyBase64, BODY_BASE64_PATTERN) ||
    value.bodyBase64.length > BODY_BASE64_LIMIT
  )
    return null;
  const delivery: WebhookRelayDelivery = {
    type: "webhook-delivery",
    requestId: value.requestId,
    routeId: value.routeId,
    timestamp: value.timestamp,
    deliveryId: value.deliveryId,
    signature: value.signature,
    bodyBase64: value.bodyBase64,
    format,
  };
  if (format !== GITHUB_WEBHOOK_FORMAT) return value.event === undefined ? delivery : null;
  return matches(value.event, GITHUB_EVENT_PATTERN) ? { ...delivery, event: value.event } : null;
}

export function decodeWebhookRelayServerMessage(text: string): WebhookRelayServerMessage | null {
  const value = parseRecord(text);
  if (!value) return null;
  switch (value.type) {
    case "ready":
      return { type: "ready" };
    case "pong":
      return { type: "pong" };
    case "webhook-delivery":
      return decodeDelivery(value);
    default:
      return null;
  }
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function webhookRelayHttpUrl(base: string): string {
  return base.replace(/\/+$/u, "");
}

export function webhookRelayRouteUrl(base: string, routeId: string): string {
  return `${webhookRelayHttpUrl(base)}${WEBHOOK_RELAY_WEBHOOKS_PATH}/${routeId}`;
}

export function webhookRelaySocketUrl(base: string): string {
  return `${webhookRelayHttpUrl(base).replace(/^http/u, "ws")}${WEBHOOK_RELAY_HOST_PATH}`;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeWebhookRelayUrl(input: string): string | null {
  const text = input.trim();
  if (text.length === 0 || text.length > WEBHOOK_RELAY_URL_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const secure = url.protocol === "https:" || url.protocol === "wss:";
  const local = (url.protocol === "http:" || url.protocol === "ws:") && LOCAL_HOSTS.has(url.hostname);
  if (!secure && !local) return null;
  const path = url.pathname.replace(/\/+$/u, "");
  return `${secure ? "https" : "http"}://${url.host}${path}`;
}
