import { integerInRange } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord } from "./runtime-values";

export const MEMORY_PRESSURE_LEVELS = ["normal", "warning", "critical"] as const;
export type MemoryPressureLevel = (typeof MEMORY_PRESSURE_LEVELS)[number];

export const LOCAL_MODEL_SERVER_STATES = ["running", "absent"] as const;
type LocalModelServerState = (typeof LOCAL_MODEL_SERVER_STATES)[number];

export const LOCAL_MEMORY_LIMITS = {
  models: 32,
  modelName: 200,
} as const;

export interface LocalModelMemory {
  name: string;
  sizeBytes: number;
  gpuBytes: number;
  expiresAt: string | null;
}

export interface LocalMemorySnapshot {
  totalBytes: number | null;
  availableBytes: number | null;
  usedBytes: number | null;
  usedPercent: number | null;
  pressure: MemoryPressureLevel | null;
  modelServer: LocalModelServerState;
  models: LocalModelMemory[];
  paused: boolean;
  pausedSince: string | null;
  ceilingPercent: number;
  resumePercent: number;
  checkedAt: string;
}

export interface WorkloadSettings {
  ramCeilingPercent: number;
  ramResumePercent: number;
  pauseOnPressure: boolean;
  parallelReplies: number;
}

const RAM_CEILING_PERCENT_MIN = 50;
export const RAM_CEILING_PERCENT_MAX = 95;
const RAM_RESUME_GAP_MIN = 5;
export const PARALLEL_REPLIES_MAX = 4;

export const DEFAULT_WORKLOAD_SETTINGS: WorkloadSettings = {
  ramCeilingPercent: 85,
  ramResumePercent: 75,
  pauseOnPressure: true,
  parallelReplies: 2,
};

export function isWorkloadSettings(value: unknown): value is WorkloadSettings {
  return (
    isDynamicRecord(value) &&
    integerInRange(value.ramCeilingPercent, RAM_CEILING_PERCENT_MIN, RAM_CEILING_PERCENT_MAX) &&
    integerInRange(
      value.ramResumePercent,
      RAM_CEILING_PERCENT_MIN - RAM_RESUME_GAP_MIN * 2,
      value.ramCeilingPercent - RAM_RESUME_GAP_MIN,
    ) &&
    isBoolean(value.pauseOnPressure) &&
    integerInRange(value.parallelReplies, 0, PARALLEL_REPLIES_MAX)
  );
}

export function parseWorkloadSettings(value: unknown): WorkloadSettings {
  if (!isWorkloadSettings(value)) throw new Error("Invalid workload settings.");
  return {
    ramCeilingPercent: value.ramCeilingPercent,
    ramResumePercent: value.ramResumePercent,
    pauseOnPressure: value.pauseOnPressure,
    parallelReplies: value.parallelReplies,
  };
}

export function resumePercentFor(ceilingPercent: number): number {
  return Math.max(RAM_CEILING_PERCENT_MIN - RAM_RESUME_GAP_MIN * 2, ceilingPercent - 10);
}

export interface RamReading {
  usedPercent: number | null;
  pressure: MemoryPressureLevel | null;
  localModelsLoaded: boolean;
}

function pressureHigh(reading: RamReading): boolean {
  if (reading.pressure === "critical") return true;
  return reading.localModelsLoaded && reading.pressure === "warning";
}

export function ramCeilingPaused(paused: boolean, reading: RamReading, settings: WorkloadSettings): boolean {
  if (!settings.pauseOnPressure) return false;
  const usedPercent = reading.localModelsLoaded ? reading.usedPercent : null;
  if (!paused) return (usedPercent !== null && usedPercent >= settings.ramCeilingPercent) || pressureHigh(reading);
  const usedRecovered = usedPercent === null || usedPercent <= settings.ramResumePercent;
  return !(usedRecovered && !pressureHigh(reading));
}

export function usedMemoryPercent(totalBytes: number | null, availableBytes: number | null): number | null {
  if (totalBytes === null || availableBytes === null || totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, Math.round(((totalBytes - availableBytes) / totalBytes) * 100)));
}
