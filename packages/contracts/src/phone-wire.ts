import { ATTACHMENT_LIMITS } from "./input-limits";
import type { AgentEvent } from "./ipc-agent-events";
import { IPC_ENDPOINTS } from "./ipc-endpoints";
import { isDynamicRecord } from "./runtime-values";

export function phoneScopedAgentEvent(serverId: string, event: AgentEvent): { channel: string; args: unknown[] } {
  return { channel: IPC_ENDPOINTS.agent.scopedEvent.channel, args: [{ serverId, event }] };
}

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

export function isPhoneValue(value: unknown): value is PhoneValue {
  if (value === null || typeof value === "object") {
    if (value === null || value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof Date)
      return true;
    return Object.values(value).every(isPhoneValue);
  }
  return typeof value !== "function" && typeof value !== "symbol" && typeof value !== "bigint";
}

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
  seq: number;
  channel: string;
  args: readonly PhoneValue[];
}

export interface PhoneResumeMessage {
  t: "resume";
  epoch: string | null;
  seq: number;
  agents: readonly string[];
}

interface PhoneResumedMessage {
  t: "resumed";
  epoch: string;
  seq: number;
  full: boolean;
}

interface PhoneSyncedMessage {
  t: "synced";
}

interface PhoneLogMessage {
  t: "log";
  text: string;
}

export type PhoneClientMessage = PhoneCallMessage | PhoneResumeMessage | PhoneLogMessage;

export type PhoneServerMessage = PhoneResultMessage | PhoneEventMessage | PhoneResumedMessage | PhoneSyncedMessage;

export const PHONE_SOCKET_PATH = "/__marion/socket";

export const PHONE_UPLOAD_PATH = "/__marion/upload";
export const PHONE_UPLOAD_TIMEOUT_MS = 300_000;
export const PHONE_MESSAGE_LIMIT = 8 * 1024 * 1024;
export const PHONE_UPLOAD_LIMIT = ATTACHMENT_LIMITS.totalBytes + PHONE_MESSAGE_LIMIT + 1;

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

function reservedKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function toWire(value: unknown, parts?: Uint8Array<ArrayBuffer>[]): WireValue {
  if (value === undefined) return { [UNDEFINED_TAG]: 1 };
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object") return null;
  if (value instanceof ArrayBuffer || value instanceof Uint8Array) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
    if (!parts) return { [BYTES_TAG]: bytesToBase64(bytes) };
    parts.push(
      bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : bytes.slice(),
    );
    return { [BYTES_TAG]: bytes.byteLength };
  }
  if (value instanceof Date) return { [DATE_TAG]: value.getTime() };
  if (Array.isArray(value)) return value.map((item) => toWire(item, parts));
  const result: { [key: string]: WireValue } = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined && !reservedKey(key)) result[key] = toWire(entry, parts);
  }
  return result;
}

interface UploadCursor {
  binary: boolean;
  data: Uint8Array;
  offset: number;
}

function fromWire(value: unknown, upload?: UploadCursor): PhoneValue {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string")
    return value;
  if (Array.isArray(value)) return value.map((item) => fromWire(item, upload));
  if (!isDynamicRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const tagged = value[keys[0] ?? ""];
    if (keys[0] === UNDEFINED_TAG) return undefined;
    if (keys[0] === BYTES_TAG) {
      if (!upload && typeof tagged === "string") return base64ToBytes(tagged);
      if (
        !upload ||
        typeof tagged !== "number" ||
        !Number.isSafeInteger(tagged) ||
        tagged < 0 ||
        tagged > upload.data.byteLength - upload.offset
      )
        throw new RangeError("Invalid phone binary length.");
      upload.binary = true;
      const start = upload.offset;
      upload.offset += tagged;
      return upload.data.subarray(start, upload.offset);
    }
    if (keys[0] === DATE_TAG && typeof tagged === "number") return new Date(tagged);
  }
  const result: { [key: string]: PhoneValue } = {};
  for (const key of keys) {
    if (reservedKey(key)) throw new Error("Invalid phone object key.");
    result[key] = fromWire(value[key], upload);
  }
  return result;
}

function parseWire(text: string, upload?: UploadCursor): PhoneValue {
  try {
    return fromWire(JSON.parse(text), upload);
  } catch {
    return null;
  }
}

function isPhoneRecord(value: PhoneValue): value is { readonly [key: string]: PhoneValue } {
  return isDynamicRecord(value) && !(value instanceof Uint8Array) && !(value instanceof Date);
}

export function encodePhoneMessage(message: PhoneClientMessage | PhoneServerMessage): string {
  return JSON.stringify(toWire(message));
}

export function encodePhoneCall(message: PhoneCallMessage): string | Blob | null {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const header = JSON.stringify(toWire(message, parts));
  if (
    new TextEncoder().encode(header).length > PHONE_MESSAGE_LIMIT ||
    parts.reduce((sum, bytes) => sum + bytes.byteLength, 0) > ATTACHMENT_LIMITS.totalBytes
  )
    return null;
  return parts.length === 0 ? header : new Blob([header, "\n", ...parts], { type: "application/octet-stream" });
}

export function decodePhoneUpload(data: Uint8Array): PhoneCallMessage | null {
  const end = data.subarray(0, PHONE_MESSAGE_LIMIT + 1).indexOf(10);
  if (end < 1 || data.byteLength - end - 1 > ATTACHMENT_LIMITS.totalBytes) return null;
  const cursor = { data, offset: end + 1, binary: false };
  const message = parseWire(new TextDecoder().decode(data.subarray(0, end)), cursor);
  if (!cursor.binary || cursor.offset !== data.byteLength || !isPhoneRecord(message)) return null;
  if (Object.keys(message).some((key) => !["t", "id", "channel", "payload"].includes(key))) return null;
  return phoneCall(message);
}

export function encodePhoneResult(
  id: number,
  outcome: { value: unknown } | { error: unknown; redactText: (value: string) => string },
): string {
  if ("value" in outcome)
    return JSON.stringify(toWire({ t: "result", id, ok: true, value: outcome.value, error: null }));
  const error = outcome.error;
  const { redactText } = outcome;
  const shape = {
    name: error instanceof Error ? redactText(error.name) : "Error",
    message: redactText(error instanceof Error ? error.message : String(error)),
  };
  return JSON.stringify(toWire({ t: "result", id, ok: false, value: null, error: shape }));
}

export function encodePhoneEvent(seq: number, channel: string, args: readonly unknown[]): string {
  return JSON.stringify(toWire({ t: "event", seq, channel, args }));
}

const RESUME_AGENT_LIMIT = 16;

function isSequence(value: PhoneValue): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function decodePhoneClientMessage(text: string): PhoneClientMessage | null {
  const value = parseWire(text);
  if (!isPhoneRecord(value)) return null;
  if (value.t === "resume") {
    const { epoch, seq, agents } = value;
    if ((epoch !== null && typeof epoch !== "string") || !isSequence(seq) || !Array.isArray(agents)) return null;
    const ids = agents.filter((agent): agent is string => typeof agent === "string" && agent.length <= 200);
    return { t: "resume", epoch, seq, agents: ids.slice(0, RESUME_AGENT_LIMIT) };
  }
  if (value.t === "log") return typeof value.text === "string" ? { t: "log", text: value.text.slice(0, 600) } : null;
  return phoneCall(value);
}

function phoneCall(value: { readonly [key: string]: PhoneValue }): PhoneCallMessage | null {
  if (value.t !== "call") return null;
  const { id, channel, payload } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || typeof channel !== "string") return null;
  return { t: "call", id, channel, payload };
}

export function decodePhoneServerMessage(text: string): PhoneServerMessage | null {
  const value = parseWire(text);
  if (!isPhoneRecord(value)) return null;
  if (value.t === "event") {
    const { seq, channel, args } = value;
    if (!isSequence(seq) || typeof channel !== "string" || !Array.isArray(args)) return null;
    return { t: "event", seq, channel, args };
  }
  if (value.t === "resumed") {
    const { epoch, seq, full } = value;
    if (typeof epoch !== "string" || !isSequence(seq) || typeof full !== "boolean") return null;
    return { t: "resumed", epoch, seq, full };
  }
  if (value.t === "synced") return { t: "synced" };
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
