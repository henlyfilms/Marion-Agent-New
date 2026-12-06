import {
  MARION_STATS_LIMITS,
  MARION_STATS_RANGES,
  MARION_STATS_WRAPPED_LIMITS,
  type MarionStatsAgentInput,
  type MarionStatsInput,
  type MarionStatsWrappedInput,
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

const STATS_KEY_LIMIT = 260;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

export function parseMarionStatsAgentInput(value: unknown): MarionStatsAgentInput {
  const input = parseMarionStatsInput(value);
  if (!isObject(value)) throw new Error("The stats request is required.");
  return { ...input, key: requireString(value.key, "key", STATS_KEY_LIMIT) };
}

function statsDate(value: unknown, field: string): string {
  const date = requireString(value, field, 10);
  const at = DATE_PATTERN.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date)
    throw new Error(`The stats ${field} date is invalid.`);
  return date;
}

export function parseMarionStatsWrappedInput(value: unknown): MarionStatsWrappedInput {
  if (!isObject(value)) throw new Error("The stats request is required.");
  const from = statsDate(value.from, "from");
  const to = statsDate(value.to, "to");
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (span < 1 || span > MARION_STATS_WRAPPED_LIMITS.days) throw new Error("The stats date range is invalid.");
  return { from, to, timeZone: requireString(value.timeZone, "timeZone", MARION_STATS_LIMITS.timeZone) };
}

export function parseWorkloadSettingsInput(value: unknown): WorkloadSettings {
  if (!isObject(value)) throw new Error("The workload settings are required.");
  return parseWorkloadSettings(value);
}
