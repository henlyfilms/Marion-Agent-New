import { LEARNING_AGENT_LIST_LIMIT, type LearningSettings } from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { LearningSettingsSource } from "../backend/learning/learning-service";
import { PreferenceStore } from "./preference-file";

interface LearningPreferenceFile {
  enabled: boolean;
  consolidation: boolean;
  agentsOff: string[];
  lastConsolidationAt: number | null;
}

const DEFAULT_FILE: LearningPreferenceFile = {
  enabled: true,
  consolidation: false,
  agentsOff: [],
  lastConsolidationAt: null,
};

function decodeLearningPreference(parsed: unknown): LearningPreferenceFile | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return {
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_FILE.enabled,
    consolidation: typeof parsed.consolidation === "boolean" ? parsed.consolidation : DEFAULT_FILE.consolidation,
    agentsOff: Array.isArray(parsed.agentsOff)
      ? [...new Set(parsed.agentsOff.filter(isString))].slice(0, LEARNING_AGENT_LIST_LIMIT)
      : [],
    lastConsolidationAt: isNumber(parsed.lastConsolidationAt) ? parsed.lastConsolidationAt : null,
  };
}

export class LearningPreferenceStore implements LearningSettingsSource {
  readonly #store: PreferenceStore<LearningPreferenceFile>;
  readonly #listeners = new Set<(settings: LearningSettings) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: DEFAULT_FILE, decode: decodeLearningPreference });
  }

  load() {
    return this.#store.load();
  }

  settings(): LearningSettings {
    const { enabled, consolidation, agentsOff } = this.#store.get();
    return { enabled, consolidation, agentsOff: [...agentsOff] };
  }

  lastConsolidationAt(): number | null {
    return this.#store.get().lastConsolidationAt;
  }

  consolidated(at: number): Effect.Effect<void> {
    return this.#store
      .update((current) => ({ ...current, lastConsolidationAt: at }))
      .pipe(
        Effect.asVoid,
        Effect.catch(() => Effect.void),
      );
  }

  onChange(listener: (settings: LearningSettings) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly set = Effect.fn("LearningPreference.set")(function* (
    this: LearningPreferenceStore,
    settings: LearningSettings,
  ) {
    yield* this.#store.update((current) => ({
      ...current,
      enabled: settings.enabled,
      consolidation: settings.consolidation,
      agentsOff: [...new Set(settings.agentsOff)].slice(0, LEARNING_AGENT_LIST_LIMIT),
    }));
    const current = this.settings();
    for (const listener of this.#listeners) listener(current);
    return current;
  });
}
