import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const CREDIT_MEDIA_KINDS = ["image", "video"] as const;
export type CreditMediaGenerationKind = (typeof CREDIT_MEDIA_KINDS)[number];
const CREDIT_MEDIA_PRICE_UNITS = ["item", "second"] as const;
type CreditMediaPriceUnit = (typeof CREDIT_MEDIA_PRICE_UNITS)[number];

export const CREDIT_MEDIA_PROMPT_LIMIT = 4_000;
const CREDIT_MEDIA_REFERENCE_LIMIT = 8;
const CREDIT_MEDIA_COUNT_LIMIT = 4;

const MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const SPEC_VALUE = /^[A-Za-z0-9:.]{1,16}$/;

interface CreditMediaPrice {
  resolution: string | null;
  unit: CreditMediaPriceUnit;
  credits: number;
  silentCredits: number | null;
}

export interface CreditMediaModel {
  id: string;
  kind: CreditMediaGenerationKind;
  name: string;
  maker: string;
  variant: string | null;
  aspects: readonly string[];
  defaultAspect: string | null;
  resolutions: readonly string[];
  defaultResolution: string | null;
  durations: readonly number[];
  defaultDuration: number | null;
  frames: 0 | 1 | 2;
  references: number;
  audio: boolean;
  maxCount: number;
  promptRequired: boolean;
  prices: readonly CreditMediaPrice[];
  welcome?: true;
}

export function isCreditMediaModelId(value: unknown): value is string {
  return isString(value) && MODEL_ID.test(value);
}

export function isCreditMediaSpecValue(value: unknown): value is string {
  return isString(value) && SPEC_VALUE.test(value);
}

function isPositiveCredits(value: unknown): value is number {
  return isNumber(value) && Number.isFinite(value) && value > 0;
}

function parsePrice(value: unknown): CreditMediaPrice | null {
  if (!isDynamicRecord(value)) return null;
  const resolution =
    value.resolution === null ? null : isCreditMediaSpecValue(value.resolution) ? value.resolution : undefined;
  if (resolution === undefined || !isOneOf(CREDIT_MEDIA_PRICE_UNITS, value.unit)) return null;
  if (!isPositiveCredits(value.credits)) return null;
  const silentCredits = value.silentCredits ?? null;
  if (silentCredits !== null && !(isPositiveCredits(silentCredits) && silentCredits <= value.credits)) return null;
  return { resolution, unit: value.unit, credits: value.credits, silentCredits };
}

function specList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || !value.every(isCreditMediaSpecValue)) return null;
  return value;
}

function durationList(value: unknown): readonly number[] | null {
  if (!Array.isArray(value)) return null;
  const durations = value.filter((item): item is number => isNumber(item) && Number.isSafeInteger(item) && item > 0);
  return durations.length === value.length ? durations : null;
}

function nullableText(value: unknown, limit: number): string | null | undefined {
  if (value === null) return null;
  return isString(value) && value.length > 0 && value.length <= limit ? value : undefined;
}

function nullableSpec(value: unknown): string | null | undefined {
  if (value === null) return null;
  return isCreditMediaSpecValue(value) ? value : undefined;
}

function boundedInteger(value: unknown, min: number, max: number): number | null {
  return isNumber(value) && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

export function parseCreditMediaModel(value: unknown): CreditMediaModel | null {
  if (!isDynamicRecord(value) || !isCreditMediaModelId(value.id) || !isOneOf(CREDIT_MEDIA_KINDS, value.kind))
    return null;
  if (!isString(value.name) || value.name.length === 0 || value.name.length > 120) return null;
  if (!isString(value.maker) || value.maker.length === 0 || value.maker.length > 80) return null;
  const variant = nullableText(value.variant, 40);
  const aspects = specList(value.aspects);
  const resolutions = specList(value.resolutions);
  const durations = durationList(value.durations);
  const defaultAspect = nullableSpec(value.defaultAspect);
  const defaultResolution = nullableSpec(value.defaultResolution);
  const defaultDuration = value.defaultDuration === null ? null : boundedInteger(value.defaultDuration, 1, 600);
  const frames = boundedInteger(value.frames, 0, 2);
  const references = boundedInteger(value.references, 0, CREDIT_MEDIA_REFERENCE_LIMIT);
  const maxCount = boundedInteger(value.maxCount, 1, CREDIT_MEDIA_COUNT_LIMIT);
  if (variant === undefined || !aspects || !resolutions || !durations) return null;
  if (defaultAspect === undefined || defaultResolution === undefined) return null;
  if (frames === null || references === null || maxCount === null) return null;
  if (value.defaultDuration !== null && defaultDuration === null) return null;
  if (!isBoolean(value.audio) || !isBoolean(value.promptRequired) || !Array.isArray(value.prices)) return null;
  const prices = value.prices.map(parsePrice).filter((price): price is CreditMediaPrice => price !== null);
  if (prices.length === 0 || prices.length !== value.prices.length) return null;
  const model: CreditMediaModel = {
    id: value.id,
    kind: value.kind,
    name: value.name,
    maker: value.maker,
    variant,
    aspects,
    defaultAspect,
    resolutions,
    defaultResolution,
    durations,
    defaultDuration,
    frames: frames === 0 ? 0 : frames === 1 ? 1 : 2,
    references,
    audio: value.audio,
    maxCount,
    promptRequired: value.promptRequired,
    prices,
  };
  if (value.welcome === true) model.welcome = true;
  return model;
}
