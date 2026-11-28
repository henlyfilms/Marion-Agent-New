import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "../preference-file";
import { MARION_IMPORT_SOURCE, type MarionLedgerEntries, type MarionLedgerEntry } from "./import-plan";

export const MARION_IMPORT_LEDGER_FILE = "marion-import-ledger-v1.json";

const KEY_LIMIT = 200;
const HASH_PATTERN = /^[0-9a-f]{64}$|^$/u;

interface MarionImportLedgerFile {
  entries: Record<string, MarionLedgerEntry>;
}

function isLedgerEntry(value: unknown): value is MarionLedgerEntry {
  return (
    isDynamicRecord(value) &&
    isString(value.localId) &&
    value.localId.length > 0 &&
    value.localId.length <= INPUT_LIMITS.identifier &&
    isString(value.hash) &&
    HASH_PATTERN.test(value.hash) &&
    isString(value.importedAt) &&
    value.importedAt.length <= 64
  );
}

function decodeLedgerFile(parsed: unknown): MarionImportLedgerFile | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.entries)) return null;
  const entries: Record<string, MarionLedgerEntry> = {};
  for (const [key, entry] of Object.entries(parsed.entries))
    if (key.startsWith(`${MARION_IMPORT_SOURCE}:`) && key.length <= KEY_LIMIT && isLedgerEntry(entry))
      entries[key] = { localId: entry.localId, hash: entry.hash, importedAt: entry.importedAt };
  return { entries };
}

export interface MarionLedger {
  entries(): MarionLedgerEntries;
  record(key: string, entry: MarionLedgerEntry): Effect.Effect<void, PreferenceFileFailure>;
}

export class MarionImportLedger implements MarionLedger {
  readonly #store: PreferenceStore<MarionImportLedgerFile>;

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: { entries: {} }, decode: decodeLedgerFile });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  entries(): MarionLedgerEntries {
    return structuredClone(this.#store.get().entries);
  }

  record(key: string, entry: MarionLedgerEntry): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.update((current) => ({ entries: { ...current.entries, [key]: entry } }));
  }
}
