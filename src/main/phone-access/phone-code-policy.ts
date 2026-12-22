import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { phoneCodeActionAllowed } from "./phone-code-actions";

const TARGET_LIMIT = 8_192;
const ENCODED_SEPARATOR = /%(?:2f|5c|2e|00)/iu;
const BACKSLASH = 92;
const DELETE = 127;
const SPACE = 32;

function hasUnsafeCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= SPACE || code === DELETE || code === BACKSLASH) return true;
  }
  return false;
}

const API_PATHS = new Set(["/ws", "/api/auth/session", "/api/auth/websocket-ticket", "/.well-known/t3/environment"]);

const API_PREFIXES = ["/api/assets/", "/api/attachments/upload/"] as const;

const SERVER_ONLY_ROOTS = ["/api", "/ws", "/oauth", "/mcp", "/.well-known"] as const;

const READ_METHODS = new Set(["GET", "HEAD"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface PhoneCodeTarget {
  readonly path: string;
  readonly target: string;
}

export function phoneCodeTarget(raw: string | undefined): PhoneCodeTarget | null {
  if (raw === undefined || raw.length === 0 || raw.length > TARGET_LIMIT) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (hasUnsafeCharacter(raw)) return null;
  const queryAt = raw.search(/[?#]/u);
  const path = queryAt === -1 ? raw : raw.slice(0, queryAt);
  if (raw.includes("#")) return null;
  if (ENCODED_SEPARATOR.test(path)) return null;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (decoded.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return { path, target: raw };
}

function comparablePath(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  const segments: string[] = [];
  for (const segment of decoded.replaceAll("\\", "/").toLowerCase().split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function isServerOnlyPath(path: string): boolean {
  return SERVER_ONLY_ROOTS.some((root) => path === root || path.startsWith(`${root}/`));
}

export function phoneCodePathAllowed(method: string, path: string): boolean {
  if (!READ_METHODS.has(method) && !WRITE_METHODS.has(method)) return false;
  const comparable = comparablePath(path);
  if (comparable === null) return false;
  if (API_PATHS.has(path)) return true;
  if (API_PREFIXES.some((prefix) => path.startsWith(prefix) && comparable.startsWith(prefix))) return true;
  return !isServerOnlyPath(comparable) && READ_METHODS.has(method);
}

const CLIENT_MESSAGE_TAGS = new Set(["Request", "Ack", "Interrupt", "Ping", "Eof"]);

const textDecoder = new TextDecoder();

interface PhoneCodeRefusal {
  readonly id: string | number;
  readonly tag: string;
}

type PhoneCodeFrame =
  | { readonly close: true }
  | { readonly close: false; readonly forward: string | null; readonly refused: readonly PhoneCodeRefusal[] };

const CLOSE: PhoneCodeFrame = { close: true };

interface DecodedFrame {
  readonly messages: readonly unknown[];
  readonly array: boolean;
}

function decodeFrame(data: string | Uint8Array): DecodedFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof data === "string" ? data : textDecoder.decode(data));
  } catch {
    return null;
  }
  return Array.isArray(parsed) ? { messages: parsed, array: true } : { messages: [parsed], array: false };
}

export function filterPhoneCodeFrame(data: string | Uint8Array, terminal: boolean): PhoneCodeFrame {
  const decoded = decodeFrame(data);
  if (decoded === null) return CLOSE;
  const kept: unknown[] = [];
  const refused: PhoneCodeRefusal[] = [];
  for (const message of decoded.messages) {
    if (!isDynamicRecord(message) || typeof message._tag !== "string" || !CLIENT_MESSAGE_TAGS.has(message._tag))
      return CLOSE;
    if (message._tag !== "Request") {
      kept.push(message);
      continue;
    }
    const tag = Object.hasOwn(message, "tag") ? message.tag : undefined;
    if (typeof tag !== "string") return CLOSE;
    if (phoneCodeActionAllowed(tag, message.payload, terminal)) {
      kept.push(message);
      continue;
    }
    const id = message.id;
    if (message.isNotification === true || (typeof id !== "string" && typeof id !== "number")) return CLOSE;
    refused.push({ id, tag });
  }
  if (kept.length === 0) return { close: false, forward: null, refused };
  return { close: false, forward: JSON.stringify(decoded.array ? kept : kept[0]), refused };
}

export function phoneCodeRefusalFrame(id: string | number, reason: string): string {
  return JSON.stringify({
    _tag: "Exit",
    requestId: id,
    exit: { _tag: "Failure", cause: [{ _tag: "Die", defect: reason }] },
  });
}
