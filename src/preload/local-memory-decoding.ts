import {
  isWorkloadSettings,
  LOCAL_MEMORY_LIMITS,
  LOCAL_MODEL_SERVER_STATES,
  type LocalMemorySnapshot,
  type LocalModelMemory,
  MEMORY_PRESSURE_LEVELS,
  PAUSED_WORK,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

const DATE_LIMIT = 64;

function invalid(): never {
  throw new Error("Invalid memory data.");
}

function bytes(value: unknown): number {
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) invalid();
  return value;
}

function nullableBytes(value: unknown): number | null {
  return value === null ? null : bytes(value);
}

function nullablePercent(value: unknown): number | null {
  if (value === null) return null;
  if (!isNumber(value) || !Number.isFinite(value) || value < 0 || value > 100) invalid();
  return value;
}

function percent(value: unknown): number {
  const decoded = nullablePercent(value);
  if (decoded === null) invalid();
  return decoded;
}

function date(value: unknown): string {
  if (!isString(value) || value.length > DATE_LIMIT) invalid();
  return value;
}

function nullableDate(value: unknown): string | null {
  return value === null ? null : date(value);
}

function decodeModel(value: unknown): LocalModelMemory {
  if (!isDynamicRecord(value) || !isString(value.name) || value.name.length > LOCAL_MEMORY_LIMITS.modelName) invalid();
  if (!isBoolean(value.usedHere)) invalid();
  return {
    name: value.name,
    sizeBytes: bytes(value.sizeBytes),
    gpuBytes: bytes(value.gpuBytes),
    expiresAt: nullableDate(value.expiresAt),
    usedHere: value.usedHere,
  };
}

export function decodeLocalMemorySnapshot(value: unknown): LocalMemorySnapshot {
  if (!isDynamicRecord(value)) invalid();
  if (!Array.isArray(value.models) || value.models.length > LOCAL_MEMORY_LIMITS.models) invalid();
  if (value.pressure !== null && !isOneOf(MEMORY_PRESSURE_LEVELS, value.pressure)) invalid();
  if (!isOneOf(LOCAL_MODEL_SERVER_STATES, value.modelServer) || !isBoolean(value.workWaiting)) invalid();
  if (value.pausedWork !== null && !isOneOf(PAUSED_WORK, value.pausedWork)) invalid();
  return {
    totalBytes: nullableBytes(value.totalBytes),
    availableBytes: nullableBytes(value.availableBytes),
    usedBytes: nullableBytes(value.usedBytes),
    usedPercent: nullablePercent(value.usedPercent),
    pressure: value.pressure,
    modelServer: value.modelServer,
    models: value.models.map(decodeModel),
    pausedWork: value.pausedWork,
    workWaiting: value.workWaiting,
    pausedSince: nullableDate(value.pausedSince),
    ceilingPercent: percent(value.ceilingPercent),
    resumePercent: percent(value.resumePercent),
    checkedAt: date(value.checkedAt),
  };
}

export function decodeWorkloadSettings(value: unknown): WorkloadSettings {
  if (!isWorkloadSettings(value)) invalid();
  return {
    ramCeilingPercent: value.ramCeilingPercent,
    ramResumePercent: value.ramResumePercent,
    pauseOnPressure: value.pauseOnPressure,
    parallelReplies: value.parallelReplies,
  };
}
