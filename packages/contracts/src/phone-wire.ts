import { isDynamicRecord } from "./runtime-values";

export type PhoneValue =
  | null
  | undefined
  | boolean
  | number
  | string
  | Uint8Array
  | Date
  | readonly PhoneValue[]
  | { readonly [key: string]: PhoneValue };

type WireValue = null | boolean | number | string | WireValue[] | { [key: string]: WireValue };

export interface PhoneCallMessage {
  t: "call";
  id: number;
  channel: string;
  payload: PhoneValue;
}

interface PhoneResultMessage {
  t: "result";
  id: number;
  ok: boolean;
  value: PhoneValue;
  error: { name: string; message: string } | null;
}

interface PhoneEventMessage {
  t: "event";
  channel: string;
  args: readonly PhoneValue[];
}

export type PhoneServerMessage = PhoneResultMessage | PhoneEventMessage;

export const PHONE_SOCKET_PATH = "/__marion/socket";

export const PHONE_RESOURCE_PREFIX = "/__marion/resource/";

export const PHONE_RESOURCE_SCHEMES = [
  "marion-attachment",
  "marion-visual",
  "marion-avatar",
  "marion-server-logo",
] as const;

const BYTES_TAG = "$marionBytes";
const DATE_TAG = "$marionDate";
const UNDEFINED_TAG = "$marionUndefined";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toWire(value: unknown): WireValue {
  if (value === undefined) return { [UNDEFINED_TAG]: 1 };
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object") return null;
  if (value instanceof Uint8Array) return { [BYTES_TAG]: bytesToBase64(value) };
  if (value instanceof ArrayBuffer) return { [BYTES_TAG]: bytesToBase64(new Uint8Array(value)) };
  if (value instanceof Date) return { [DATE_TAG]: value.getTime() };
  if (Array.isArray(value)) return value.map(toWire);
  const result: { [key: string]: WireValue } = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = toWire(entry);
  }
  return result;
}

function fromWire(value: unknown): PhoneValue {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string")
    return value;
  if (Array.isArray(value)) return value.map(fromWire);
  if (!isDynamicRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const tagged = value[keys[0] ?? ""];
    if (keys[0] === UNDEFINED_TAG) return undefined;
    if (keys[0] === BYTES_TAG && typeof tagged === "string") return base64ToBytes(tagged);
    if (keys[0] === DATE_TAG && typeof tagged === "number") return new Date(tagged);
  }
  const result: { [key: string]: PhoneValue } = {};
  for (const key of keys) result[key] = fromWire(value[key]);
  return result;
}

function parseWire(text: string): PhoneValue {
  try {
    return fromWire(JSON.parse(text));
  } catch {
    return null;
  }
}

function isPhoneRecord(value: PhoneValue): value is { readonly [key: string]: PhoneValue } {
  return isDynamicRecord(value) && !(value instanceof Uint8Array) && !(value instanceof Date);
}

export function encodePhoneMessage(message: PhoneCallMessage | PhoneServerMessage): string {
  return JSON.stringify(toWire(message));
}

export function encodePhoneResult(id: number, outcome: { value: unknown } | { error: unknown }): string {
  if ("value" in outcome)
    return JSON.stringify(toWire({ t: "result", id, ok: true, value: outcome.value, error: null }));
  const error = outcome.error;
  const shape =
    error instanceof Error ? { name: error.name, message: error.message } : { name: "Error", message: String(error) };
  return JSON.stringify(toWire({ t: "result", id, ok: false, value: null, error: shape }));
}

export function encodePhoneEvent(channel: string, args: readonly unknown[]): string {
  return JSON.stringify(toWire({ t: "event", channel, args }));
}

export function decodePhoneCall(text: string): PhoneCallMessage | null {
  const value = parseWire(text);
  if (!isPhoneRecord(value) || value.t !== "call") return null;
  const { id, channel, payload } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || typeof channel !== "string") return null;
  return { t: "call", id, channel, payload };
}

export function decodePhoneServerMessage(text: string): PhoneServerMessage | null {
  const value = parseWire(text);
  if (!isPhoneRecord(value)) return null;
  if (value.t === "event") {
    const { channel, args } = value;
    if (typeof channel !== "string" || !Array.isArray(args)) return null;
    return { t: "event", channel, args };
  }
  if (value.t !== "result" || typeof value.id !== "number" || typeof value.ok !== "boolean") return null;
  const error = value.error;
  const shape =
    isPhoneRecord(error) && typeof error.name === "string" && typeof error.message === "string"
      ? { name: error.name, message: error.message }
      : null;
  return { t: "result", id: value.id, ok: value.ok, value: value.value, error: shape };
}

export function phoneResourcePath(url: string): string | null {
  const match = /^([a-z-]+):\/\/(.*)$/u.exec(url);
  if (!match) return null;
  const [, scheme, rest] = match;
  if (!PHONE_RESOURCE_SCHEMES.some((known) => known === scheme)) return null;
  return `${PHONE_RESOURCE_PREFIX}${scheme}/${rest}`;
}

export function phoneResourceUrl(pathWithQuery: string): string | null {
  if (!pathWithQuery.startsWith(PHONE_RESOURCE_PREFIX)) return null;
  const rest = pathWithQuery.slice(PHONE_RESOURCE_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const scheme = rest.slice(0, slash);
  if (!PHONE_RESOURCE_SCHEMES.some((known) => known === scheme)) return null;
  return `${scheme}://${rest.slice(slash + 1)}`;
}
