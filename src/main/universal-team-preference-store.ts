import {
  isUniversalMemory,
  toggleUniversalSkill,
  UNIVERSAL_MEMORY_LIMIT,
  UNIVERSAL_SKILL_LIMIT,
  type UniversalMemoriesSnapshot,
  type UniversalMemory,
  type UniversalMemoryChange,
  type UniversalSkillChange,
  type UniversalSkillsSnapshot,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import {
  editUniversalMemories,
  type UniversalMemoryActor,
  type UniversalTeamSource,
} from "../backend/agent/universal-team-source";
import { PreferenceStore } from "./preference-file";

interface UniversalTeamFile {
  version: 1;
  memories: UniversalMemory[];
  skillIds: string[];
}

const EMPTY_FILE: UniversalTeamFile = { version: 1, memories: [], skillIds: [] };

function decodeUniversalTeamFile(parsed: unknown): UniversalTeamFile | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  const memories = Array.isArray(parsed.memories)
    ? parsed.memories.filter(isUniversalMemory).slice(0, UNIVERSAL_MEMORY_LIMIT)
    : [];
  const skillIds = Array.isArray(parsed.skillIds)
    ? [...new Set(parsed.skillIds.filter(isString))].slice(0, UNIVERSAL_SKILL_LIMIT)
    : [];
  return { version: 1, memories, skillIds };
}

export class UniversalTeamPreferenceStore implements UniversalTeamSource {
  readonly #store: PreferenceStore<UniversalTeamFile>;
  readonly #memoryListeners = new Set<(snapshot: UniversalMemoriesSnapshot) => void>();
  readonly #skillListeners = new Set<(snapshot: UniversalSkillsSnapshot) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: EMPTY_FILE, decode: decodeUniversalTeamFile });
  }

  load() {
    return this.#store.load();
  }

  memories(): UniversalMemory[] {
    return structuredClone(this.#store.get().memories);
  }

  memoriesSnapshot(): UniversalMemoriesSnapshot {
    return { memories: this.memories() };
  }

  skillIds(): string[] {
    return [...this.#store.get().skillIds];
  }

  skillsSnapshot(): UniversalSkillsSnapshot {
    return { skillIds: this.skillIds() };
  }

  readonly changeMemory = Effect.fn("UniversalTeamPreference.changeMemory")(function* (
    this: UniversalTeamPreferenceStore,
    change: UniversalMemoryChange,
    actor: UniversalMemoryActor,
  ) {
    const edit = editUniversalMemories(this.#store.get().memories, change, actor);
    if (!edit.ok) return edit;
    yield* this.#store.update((current) => ({ ...current, memories: edit.memories }));
    const snapshot = this.memoriesSnapshot();
    for (const listener of this.#memoryListeners) listener(snapshot);
    return edit;
  });

  readonly setSkill = Effect.fn("UniversalTeamPreference.setSkill")(function* (
    this: UniversalTeamPreferenceStore,
    change: UniversalSkillChange,
  ) {
    const result = toggleUniversalSkill(this.#store.get().skillIds, change);
    if (!result.ok) return { refusal: result.refusal };
    yield* this.#store.update((current) => ({ ...current, skillIds: result.skillIds }));
    const snapshot = this.skillsSnapshot();
    for (const listener of this.#skillListeners) listener(snapshot);
    return snapshot;
  });

  onMemories(listener: (snapshot: UniversalMemoriesSnapshot) => void): () => void {
    this.#memoryListeners.add(listener);
    return () => this.#memoryListeners.delete(listener);
  }

  onSkills(listener: (snapshot: UniversalSkillsSnapshot) => void): () => void {
    this.#skillListeners.add(listener);
    return () => this.#skillListeners.delete(listener);
  }
}
