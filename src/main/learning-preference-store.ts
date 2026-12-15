import { LEARNING_AGENT_LIST_LIMIT, type LearningSettings } from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect } from "effect";
import type { LearningSettingsSource } from "../backend/learning/learning-service";
import { logFailure } from "../backend/log-failures";
import { PreferenceStore } from "./preference-file";

interface LearningPreferenceFile {
  enabled: boolean;
  consolidation: boolean;
  autoSaveMemories: boolean;
  learnEveryTurn: boolean;
  agentsOff: string[];
  lastConsolidationAt: number | null;
}

const logger = createMarionLogger("learning-preferences");

const DEFAULT_FILE: LearningPreferenceFile = {
  enabled: true,
  consolidation: false,
  autoSaveMemories: true,
  learnEveryTurn: false,
  agentsOff: [],
  lastConsolidationAt: null,
};

function decodeLearningPreference(parsed: unknown): LearningPreferenceFile | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return {
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_FILE.enabled,
    consolidation: typeof parsed.consolidation === "boolean" ? parsed.consolidation : DEFAULT_FILE.consolidation,
    autoSaveMemories:
      typeof parsed.autoSaveMemories === "boolean" ? parsed.autoSaveMemories : DEFAULT_FILE.autoSaveMemories,
    learnEveryTurn: typeof parsed.learnEveryTurn === "boolean" ? parsed.learnEveryTurn : DEFAULT_FILE.learnEveryTurn,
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
    const { enabled, consolidation, autoSaveMemories, learnEveryTurn, agentsOff } = this.#store.get();
    return { enabled, consolidation, autoSaveMemories, learnEveryTurn, agentsOff: [...agentsOff] };
  }

  lastConsolidationAt(): number | null {
    return this.#store.get().lastConsolidationAt;
  }

  consolidated(at: number): Effect.Effect<void> {
    return this.#store
      .update((current) => ({ ...current, lastConsolidationAt: at }))
      .pipe(logFailure(logger, "The time of the last memory consolidation was not saved.", { at }));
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
      autoSaveMemories: settings.autoSaveMemories,
      learnEveryTurn: settings.learnEveryTurn,
      agentsOff: [...new Set(settings.agentsOff)].slice(0, LEARNING_AGENT_LIST_LIMIT),
    }));
    const current = this.settings();
    for (const listener of this.#listeners) listener(current);
    return current;
  });
}
