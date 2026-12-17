import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import {
  createOverrideRateTable,
  parseRateTable,
  type RateTable,
  readUsageModelAliases,
  readUsagePriceOverrides,
  resolveModelAliases,
} from "@marion/contracts/usage-pricing";

export const MARION_CODE_RATES_FILE = "usage-model-rates.json";
export const MARION_CODE_SETTINGS_FILE = "settings.json";
const RECHECK_MS = 5_000;

export interface UsagePriceSources {
  readonly rates: RateTable;
  readonly overrides: RateTable;
  readonly aliases: ReadonlyMap<string, string>;
  readonly ratesFetchedAt: string | null;
}

export const NO_USAGE_PRICE_SOURCES: UsagePriceSources = {
  rates: new Map(),
  overrides: new Map(),
  aliases: new Map(),
  ratesFetchedAt: null,
};

export function marionCodeUsageDirectory(userDataPath: string): string {
  return join(userDataPath, "marion-code", "userdata");
}

interface FileStamp {
  readonly size: number;
  readonly mtimeMs: number;
}

function stampOf(path: string): FileStamp | null {
  try {
    const stat = statSync(path);
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  return a === b || (a !== null && b !== null && a.size === b.size && a.mtimeMs === b.mtimeMs);
}

function readRecord(path: string): DynamicRecord | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return isDynamicRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export class UsagePriceCatalog {
  readonly #directory: string | null;
  readonly #now: () => number;
  #checkedAt = Number.NEGATIVE_INFINITY;
  #ratesStamp: FileStamp | null = null;
  #settingsStamp: FileStamp | null = null;
  #sources: UsagePriceSources = NO_USAGE_PRICE_SOURCES;

  constructor(directory: string | null, now: () => number = Date.now) {
    this.#directory = directory;
    this.#now = now;
  }

  sources(): UsagePriceSources {
    const directory = this.#directory;
    if (directory === null) return this.#sources;
    const now = this.#now();
    if (now - this.#checkedAt < RECHECK_MS) return this.#sources;
    this.#checkedAt = now;
    const ratesPath = join(directory, MARION_CODE_RATES_FILE);
    const settingsPath = join(directory, MARION_CODE_SETTINGS_FILE);
    const ratesStamp = stampOf(ratesPath);
    const settingsStamp = stampOf(settingsPath);
    let { rates, overrides, aliases, ratesFetchedAt } = this.#sources;
    if (!sameStamp(ratesStamp, this.#ratesStamp)) {
      const saved = ratesStamp ? readRecord(ratesPath) : null;
      const parsed = parseRateTable(saved?.document ?? null);
      rates = parsed;
      ratesFetchedAt =
        parsed.size > 0 && typeof saved?.fetchedAtMs === "number" && Number.isFinite(saved.fetchedAtMs)
          ? new Date(saved.fetchedAtMs).toISOString()
          : null;
      this.#ratesStamp = ratesStamp;
    }
    if (!sameStamp(settingsStamp, this.#settingsStamp)) {
      const settings = settingsStamp ? readRecord(settingsPath) : null;
      overrides = createOverrideRateTable(readUsagePriceOverrides(settings?.usagePriceOverrides));
      aliases = resolveModelAliases(readUsageModelAliases(settings?.usageModelAliases));
      this.#settingsStamp = settingsStamp;
    }
    this.#sources = { rates, overrides, aliases, ratesFetchedAt };
    return this.#sources;
  }
}
