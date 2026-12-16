import { isDeepStrictEqual } from "node:util";
import {
  applyModelDefaultsChange,
  DEFAULT_MODEL_DEFAULTS,
  decodeModelDefaults,
  type ModelDefaults,
  type ModelDefaultsChange,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { ModelDefaultsSource } from "../backend/agent/model-defaults-source";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export class ModelDefaultsPreferenceStore implements ModelDefaultsSource {
  readonly #store: PreferenceStore<ModelDefaults>;
  readonly #listeners = new Set<(defaults: ModelDefaults) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore({
      path,
      defaultValue: DEFAULT_MODEL_DEFAULTS,
      decode: (parsed) => (isDynamicRecord(parsed) && parsed.version === 1 ? decodeModelDefaults(parsed) : null),
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): ModelDefaults {
    return structuredClone(this.#store.get());
  }

  readonly update = Effect.fn("ModelDefaultsPreference.update")(function* (
    this: ModelDefaultsPreferenceStore,
    change: ModelDefaultsChange,
  ) {
    let changed = false;
    yield* this.#store.update((current) => {
      const next = applyModelDefaultsChange(current, change);
      changed = !isDeepStrictEqual(next, current);
      return changed ? next : current;
    });
    const defaults = this.get();
    if (!changed) return defaults;
    for (const listener of this.#listeners) listener(defaults);
    return defaults;
  });

  subscribe(listener: (defaults: ModelDefaults) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
