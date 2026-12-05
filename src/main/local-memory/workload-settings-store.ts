import { DEFAULT_WORKLOAD_SETTINGS, isWorkloadSettings, type WorkloadSettings } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "../preference-file";

export const WORKLOAD_SETTINGS_FILE = "marion-workload-settings-v1.json";

export class WorkloadSettingsStore {
  readonly #store: PreferenceStore<WorkloadSettings>;
  readonly #listeners = new Set<(settings: WorkloadSettings) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore<WorkloadSettings>({
      path,
      defaultValue: DEFAULT_WORKLOAD_SETTINGS,
      decode: (parsed) => {
        if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isWorkloadSettings(parsed)) return null;
        return {
          ramCeilingPercent: parsed.ramCeilingPercent,
          ramResumePercent: parsed.ramResumePercent,
          pauseOnPressure: parsed.pauseOnPressure,
          parallelReplies: parsed.parallelReplies,
        };
      },
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): WorkloadSettings {
    return this.#store.get();
  }

  readonly set = Effect.fn("WorkloadSettings.set")(function* (this: WorkloadSettingsStore, settings: WorkloadSettings) {
    yield* this.#store.update(() => settings);
    const saved = this.get();
    for (const listener of this.#listeners) listener(saved);
    return saved;
  });

  onChange(listener: (settings: WorkloadSettings) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
