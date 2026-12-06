import {
  MARION_STATS_LIMITS,
  MARION_STATS_RANGES,
  type MarionStatsInput,
  parseWorkloadSettings,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import { isObject, requireString } from "./validation";

export function parseMarionStatsInput(value: unknown): MarionStatsInput {
  if (!isObject(value)) throw new Error("The stats request is required.");
  if (!isOneOf(MARION_STATS_RANGES, value.range)) throw new Error("The stats range is invalid.");
  return { range: value.range, timeZone: requireString(value.timeZone, "timeZone", MARION_STATS_LIMITS.timeZone) };
}

export function parseWorkloadSettingsInput(value: unknown): WorkloadSettings {
  if (!isObject(value)) throw new Error("The workload settings are required.");
  return parseWorkloadSettings(value);
}
