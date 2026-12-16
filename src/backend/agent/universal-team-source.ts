import { randomUUID } from "node:crypto";
import {
  type AgentMemory,
  addUniversalMemory,
  changeUniversalMemory,
  type UniversalMemory,
  type UniversalMemoryChange,
  type UniversalMemoryEdit,
  type UniversalSkillChange,
  type UniversalSkillsSnapshot,
  universalMemoriesForPrompt,
} from "@marion/contracts/ipc";
import type { Effect } from "effect";

export interface UniversalMemoryActor {
  readonly byOwner: boolean;
  readonly agentId?: string;
}

export interface UniversalTeamSource {
  memories(): UniversalMemory[];
  onMemories?(listener: () => void): () => void;
  changeMemory(
    change: UniversalMemoryChange,
    actor: UniversalMemoryActor,
  ): Effect.Effect<UniversalMemoryEdit, { readonly cause: unknown }>;
  skillIds(): string[];
  setSkill(
    change: UniversalSkillChange,
  ): Effect.Effect<UniversalSkillsSnapshot | { refusal: "full" }, { readonly cause: unknown }>;
}

function newUniversalMemoryId(): string {
  return `umem-${randomUUID()}`;
}

export function editUniversalMemories(
  memories: readonly UniversalMemory[],
  change: UniversalMemoryChange,
  actor: UniversalMemoryActor,
  now = new Date().toISOString(),
): UniversalMemoryEdit {
  if (change.action === "add")
    return addUniversalMemory(memories, {
      text: change.text,
      source: actor.byOwner ? "owner" : "agent",
      ...(actor.agentId ? { agentId: actor.agentId } : {}),
      id: newUniversalMemoryId(),
      now,
    });
  return changeUniversalMemory(memories, change, { now, byOwner: actor.byOwner });
}

export function universalMemoryPromptEntries(memories: readonly UniversalMemory[]): AgentMemory[] {
  return universalMemoriesForPrompt(memories).shown.map((memory) => ({
    id: memory.id,
    agentId: "universal",
    text: `Team memory, shared by all agents: ${memory.text}`,
    origin: "manual",
    sourceTurnId: null,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
  }));
}
