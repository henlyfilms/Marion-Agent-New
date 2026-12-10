import { MARION_CODE_STATES, type MarionCodeStatus } from "@marion/contracts/ipc";
import { isDynamicRecord, isOneOf, isString } from "@marion/contracts/runtime-values";

function loopbackUrlOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) throw new Error("Invalid Marion Code address.");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Invalid Marion Code address.");
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new Error("Invalid Marion Code address.");
  }
  return value;
}

export function decodeMarionCodeStatus(value: unknown): MarionCodeStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid Marion Code status.");
  const { state, url, error } = value;
  if (!isOneOf(MARION_CODE_STATES, state)) throw new Error("Invalid Marion Code state.");
  if (error !== null && !isString(error)) throw new Error("Invalid Marion Code error.");
  return {
    state,
    url: loopbackUrlOrNull(url),
    error,
  };
}

export function decodeOptionalFolderPath(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) throw new Error("Invalid folder path.");
  return value;
}
