import { INPUT_LIMITS } from "./input-limits";
import { type DynamicRecord, isDynamicRecord } from "./runtime-values";

export const UNIVERSAL_MEMORY_LIMIT = 50;
export const UNIVERSAL_MEMORY_TEXT_LIMIT = 600;
export const UNIVERSAL_MEMORY_PROMPT_BUDGET = 3_000;
export const UNIVERSAL_SKILL_LIMIT = 30;

export type UniversalMemorySource = "owner" | "agent";

export interface UniversalMemory {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
  locked: boolean;
  source: UniversalMemorySource;
  agentId?: string;
  confirmations: number;
}

export interface UniversalMemoriesSnapshot {
  memories: UniversalMemory[];
}

export type UniversalMemoryChange =
  | { action: "add"; text: string }
  | { action: "update"; id: string; text?: string; locked?: boolean }
  | { action: "delete"; id: string };

export interface UniversalSkillsSnapshot {
  skillIds: string[];
}

export interface UniversalSkillChange {
  skillId: string;
  universal: boolean;
}

export type UniversalMemoryRefusal = "empty" | "too-long" | "full" | "locked" | "missing" | "duplicate";

export type UniversalMemoryEdit =
  | { ok: true; memories: UniversalMemory[]; memory: UniversalMemory | null; created: boolean }
  | { ok: false; refusal: UniversalMemoryRefusal };

const ISO_LIMIT = 64;

function isIsoText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= ISO_LIMIT;
}

function isMemoryId(value: unknown): value is string {
  return typeof value === "string" && /^umem-[A-Za-z0-9-]{1,80}$/u.test(value);
}

export function isUniversalMemory(value: unknown): value is UniversalMemory {
  return (
    isDynamicRecord(value) &&
    isMemoryId(value.id) &&
    typeof value.text === "string" &&
    value.text.length > 0 &&
    value.text.length <= UNIVERSAL_MEMORY_TEXT_LIMIT &&
    isIsoText(value.createdAt) &&
    isIsoText(value.updatedAt) &&
    typeof value.locked === "boolean" &&
    (value.source === "owner" || value.source === "agent") &&
    (value.agentId === undefined ||
      (typeof value.agentId === "string" && value.agentId.length <= INPUT_LIMITS.identifier)) &&
    typeof value.confirmations === "number" &&
    Number.isInteger(value.confirmations) &&
    value.confirmations >= 0
  );
}

export function isUniversalMemoriesSnapshot(value: unknown): value is UniversalMemoriesSnapshot {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.memories) &&
    value.memories.length <= UNIVERSAL_MEMORY_LIMIT &&
    value.memories.every(isUniversalMemory)
  );
}

function hasOnlyKeys(value: DynamicRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

export function isUniversalMemoryChange(value: unknown): value is UniversalMemoryChange {
  if (!isDynamicRecord(value)) return false;
  if (value.action === "add")
    return hasOnlyKeys(value, ["action", "text"]) && typeof value.text === "string" && value.text.length <= 4_000;
  if (value.action === "delete") return hasOnlyKeys(value, ["action", "id"]) && isMemoryId(value.id);
  if (value.action !== "update") return false;
  return (
    hasOnlyKeys(value, ["action", "id", "text", "locked"]) &&
    isMemoryId(value.id) &&
    (value.text === undefined || (typeof value.text === "string" && value.text.length <= 4_000)) &&
    (value.locked === undefined || typeof value.locked === "boolean") &&
    (value.text !== undefined || value.locked !== undefined)
  );
}

function isSkillId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= INPUT_LIMITS.identifier;
}

export function isUniversalSkillsSnapshot(value: unknown): value is UniversalSkillsSnapshot {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.skillIds) &&
    value.skillIds.length <= UNIVERSAL_SKILL_LIMIT &&
    value.skillIds.every(isSkillId)
  );
}

export function isUniversalSkillChange(value: unknown): value is UniversalSkillChange {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["skillId", "universal"]) &&
    isSkillId(value.skillId) &&
    typeof value.universal === "boolean"
  );
}

export function cleanUniversalMemoryText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function sameText(left: string, right: string): boolean {
  return cleanUniversalMemoryText(left).toLowerCase() === cleanUniversalMemoryText(right).toLowerCase();
}

export function addUniversalMemory(
  memories: readonly UniversalMemory[],
  input: { text: string; source: UniversalMemorySource; agentId?: string; id: string; now: string },
): UniversalMemoryEdit {
  const text = cleanUniversalMemoryText(input.text);
  if (!text) return { ok: false, refusal: "empty" };
  if (text.length > UNIVERSAL_MEMORY_TEXT_LIMIT) return { ok: false, refusal: "too-long" };
  const existing = memories.find((memory) => sameText(memory.text, text));
  if (existing) {
    const confirmed = { ...existing, confirmations: existing.confirmations + 1, updatedAt: input.now };
    return {
      ok: true,
      created: false,
      memory: confirmed,
      memories: memories.map((memory) => (memory.id === existing.id ? confirmed : memory)),
    };
  }
  if (memories.length >= UNIVERSAL_MEMORY_LIMIT) return { ok: false, refusal: "full" };
  const memory: UniversalMemory = {
    id: input.id,
    text,
    createdAt: input.now,
    updatedAt: input.now,
    locked: false,
    source: input.source,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    confirmations: 0,
  };
  return { ok: true, created: true, memory, memories: [...memories, memory] };
}

export function changeUniversalMemory(
  memories: readonly UniversalMemory[],
  change: Exclude<UniversalMemoryChange, { action: "add" }>,
  options: { now: string; byOwner: boolean },
): UniversalMemoryEdit {
  const current = memories.find((memory) => memory.id === change.id);
  if (!current) return { ok: false, refusal: "missing" };
  if (current.locked && !options.byOwner) return { ok: false, refusal: "locked" };
  if (change.action === "delete")
    return { ok: true, created: false, memory: null, memories: memories.filter((memory) => memory.id !== change.id) };
  let next: UniversalMemory = { ...current, updatedAt: options.now };
  if (change.text !== undefined) {
    const text = cleanUniversalMemoryText(change.text);
    if (!text) return { ok: false, refusal: "empty" };
    if (text.length > UNIVERSAL_MEMORY_TEXT_LIMIT) return { ok: false, refusal: "too-long" };
    if (memories.some((memory) => memory.id !== current.id && sameText(memory.text, text)))
      return { ok: false, refusal: "duplicate" };
    next = { ...next, text };
  }
  if (change.locked !== undefined) {
    if (!options.byOwner) return { ok: false, refusal: "locked" };
    next = { ...next, locked: change.locked };
  }
  return {
    ok: true,
    created: false,
    memory: next,
    memories: memories.map((memory) => (memory.id === next.id ? next : memory)),
  };
}

export function universalMemoriesForPrompt(
  memories: readonly UniversalMemory[],
  budget = UNIVERSAL_MEMORY_PROMPT_BUDGET,
): { shown: UniversalMemory[]; omitted: number } {
  const ranked = [...memories].sort(
    (left, right) =>
      Number(right.locked) - Number(left.locked) ||
      right.confirmations - left.confirmations ||
      right.updatedAt.localeCompare(left.updatedAt),
  );
  const shown: UniversalMemory[] = [];
  let used = 0;
  for (const memory of ranked) {
    const size = memory.text.length + 3;
    if (used + size > budget) continue;
    shown.push(memory);
    used += size;
  }
  return { shown, omitted: memories.length - shown.length };
}

export function toggleUniversalSkill(
  skillIds: readonly string[],
  change: UniversalSkillChange,
): { ok: true; skillIds: string[] } | { ok: false; refusal: "full" } {
  const without = skillIds.filter((id) => id !== change.skillId);
  if (!change.universal) return { ok: true, skillIds: without };
  if (without.length >= UNIVERSAL_SKILL_LIMIT) return { ok: false, refusal: "full" };
  return { ok: true, skillIds: [...without, change.skillId] };
}
