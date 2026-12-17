import { isDynamicRecord } from "@marion/contracts/runtime-values";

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

const API_PATHS = new Set([
  "/ws",
  "/api/auth/session",
  "/api/auth/websocket-ticket",
  "/api/auth/websocket-ticket/rpc",
  "/api/attachments/upload",
  "/api/environment",
  "/.well-known/t3/environment",
]);

const API_PREFIXES = ["/api/assets/", "/api/fs/read/", "/attachments/"] as const;

const SERVER_ONLY_ROOTS = ["/api", "/ws", "/oauth", "/mcp", "/.well-known"] as const;

const READ_METHODS = new Set(["GET", "HEAD"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const TERMINAL_RPC_TAGS = new Set([
  "terminal.open",
  "terminal.attach",
  "terminal.observe",
  "terminal.write",
  "terminal.resize",
  "terminal.clear",
  "terminal.close",
]);

const MAC_ONLY_RPC_PREFIXES = [
  "shell.",
  "device.",
  "preview.",
  "provider.auth.",
  "provider.install.",
  "provider.mcpSignIn.",
  "provider.chatgpt.",
  "mcpGateway.signIn.",
  "mcpGateway.signOut",
  "sourceControl.signIn",
  "cloud.installRelayClient",
  "peerLinks.pairClient",
  "peerLinks.pairLink",
  "guestShare.create",
  "server.signalProcess",
  "server.updateServer",
  "server.commitDesktopUpdate",
] as const;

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

function isServerOnlyPath(path: string): boolean {
  return SERVER_ONLY_ROOTS.some((root) => path === root || path.startsWith(`${root}/`));
}

export function phoneCodePathAllowed(method: string, path: string): boolean {
  if (!READ_METHODS.has(method) && !WRITE_METHODS.has(method)) return false;
  if (API_PATHS.has(path) || API_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  return !isServerOnlyPath(path) && READ_METHODS.has(method);
}

export function phoneCodeRpcRefused(tag: string, terminal: boolean): boolean {
  if (TERMINAL_RPC_TAGS.has(tag)) return !terminal;
  return MAC_ONLY_RPC_PREFIXES.some((prefix) => tag === prefix || tag.startsWith(prefix));
}

export interface PhoneCodeFrame {
  readonly forward: string | null;
  readonly refused: readonly (string | number)[];
}

function requestTag(message: unknown): { id: string | number; tag: string } | null {
  if (!isDynamicRecord(message) || message._tag !== "Request") return null;
  const { id, tag } = message;
  if (typeof tag !== "string" || (typeof id !== "string" && typeof id !== "number")) return null;
  return { id, tag };
}

export function filterPhoneCodeFrame(text: string, terminal: boolean): PhoneCodeFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { forward: text, refused: [] };
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const refused: (string | number)[] = [];
  const kept = messages.filter((message) => {
    const request = requestTag(message);
    if (request === null || !phoneCodeRpcRefused(request.tag, terminal)) return true;
    refused.push(request.id);
    return false;
  });
  if (refused.length === 0) return { forward: text, refused };
  if (kept.length === 0) return { forward: null, refused };
  return { forward: JSON.stringify(Array.isArray(parsed) ? kept : kept[0]), refused };
}

export function phoneCodeRefusalFrame(id: string | number, reason: string): string {
  return JSON.stringify({
    _tag: "Exit",
    requestId: id,
    exit: { _tag: "Failure", cause: [{ _tag: "Die", defect: reason }] },
  });
}
