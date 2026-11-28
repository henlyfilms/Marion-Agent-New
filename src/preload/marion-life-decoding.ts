import {
  CONNECTIVITY_NOTICE_KINDS,
  type ConnectivityNotice,
  type MarionLifeOutboxStatus,
  type MarionLifeState,
  type MarionLifeTestResult,
} from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";

const TEXT_LIMIT = 500;

function count(value: unknown): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 0) throw new Error("Invalid Marion Life count.");
  return value;
}

function text(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value) || value.length > TEXT_LIMIT) throw new Error("Invalid Marion Life text.");
  return value;
}

function time(value: unknown): number | null {
  if (value === null) return null;
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) throw new Error("Invalid Marion Life time.");
  return value;
}

function flag(value: unknown): boolean {
  if (!isBoolean(value)) throw new Error("Invalid Marion Life flag.");
  return value;
}

function decodeOutbox(value: unknown): MarionLifeOutboxStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid Marion Life outbox.");
  return {
    pendingSessions: count(value.pendingSessions),
    sentSessions: count(value.sentSessions),
    pendingDeleted: count(value.pendingDeleted),
    sentDeleted: count(value.sentDeleted),
    lastError: text(value.lastError),
    lastSentAt: time(value.lastSentAt),
  };
}

export function decodeMarionLifeState(value: unknown): MarionLifeState {
  if (!isDynamicRecord(value)) throw new Error("Invalid Marion Life state.");
  const endpoint = text(value.endpoint);
  if (endpoint === null || !endpoint.startsWith("https://")) throw new Error("Invalid Marion Life address.");
  return {
    hasKey: flag(value.hasKey),
    enabled: flag(value.enabled),
    outboxEnabled: flag(value.outboxEnabled),
    heartbeatEnabled: flag(value.heartbeatEnabled),
    heartbeatAvailable: flag(value.heartbeatAvailable),
    endpoint,
    outbox: decodeOutbox(value.outbox),
  };
}

export function decodeMarionLifeTestResult(value: unknown): MarionLifeTestResult {
  if (!isDynamicRecord(value)) throw new Error("Invalid Marion Life test result.");
  return { ok: flag(value.ok), toolCount: count(value.toolCount), error: text(value.error) };
}

export function decodeConnectivityNotice(value: unknown): ConnectivityNotice {
  if (!isDynamicRecord(value) || !isOneOf(CONNECTIVITY_NOTICE_KINDS, value.kind)) throw new Error("Invalid notice.");
  const outageId = text(value.outageId);
  const at = time(value.at);
  if (outageId === null || outageId.length > 100 || at === null) throw new Error("Invalid notice.");
  return { kind: value.kind, outageId, at, downForMs: time(value.downForMs) };
}
