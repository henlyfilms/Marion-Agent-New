import { integerInRange } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord } from "./runtime-values";

export const MEMORY_PRESSURE_LEVELS = ["normal", "warning", "critical"] as const;
export type MemoryPressureLevel = (typeof MEMORY_PRESSURE_LEVELS)[number];

export type MemoryWorkload = "cloud" | "local";

export const PAUSED_WORK = ["local", "all"] as const;
export type PausedWork = (typeof PAUSED_WORK)[number];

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
  usedHere: boolean;
}

export interface LocalMemorySnapshot {
  totalBytes: number | null;
  availableBytes: number | null;
  usedBytes: number | null;
  usedPercent: number | null;
  pressure: MemoryPressureLevel | null;
  modelServer: LocalModelServerState;
  models: LocalModelMemory[];
  pausedWork: PausedWork | null;
  workWaiting: boolean;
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

export function heldWork(
  held: PausedWork | null,
  reading: RamReading,
  settings: Pick<WorkloadSettings, "ramCeilingPercent" | "ramResumePercent" | "pauseOnPressure">,
): PausedWork | null {
  if (!settings.pauseOnPressure) return null;
  if (reading.pressure === "critical") return "all";
  if (reading.localModelsLoaded && reading.pressure === "warning") return "local";
  if (reading.usedPercent === null) return null;
  if (reading.usedPercent >= settings.ramCeilingPercent) return "local";
  const recovering = held !== null && reading.localModelsLoaded && reading.usedPercent > settings.ramResumePercent;
  return recovering ? "local" : null;
}

export function holdsWorkload(paused: PausedWork | null, workload: MemoryWorkload): boolean {
  return paused === "all" || (paused === "local" && workload === "local");
}

export function usedMemoryPercent(totalBytes: number | null, availableBytes: number | null): number | null {
  if (totalBytes === null || availableBytes === null || totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, Math.round(((totalBytes - availableBytes) / totalBytes) * 100)));
}
