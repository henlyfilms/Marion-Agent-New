import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import {
  addRateAliases,
  addRateEntries,
  createOverrideRateTable,
  type ModelRate,
  parseRateTable,
  type RateTable,
  readUsageModelAliases,
  readUsagePriceOverrides,
  resolveModelAliases,
} from "@marion/contracts/usage-pricing";

export const MARION_CODE_RATES_FILE = "usage-model-rates.json";
export const MARION_CODE_SETTINGS_FILE = "settings.json";
const RECHECK_MS = 5_000;
const ENTRIES_PER_STEP = 500;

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

interface SavedRates {
  readonly rates: RateTable;
  readonly fetchedAt: string | null;
}

interface SavedSettings {
  readonly overrides: RateTable;
  readonly aliases: ReadonlyMap<string, string>;
}

function stampOf(path: string): FileStamp | null {
  try {
    const value = statSync(path);
    return { size: value.size, mtimeMs: value.mtimeMs };
  } catch {
    return null;
  }
}

async function stampLater(path: string): Promise<FileStamp | null> {
  try {
    const value = await stat(path);
    return { size: value.size, mtimeMs: value.mtimeMs };
  } catch {
    return null;
  }
}

function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  return a === b || (a !== null && b !== null && a.size === b.size && a.mtimeMs === b.mtimeMs);
}

function recordOf(text: string | null): DynamicRecord | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return isDynamicRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function readTextLater(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

function fetchedAt(saved: DynamicRecord | null, rates: RateTable): string | null {
  return rates.size > 0 && typeof saved?.fetchedAtMs === "number" && Number.isFinite(saved.fetchedAtMs)
    ? new Date(saved.fetchedAtMs).toISOString()
    : null;
}

function settingsOf(text: string | null): SavedSettings {
  const settings = recordOf(text);
  return {
    overrides: createOverrideRateTable(readUsagePriceOverrides(settings?.usagePriceOverrides)),
    aliases: resolveModelAliases(readUsageModelAliases(settings?.usageModelAliases)),
  };
}

const nextStep = () => new Promise<void>((done) => setImmediate(done));

async function ratesLater(text: string | null): Promise<SavedRates> {
  await nextStep();
  const saved = recordOf(text);
  const document = saved?.document;
  const table = new Map<string, ModelRate>();
  if (isDynamicRecord(document)) {
    const entries = Object.entries(document);
    for (let start = 0; start < entries.length; start += ENTRIES_PER_STEP) {
      await nextStep();
      addRateEntries(table, entries.slice(start, start + ENTRIES_PER_STEP));
    }
    await nextStep();
    addRateAliases(table);
  }
  return { rates: table, fetchedAt: fetchedAt(saved, table) };
}

export class UsagePriceCatalog {
  readonly #directory: string | null;
  readonly #now: () => number;
  #checkedAt = Number.NEGATIVE_INFINITY;
  #ratesStamp: FileStamp | null = null;
  #settingsStamp: FileStamp | null = null;
  #sources: UsagePriceSources = NO_USAGE_PRICE_SOURCES;
  #refreshing: Promise<void> | null = null;

  constructor(directory: string | null, now: () => number = Date.now) {
    this.#directory = directory;
    this.#now = now;
  }

  sources(): UsagePriceSources {
    const directory = this.#directory;
    if (directory === null) return this.#sources;
    const now = this.#now();
    if (now - this.#checkedAt >= RECHECK_MS && this.#refreshing === null) {
      this.#checkedAt = now;
      this.#refreshing = this.#refresh(directory).finally(() => {
        this.#refreshing = null;
      });
    }
    return this.#sources;
  }

  readNow(): UsagePriceSources {
    const directory = this.#directory;
    if (directory === null) return this.#sources;
    const ratesPath = join(directory, MARION_CODE_RATES_FILE);
    const settingsPath = join(directory, MARION_CODE_SETTINGS_FILE);
    const ratesStamp = stampOf(ratesPath);
    const settingsStamp = stampOf(settingsPath);
    let { rates, overrides, aliases, ratesFetchedAt } = this.#sources;
    if (!sameStamp(ratesStamp, this.#ratesStamp)) {
      const saved = recordOf(ratesStamp ? readText(ratesPath) : null);
      rates = parseRateTable(saved?.document ?? null);
      ratesFetchedAt = fetchedAt(saved, rates);
      this.#ratesStamp = ratesStamp;
    }
    if (!sameStamp(settingsStamp, this.#settingsStamp)) {
      ({ overrides, aliases } = settingsOf(settingsStamp ? readText(settingsPath) : null));
      this.#settingsStamp = settingsStamp;
    }
    this.#checkedAt = this.#now();
    this.#sources = { rates, overrides, aliases, ratesFetchedAt };
    return this.#sources;
  }

  async #refresh(directory: string): Promise<void> {
    const ratesPath = join(directory, MARION_CODE_RATES_FILE);
    const settingsPath = join(directory, MARION_CODE_SETTINGS_FILE);
    const [ratesStamp, settingsStamp] = await Promise.all([stampLater(ratesPath), stampLater(settingsPath)]);
    const ratesChanged = !sameStamp(ratesStamp, this.#ratesStamp);
    const settingsChanged = !sameStamp(settingsStamp, this.#settingsStamp);
    if (!ratesChanged && !settingsChanged) return;
    const [ratesText, settingsText] = await Promise.all([
      ratesChanged && ratesStamp ? readTextLater(ratesPath) : Promise.resolve(null),
      settingsChanged && settingsStamp ? readTextLater(settingsPath) : Promise.resolve(null),
    ]);
    const saved = ratesChanged ? await ratesLater(ratesText) : null;
    const settings = settingsChanged ? settingsOf(settingsText) : null;
    const current = this.#sources;
    this.#sources = {
      rates: saved?.rates ?? current.rates,
      ratesFetchedAt: saved ? saved.fetchedAt : current.ratesFetchedAt,
      overrides: settings?.overrides ?? current.overrides,
      aliases: settings?.aliases ?? current.aliases,
    };
    if (ratesChanged) this.#ratesStamp = ratesStamp;
    if (settingsChanged) this.#settingsStamp = settingsStamp;
  }
}
