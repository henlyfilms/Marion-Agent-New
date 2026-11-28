import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import type { ExtensionStorageArea } from "../extension-storage";

const TOKEN_KEY = "marion.personal.token.v1";

export interface PersonalStatus {
  paired: boolean;
  ready: boolean;
  serverName: string;
  deviceName: string | null;
}

interface PairingStart {
  pairingId: string;
  code: string;
  expiresAt: number;
}

type PairingState = { state: "pending" | "denied" | "expired" } | { state: "approved"; token: string };

export class PersonalApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export function readToken(): string {
  try {
    return window.localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveToken(token: string): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {}
}

async function personal<T>(
  method: string,
  path: string,
  token: string,
  decode: (value: unknown) => T,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
      credentials: "omit",
    });
  } catch {
    throw new PersonalApiError(0, "unreachable");
  }
  const parsed = await response.json().catch(() => null);
  if (!response.ok)
    throw new PersonalApiError(
      response.status,
      isDynamicRecord(parsed) && isString(parsed.code) ? parsed.code : "request_failed",
    );
  return decode(parsed);
}

function decodeStatus(value: unknown): PersonalStatus {
  if (!isDynamicRecord(value) || !isBoolean(value.paired) || !isBoolean(value.ready))
    throw new PersonalApiError(502, "invalid_status");
  return {
    paired: value.paired,
    ready: value.ready,
    serverName: isString(value.serverName) ? value.serverName : "",
    deviceName: isString(value.deviceName) ? value.deviceName : null,
  };
}

function decodePairingStart(value: unknown): PairingStart {
  if (!isDynamicRecord(value) || !isString(value.pairingId) || !isString(value.code) || !isNumber(value.expiresAt))
    throw new PersonalApiError(502, "invalid_pairing");
  return { pairingId: value.pairingId, code: value.code, expiresAt: value.expiresAt };
}

function decodePairingState(value: unknown): PairingState {
  if (!isDynamicRecord(value)) throw new PersonalApiError(502, "invalid_pairing");
  if (value.state === "approved" && isString(value.token)) return { state: "approved", token: value.token };
  if (value.state === "pending" || value.state === "denied") return { state: value.state };
  return { state: "expired" };
}

function ignoreBody(): void {}

export function readStatus(token: string): Promise<PersonalStatus> {
  return personal("GET", "/personal/status", token, decodeStatus);
}

export function startPairing(deviceName: string): Promise<PairingStart> {
  return personal("POST", "/personal/pair", "", decodePairingStart, { deviceName });
}

export function readPairing(pairingId: string): Promise<PairingState> {
  return personal("GET", `/personal/pair/${encodeURIComponent(pairingId)}`, "", decodePairingState);
}

export function forgetDevice(token: string): Promise<void> {
  return personal("POST", "/personal/forget", token, ignoreBody, {});
}

export function phoneDeviceName() {
  const agent = navigator.userAgent;
  if (/iPad/iu.test(agent)) return "iPad";
  if (/iPhone/iu.test(agent)) return "iPhone";
  if (/Android/iu.test(agent)) return "Android phone";
  return "Browser";
}

export const localStorageArea: ExtensionStorageArea = {
  async get(keys) {
    const result: { [key: string]: unknown } = {};
    const wanted = keys === null ? Object.keys(window.localStorage) : Array.isArray(keys) ? keys : [keys];
    for (const key of wanted) {
      try {
        const text = window.localStorage.getItem(key);
        if (text !== null) result[key] = JSON.parse(text);
      } catch {}
    }
    return result;
  },
  async set(items) {
    for (const [key, value] of Object.entries(items)) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {}
    }
  },
  async remove(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      try {
        window.localStorage.removeItem(key);
      } catch {}
    }
  },
};
