import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentMemory,
  learningAgentScope,
  learningScopeAgentId,
  UNIVERSAL_MEMORY_TEXT_LIMIT,
  type UniversalMemory,
  type UniversalMemoryChange,
  type UniversalMemoryEdit,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import { transientFailure } from "../transient-failure";
import { isLessonText, type KnownItem, lessonText, type MemoryPlacement } from "./learning-rules";
import { LearningApplyFailed, type LearningEntityChange, type LearningTargets } from "./learning-service";
import type { StoredProposal, StoredRevision } from "./learning-store";

const logger = createMarionLogger("learning");

interface LearningMemoryHost {
  agentIds(): readonly string[];
  list(agentId: string): readonly AgentMemory[];
  inclusion(agentId: string, memoryId: string): MemoryPlacement["inclusion"];
  create(agentId: string, text: string, placement: MemoryPlacement): AgentMemory;
  update(agentId: string, memoryId: string, text: string, placement: MemoryPlacement): AgentMemory;
  delete(agentId: string, memoryId: string): void;
}

interface LearningUniversalHost {
  memories(): UniversalMemory[];
  change(change: UniversalMemoryChange): Effect.Effect<UniversalMemoryEdit, unknown>;
}

export interface LearnedSkillSnapshot {
  readonly skillId: string;
  readonly revision: number;
  readonly description: string;
  readonly instructions: string;
}

export interface LearningSkillHost {
  list(
    agentId: string,
  ): Effect.Effect<readonly { skillId: string; name: string; description?: string | undefined }[], unknown>;
  write(
    agentId: string,
    request: {
      readonly skillId: string | null;
      readonly name: string;
      readonly lesson: string;
      readonly evidence: StoredProposal["evidence"];
    },
  ): Effect.Effect<{ readonly before: LearnedSkillSnapshot | null; readonly after: LearnedSkillSnapshot }, unknown>;
  read(skillId: string): Effect.Effect<LearnedSkillSnapshot, unknown>;
  revert(agentId: string, snapshot: LearnedSkillSnapshot): Effect.Effect<void, unknown>;
  remove(agentId: string, skillId: string): Effect.Effect<void, unknown>;
  reinstall(agentId: string, skillId: string, revision: number): Effect.Effect<void, unknown>;
}

export interface LearningTargetsOptions {
  memories: LearningMemoryHost;
  universal: LearningUniversalHost | null;
  skills: LearningSkillHost | null;
}

export class LearningSkillRefused extends Schema.TaggedError<LearningSkillRefused>()("LearningSkillRefused", {
  reason: Schema.Literals(["busy", "locked"]),
}) {}

function skillFailure(cause: unknown): LearningApplyFailed {
  if (cause instanceof LearningSkillRefused) return refused(cause.reason);
  return transientFailure(cause) ? new LearningApplyFailed({ reason: "busy", cause }) : failed(cause);
}

function failed(cause: unknown): LearningApplyFailed {
  return new LearningApplyFailed({ reason: "failed", cause });
}

function refused(reason: LearningApplyFailed["reason"]): LearningApplyFailed {
  return new LearningApplyFailed({ reason });
}

function placementOf(proposal: Pick<StoredProposal, "inclusion" | "site">): MemoryPlacement {
  return {
    ...(proposal.inclusion === undefined ? {} : { inclusion: proposal.inclusion }),
    ...(proposal.site === undefined ? {} : { site: proposal.site }),
  };
}

function memoryRecord(memory: AgentMemory, agentId: string, inclusion: MemoryPlacement["inclusion"]): DynamicRecord {
  return {
    text: memory.text,
    agentId,
    ...(memory.site ? { site: memory.site } : {}),
    ...(inclusion ? { inclusion } : {}),
  };
}

function recordPlacement(record: DynamicRecord | null): MemoryPlacement {
  const inclusion = record?.inclusion;
  return {
    site: record && isString(record.site) ? record.site : null,
    ...(inclusion === "essential" || inclusion === "searchable" ? { inclusion } : {}),
  };
}

function storedText(proposal: Pick<StoredProposal, "target" | "text">): string {
  return proposal.target === "lesson" ? lessonText(proposal.text) : proposal.text.trim();
}

export function skillProposalText(name: string, lesson: string): string {
  return `${name.trim()}\n${lesson.trim()}`;
}

function skillProposalParts(text: string): { name: string; lesson: string } {
  const [first = "", ...rest] = text.split("\n");
  return { name: first.trim(), lesson: rest.join("\n").trim() || first.trim() };
}

function skillRecord(snapshot: LearnedSkillSnapshot, agentId: string): DynamicRecord {
  return { ...snapshot, agentId, text: snapshot.description };
}

function skillSnapshot(record: DynamicRecord | null): LearnedSkillSnapshot | null {
  if (
    !record ||
    !isString(record.skillId) ||
    !isNumber(record.revision) ||
    !isString(record.description) ||
    !isString(record.instructions)
  )
    return null;
  return {
    skillId: record.skillId,
    revision: record.revision,
    description: record.description,
    instructions: record.instructions,
  };
}

function textField(record: DynamicRecord | null): string | null {
  return record && isString(record.text) ? record.text : null;
}

export function learningTargets(options: LearningTargetsOptions): LearningTargets {
  const { memories, universal, skills } = options;

  const agentMemoryAdd = (agentId: string, text: string, placement: MemoryPlacement): LearningEntityChange => {
    if (text.length > INPUT_LIMITS.agentMemoryText) throw refused("too-long");
    const memory = memories.create(agentId, text, placement);
    return {
      entityKind: "agent-memory",
      entityId: memory.id,
      before: null,
      after: memoryRecord(memory, agentId, memories.inclusion(agentId, memory.id)),
    };
  };
  const agentMemoryUpdate = (
    agentId: string,
    memoryId: string,
    text: string,
    placement: MemoryPlacement,
  ): LearningEntityChange => {
    if (text.length > INPUT_LIMITS.agentMemoryText) throw refused("too-long");
    const current = memories.list(agentId).find((memory) => memory.id === memoryId);
    if (!current) throw refused("missing");
    const before = memoryRecord(current, agentId, memories.inclusion(agentId, memoryId));
    const memory = memories.update(agentId, memoryId, text, placement);
    return {
      entityKind: "agent-memory",
      entityId: memoryId,
      before,
      after: memoryRecord(memory, agentId, memories.inclusion(agentId, memoryId)),
    };
  };
  const agentMemoryDelete = (agentId: string, memoryId: string): LearningEntityChange => {
    const current = memories.list(agentId).find((memory) => memory.id === memoryId);
    if (!current) throw refused("missing");
    const before = memoryRecord(current, agentId, memories.inclusion(agentId, memoryId));
    memories.delete(agentId, memoryId);
    return { entityKind: "agent-memory", entityId: memoryId, before, after: null };
  };

  const universalEdit = Effect.fn("LearningTargets.universal")(function* (change: UniversalMemoryChange) {
    if (!universal) return yield* refused("missing");
    const before = universal.memories().find((memory) => "id" in change && memory.id === change.id) ?? null;
    const edit = yield* universal.change(change).pipe(Effect.mapError(failed));
    if (!edit.ok)
      return yield* refused(
        edit.refusal === "locked"
          ? "locked"
          : edit.refusal === "full"
            ? "full"
            : edit.refusal === "too-long"
              ? "too-long"
              : edit.refusal === "missing"
                ? "missing"
                : edit.refusal === "empty"
                  ? "empty"
                  : "conflict",
      );
    const id = edit.memory?.id ?? before?.id ?? "";
    const result: LearningEntityChange = {
      entityKind: "universal-memory",
      entityId: id,
      before: before ? { text: before.text } : null,
      after: edit.memory ? { text: edit.memory.text } : null,
    };
    return result;
  });

  const memoryOwner = (known: readonly KnownItem[], id: string): KnownItem => {
    const item = known.find((candidate) => candidate.id === id);
    if (!item) throw refused("missing");
    return item;
  };

  const removeKnown = Effect.fn("LearningTargets.removeKnown")(function* (item: KnownItem) {
    const agentId = learningScopeAgentId(item.scope);
    if (agentId === null) return yield* universalEdit({ action: "delete", id: item.id });
    return yield* Effect.try({ try: () => agentMemoryDelete(agentId, item.id), catch: asApplyFailure });
  });

  const applyMemory = Effect.fn("LearningTargets.applyMemory")(function* (
    proposal: StoredProposal,
    known: readonly KnownItem[],
  ) {
    const text = storedText(proposal);
    const agentId = learningScopeAgentId(proposal.scope);
    const changes: LearningEntityChange[] = [];
    if (proposal.operation === "add" || proposal.operation === "promote") {
      if (agentId === null) {
        if (text.length > UNIVERSAL_MEMORY_TEXT_LIMIT) return yield* refused("too-long");
        changes.push(yield* universalEdit({ action: "add", text }));
      } else
        changes.push(
          yield* Effect.try({ try: () => agentMemoryAdd(agentId, text, placementOf(proposal)), catch: asApplyFailure }),
        );
      if (proposal.operation === "promote")
        for (const id of proposal.relatedIds) {
          const item = yield* Effect.try({ try: () => memoryOwner(known, id), catch: asApplyFailure });
          if (item.scope === "universal") continue;
          changes.push(yield* removeKnown(item));
        }
      return changes;
    }
    const targetId = proposal.targetId;
    if (targetId === null) return yield* refused("missing");
    if (proposal.operation === "retire") {
      const item = yield* Effect.try({ try: () => memoryOwner(known, targetId), catch: asApplyFailure });
      changes.push(yield* removeKnown(item));
      return changes;
    }
    if (proposal.operation === "update" || proposal.operation === "merge") {
      if (agentId === null) changes.push(yield* universalEdit({ action: "update", id: targetId, text }));
      else
        changes.push(
          yield* Effect.try({
            try: () => agentMemoryUpdate(agentId, targetId, text, placementOf(proposal)),
            catch: asApplyFailure,
          }),
        );
      if (proposal.operation === "merge")
        for (const id of proposal.relatedIds) {
          const item = yield* Effect.try({ try: () => memoryOwner(known, id), catch: asApplyFailure });
          changes.push(yield* removeKnown(item));
        }
      return changes;
    }
    return changes;
  });

  const applySkill = Effect.fn("LearningTargets.applySkill")(function* (proposal: StoredProposal) {
    const agentId = learningScopeAgentId(proposal.scope);
    if (!skills || agentId === null) return yield* refused("missing");
    if (proposal.operation === "retire") {
      const skillId = proposal.targetId;
      if (!skillId) return yield* refused("missing");
      const current = yield* skills.read(skillId).pipe(Effect.mapError(failed));
      yield* skills.remove(agentId, skillId).pipe(Effect.mapError(failed));
      const change: LearningEntityChange = {
        entityKind: "skill",
        entityId: skillId,
        before: skillRecord(current, agentId),
        after: null,
      };
      return [change];
    }
    const { name, lesson } = skillProposalParts(proposal.text);
    const written = yield* skills
      .write(agentId, { skillId: proposal.targetId, name, lesson, evidence: proposal.evidence })
      .pipe(Effect.mapError(skillFailure));
    const change: LearningEntityChange = {
      entityKind: "skill",
      entityId: written.after.skillId,
      before: written.before ? skillRecord(written.before, agentId) : null,
      after: skillRecord(written.after, agentId),
    };
    return [change];
  });

  return {
    known: () =>
      Effect.gen(function* () {
        const items: KnownItem[] = [];
        for (const agentId of memories.agentIds()) {
          const scope = learningAgentScope(agentId);
          for (const memory of memories.list(agentId))
            items.push({
              id: memory.id,
              scope,
              target: isLessonText(memory.text) ? "lesson" : "memory",
              text: memory.text,
              locked: false,
              ownerWritten: memory.origin === "manual",
            });
          if (skills) {
            const listed = yield* skills.list(agentId).pipe(Effect.orElseSucceed(() => []));
            for (const skill of listed)
              items.push({
                id: skill.skillId,
                scope,
                target: "skill",
                text: [skill.name, skill.description].filter(Boolean).join(": "),
                locked: false,
                ownerWritten: false,
              });
          }
        }
        for (const memory of universal?.memories() ?? [])
          items.push({
            id: memory.id,
            scope: "universal",
            target: isLessonText(memory.text) ? "lesson" : "memory",
            text: memory.text,
            locked: memory.locked,
            ownerWritten: memory.source === "owner",
          });
        return items;
      }),
    apply: (proposal, known) => (proposal.target === "skill" ? applySkill(proposal) : applyMemory(proposal, known)),
    confirm: (item) => {
      if (item.scope !== "universal" || !universal) return Effect.succeed(null);
      return universalEdit({ action: "add", text: item.text });
    },
    restore: (revision) => restore(revision),
    skill: (skillId) =>
      skills
        ? skills.read(skillId).pipe(
            Effect.map((snapshot) => ({
              revision: snapshot.revision,
              description: snapshot.description,
              instructions: snapshot.instructions,
            })),
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                logger.warn("Could not read a skill for Learning.", { error: cause });
                return null;
              }),
            ),
          )
        : Effect.succeed(null),
    refineSkill: (agentId, skillId, content) =>
      Effect.gen(function* () {
        if (!skills) return yield* refused("missing");
        const before = yield* skills.read(skillId).pipe(Effect.mapError(failed));
        if (before.revision !== content.revision) return yield* refused("conflict");
        yield* skills
          .revert(agentId, {
            skillId,
            revision: content.revision,
            description: content.description,
            instructions: content.instructions,
          })
          .pipe(Effect.mapError(skillFailure));
        const after = yield* skills.read(skillId).pipe(Effect.mapError(failed));
        const change: LearningEntityChange = {
          entityKind: "skill",
          entityId: skillId,
          before: skillRecord(before, agentId),
          after: skillRecord(after, agentId),
        };
        return change;
      }),
  };

  function restore(revision: StoredRevision): Effect.Effect<void, LearningApplyFailed> {
    const before = revision.before;
    const after = revision.after;
    if (revision.entityKind === "skill") return restoreSkill(revision);
    if (revision.entityKind === "universal-memory") {
      if (!universal) return Effect.fail(refused("missing"));
      const beforeText = textField(before);
      const current = universal.memories().find((memory) => memory.id === revision.entityId);
      const exists = current !== undefined;
      if (changedSince(textField(after), current?.text, beforeText)) return Effect.fail(refused("conflict"));
      if (beforeText === null)
        return exists ? universalEdit({ action: "delete", id: revision.entityId }).pipe(Effect.asVoid) : Effect.void;
      if (beforeText === textField(after) && exists) return Effect.void;
      return (
        exists
          ? universalEdit({ action: "update", id: revision.entityId, text: beforeText })
          : universalEdit({ action: "add", text: beforeText })
      ).pipe(Effect.asVoid);
    }
    return Effect.try({
      try: () => {
        const agentId =
          (before && isString(before.agentId) ? before.agentId : null) ??
          (after && isString(after.agentId) ? after.agentId : null);
        if (agentId === null) throw refused("missing");
        const beforeText = textField(before);
        const current = memories.list(agentId).find((memory) => memory.id === revision.entityId);
        if (changedSince(textField(after), current?.text, beforeText)) throw refused("conflict");
        if (beforeText === null) {
          if (current) memories.delete(agentId, revision.entityId);
          return;
        }
        const placement = recordPlacement(before);
        if (current) {
          const inclusion = memories.inclusion(agentId, revision.entityId);
          if (
            current.text !== beforeText ||
            (current.site ?? null) !== placement.site ||
            (placement.inclusion !== undefined && placement.inclusion !== inclusion)
          )
            memories.update(agentId, revision.entityId, beforeText, placement);
          return;
        }
        memories.create(agentId, beforeText, placement);
      },
      catch: asApplyFailure,
    });
  }

  function restoreSkill(revision: StoredRevision): Effect.Effect<void, LearningApplyFailed> {
    if (!skills) return Effect.fail(refused("missing"));
    const before = skillSnapshot(revision.before);
    const after = skillSnapshot(revision.after);
    const agentId = isString(revision.after?.agentId)
      ? revision.after.agentId
      : isString(revision.before?.agentId)
        ? revision.before.agentId
        : null;
    if (agentId === null) return Effect.fail(refused("missing"));
    if (before && after === null)
      return skills.reinstall(agentId, before.skillId, before.revision).pipe(Effect.mapError(failed));
    if (after === null) return Effect.void;
    return Effect.gen(function* () {
      const current = yield* skills.read(after.skillId).pipe(Effect.mapError(failed));
      if (before && sameSkill(current, before)) return;
      if (!sameSkill(current, after)) return yield* refused("conflict");
      yield* (before ? skills.revert(agentId, before) : skills.remove(agentId, after.skillId)).pipe(
        Effect.mapError(failed),
      );
    });
  }
}

function changedSince(after: string | null, current: string | undefined, before: string | null): boolean {
  if (after === null) return current !== undefined;
  if (current === undefined) return before !== null;
  return current !== after && current !== before;
}

function sameSkill(left: LearnedSkillSnapshot, right: LearnedSkillSnapshot): boolean {
  return left.description === right.description && left.instructions === right.instructions;
}

function asApplyFailure(cause: unknown): LearningApplyFailed {
  return cause instanceof LearningApplyFailed ? cause : failed(cause);
}
