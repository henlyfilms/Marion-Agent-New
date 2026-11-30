import type { FullAccessPreference } from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { PreferenceStore } from "./preference-file";

export const FULL_ACCESS_PREFERENCE_FILE = "marion-full-access-v1.json";

const DEFAULT_FILE: FullAccessPreference = { enabled: false };

function decodeFullAccessPreference(parsed: unknown): FullAccessPreference | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isBoolean(parsed.enabled)) return null;
  return { enabled: parsed.enabled };
}

export class FullAccessPreferenceStore {
  readonly #store: PreferenceStore<FullAccessPreference>;
  readonly #listeners = new Set<(preference: FullAccessPreference) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: DEFAULT_FILE, decode: decodeFullAccessPreference });
  }

  load() {
    return this.#store.load();
  }

  get(): FullAccessPreference {
    return this.#store.get();
  }

  enabled(): boolean {
    return this.#store.get().enabled;
  }

  subscribe(listener: (preference: FullAccessPreference) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly set = Effect.fn("FullAccessPreference.set")(function* (
    this: FullAccessPreferenceStore,
    preference: FullAccessPreference,
  ) {
    const previous = this.enabled();
    const saved = yield* this.#store.set({ enabled: preference.enabled });
    if (saved.enabled !== previous) for (const listener of this.#listeners) listener(saved);
    return saved;
  });
}
