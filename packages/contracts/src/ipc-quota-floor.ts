import { isDynamicRecord } from "./runtime-values";

const GEMINI_RESERVE_MAX_PERCENT = 50;
const GEMINI_RESERVE_DEFAULT_PERCENT = 15;

const GEMINI_RESERVE_CHOICES = [0, 5, 10, 15, 20, 25, 30, 40, 50] as const;

export interface GeminiReserveSetting {
  percent: number;
}

export const DEFAULT_GEMINI_RESERVE: GeminiReserveSetting = { percent: GEMINI_RESERVE_DEFAULT_PERCENT };

export function isGeminiReservePercent(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= GEMINI_RESERVE_MAX_PERCENT;
}

export function geminiReserveChoices(saved: number | null): number[] {
  const choices = new Set<number>(GEMINI_RESERVE_CHOICES);
  if (saved !== null && isGeminiReservePercent(saved)) choices.add(saved);
  return [...choices].sort((left, right) => left - right);
}

export function decodeGeminiReserveSetting(value: unknown): GeminiReserveSetting {
  if (!isDynamicRecord(value) || !isGeminiReservePercent(value.percent)) throw new Error("Invalid Gemini reserve.");
  return { percent: value.percent };
}

export interface GeminiBatchKeyStatus {
  saved: boolean;
}

const GEMINI_BATCH_KEY_MAX_LENGTH = 512;

export function isGeminiBatchKeyInput(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= GEMINI_BATCH_KEY_MAX_LENGTH &&
      !/\s/u.test(value.trim()))
  );
}

export function decodeGeminiBatchKeyStatus(value: unknown): GeminiBatchKeyStatus {
  if (!isDynamicRecord(value) || typeof value.saved !== "boolean") throw new Error("Invalid Gemini batch key status.");
  return { saved: value.saved };
}

export const QUOTA_FLOOR_STATE_FILE = "quota-floor.json";
export const QUOTA_FLOOR_FILE_ENV = "MARION_QUOTA_FLOOR_FILE";
export const GEMINI_BATCH_KEY_ENV = "MARION_GEMINI_BATCH_API_KEY";
