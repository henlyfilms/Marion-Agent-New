import {
  applyModelDefaultsChange,
  DEFAULT_MODEL_DEFAULTS,
  type ModelDefaults,
  type ModelDefaultsChange,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";

export interface ModelDefaultsSource {
  get(): ModelDefaults;
  update(change: ModelDefaultsChange): Effect.Effect<ModelDefaults, { readonly cause: unknown }>;
}

export function memoryModelDefaults(initial: ModelDefaults = DEFAULT_MODEL_DEFAULTS): ModelDefaultsSource {
  let defaults = structuredClone(initial);
  return {
    get: () => structuredClone(defaults),
    update: (change) =>
      Effect.sync(() => {
        defaults = applyModelDefaultsChange(defaults, change);
        return structuredClone(defaults);
      }),
  };
}
