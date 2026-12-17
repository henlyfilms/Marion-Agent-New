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
  learnEveryTurn: boolean;
  agentsOff: string[];
  lastConsolidationAt: number | null;
  automatic: boolean;
  channelSearch: boolean;
  otherChatsSearch: boolean;
  skillProposals: boolean;
}

const logger = createMarionLogger("learning-preferences");

const DEFAULT_FILE: LearningPreferenceFile = {
  enabled: true,
  consolidation: true,
  learnEveryTurn: true,
  agentsOff: [],
  lastConsolidationAt: null,
  automatic: true,
  channelSearch: false,
  otherChatsSearch: false,
  skillProposals: false,
};

function decodeLearningPreference(parsed: unknown): LearningPreferenceFile | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  const chosen = parsed.automatic === true;
  return {
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_FILE.enabled,
    consolidation:
      chosen && typeof parsed.consolidation === "boolean" ? parsed.consolidation : DEFAULT_FILE.consolidation,
    learnEveryTurn:
      chosen && typeof parsed.learnEveryTurn === "boolean" ? parsed.learnEveryTurn : DEFAULT_FILE.learnEveryTurn,
    agentsOff: Array.isArray(parsed.agentsOff)
      ? [...new Set(parsed.agentsOff.filter(isString))].slice(0, LEARNING_AGENT_LIST_LIMIT)
      : [],
    lastConsolidationAt: isNumber(parsed.lastConsolidationAt) ? parsed.lastConsolidationAt : null,
    automatic: chosen,
    channelSearch: parsed.channelSearch === true,
    otherChatsSearch: parsed.otherChatsSearch === true,
    skillProposals: parsed.skillProposals === true,
  };
}

export class LearningPreferenceStore implements LearningSettingsSource {
  readonly #store: PreferenceStore<LearningPreferenceFile>;
  readonly #listeners = new Set<(settings: LearningSettings) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: DEFAULT_FILE, decode: decodeLearningPreference });
  }

  readonly load = Effect.fn("LearningPreference.load")(function* (this: LearningPreferenceStore) {
    yield* this.#store.load();
    if (this.#store.get().automatic) return;
    yield* this.#store
      .update((current) => ({ ...current, automatic: true }))
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => logger.info("Learning after every response and the weekly cleanup are now on.")),
        ),
        logFailure(logger, "The move to automatic learning was not saved. The next start tries again."),
      );
  });

  settings(): LearningSettings {
    const { enabled, consolidation, learnEveryTurn, agentsOff, channelSearch, otherChatsSearch, skillProposals } =
      this.#store.get();
    return {
      enabled,
      consolidation,
      learnEveryTurn,
      agentsOff: [...agentsOff],
      channelSearch,
      otherChatsSearch,
      skillProposals,
    };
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
      learnEveryTurn: settings.learnEveryTurn,
      agentsOff: [...new Set(settings.agentsOff)].slice(0, LEARNING_AGENT_LIST_LIMIT),
      channelSearch: settings.channelSearch,
      otherChatsSearch: settings.otherChatsSearch,
      skillProposals: settings.skillProposals,
    }));
    const current = this.settings();
    for (const listener of this.#listeners) listener(current);
    return current;
  });
}
