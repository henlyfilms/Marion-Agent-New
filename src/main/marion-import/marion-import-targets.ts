import { randomUUID } from "node:crypto";
import type {
  AgentMemory,
  AgentSummary,
  CreateRoutineInput,
  ModelDefaultsChange,
  Routine,
  SaveAgentInstructionsInput,
  UniversalMemory,
  UniversalMemoryChange,
  UniversalMemoryEdit,
  UniversalSkillChange,
  UniversalSkillsSnapshot,
  UpdateAgentInput,
  UpdateRoutineInput,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import type { UniversalMemoryActor } from "../../backend/agent/universal-team-source";
import type { LocalSkillLibrary } from "../local-skill-library";
import { MarionImportStepFailed, type MarionImportTargets } from "./import-apply";
import { MarionImportFailure } from "./marion-import-service";

interface CauseFailure {
  readonly cause: unknown;
}

export interface MarionImportTargetDependencies {
  agents: {
    listAgents(): AgentSummary[];
    listMemories(agentId: string): AgentMemory[];
    listRoutines(agentId: string): Routine[];
    createAgentProfile(input: {
      name: string;
      title?: string;
      description: string;
      avatarSeed: string;
      avatarHue: null;
    }): Effect.Effect<AgentSummary, CauseFailure>;
    updateAgent(input: UpdateAgentInput): Effect.Effect<AgentSummary, CauseFailure>;
    createMemory(input: { agentId: string; text: string }): AgentMemory;
    updateMemory(input: { agentId: string; memoryId: string; text: string }): AgentMemory;
    createRoutine(input: CreateRoutineInput, options: { recordConversationEvent: boolean }): Routine;
    updateRoutine(input: UpdateRoutineInput, options: { recordConversationEvent: boolean }): Routine;
    setModelDefaults(change: ModelDefaultsChange): Effect.Effect<unknown, CauseFailure>;
  };
  instructions: {
    read(agentId: string): Promise<{ text: string }>;
    save(input: SaveAgentInstructionsInput): Promise<unknown>;
  };
  skills: {
    library(): Pick<LocalSkillLibrary, "list" | "get" | "revision" | "createFromBundle" | "reviseFromBundle">;
    installLocal(input: { agentId: string; skillId: string; revision: number }): Effect.Effect<unknown, CauseFailure>;
  };
  universal: {
    memories(): UniversalMemory[];
    changeMemory(
      change: UniversalMemoryChange,
      actor: UniversalMemoryActor,
    ): Effect.Effect<UniversalMemoryEdit, CauseFailure>;
    setSkill(change: UniversalSkillChange): Effect.Effect<UniversalSkillsSnapshot | { refusal: "full" }, CauseFailure>;
  };
  pinAgent(agentId: string): Effect.Effect<void, CauseFailure>;
}

const OWNER: UniversalMemoryActor = { byOwner: true };

function stepFailure(step: string) {
  return (failure: CauseFailure) => new MarionImportStepFailed({ step, cause: failure.cause });
}

function attempt<A>(step: string, run: () => A): Effect.Effect<A, MarionImportStepFailed> {
  return Effect.try({ try: run, catch: (cause) => new MarionImportStepFailed({ step, cause }) });
}

function attemptPromise<A>(step: string, run: () => Promise<A>): Effect.Effect<A, MarionImportStepFailed> {
  return Effect.tryPromise({ try: run, catch: (cause) => new MarionImportStepFailed({ step, cause }) });
}

function refused(step: string, refusal: string): MarionImportStepFailed {
  return new MarionImportStepFailed({ step, cause: new Error(`The store refused the change (${refusal}).`) });
}

function skillBundle(markdown: string): Uint8Array {
  return zipSync({ "SKILL.md": strToU8(markdown) }, { level: 6 });
}

export function createMarionImportTargets(deps: MarionImportTargetDependencies): MarionImportTargets {
  const library = (step: string) => attempt(step, () => deps.skills.library());

  const universalEdit = (step: string, change: UniversalMemoryChange) =>
    deps.universal.changeMemory(change, OWNER).pipe(
      Effect.mapError(stepFailure(step)),
      Effect.flatMap((edit) => (edit.ok ? Effect.succeed(edit) : Effect.fail(refused(step, edit.refusal)))),
    );

  return {
    setModelDefaults: (change) =>
      deps.agents.setModelDefaults(change).pipe(Effect.mapError(stepFailure("model defaults")), Effect.asVoid),
    addUniversalMemory: (text) =>
      universalEdit("universal memory", { action: "add", text }).pipe(
        Effect.flatMap((edit) =>
          edit.memory ? Effect.succeed(edit.memory.id) : Effect.fail(refused("universal memory", "missing")),
        ),
      ),
    changeUniversalMemory: (memoryId, change) =>
      universalEdit("universal memory", { action: "update", id: memoryId, ...change }).pipe(Effect.asVoid),
    publishSkill: ({ skillId, markdown }) =>
      Effect.gen(function* () {
        const skills = yield* library("skill");
        const bytes = skillBundle(markdown);
        if (skillId === null)
          return (yield* skills.createFromBundle(bytes).pipe(Effect.mapError(stepFailure("skill")))).id;
        const current = yield* skills.get(skillId).pipe(Effect.mapError(stepFailure("skill")));
        return (yield* skills
          .reviseFromBundle(skillId, current.version, bytes)
          .pipe(Effect.mapError(stepFailure("skill")))).id;
      }),
    installSkill: (agentId, skillId) =>
      Effect.gen(function* () {
        const skills = yield* library("skill install");
        const revision = yield* skills.revision(skillId).pipe(Effect.mapError(stepFailure("skill install")));
        yield* deps.skills
          .installLocal({ agentId, skillId, revision })
          .pipe(Effect.mapError(stepFailure("skill install")));
      }),
    markUniversalSkill: (skillId) =>
      deps.universal.setSkill({ skillId, universal: true }).pipe(
        Effect.mapError(stepFailure("universal skill")),
        Effect.flatMap((result) =>
          "refusal" in result ? Effect.fail(refused("universal skill", result.refusal)) : Effect.void,
        ),
      ),
    createAgent: (input) =>
      deps.agents.createAgentProfile({ ...input, avatarSeed: `marion-${randomUUID()}`, avatarHue: null }).pipe(
        Effect.mapError(stepFailure("agent")),
        Effect.map((agent) => agent.id),
      ),
    updateAgent: (input) => deps.agents.updateAgent(input).pipe(Effect.mapError(stepFailure("agent")), Effect.asVoid),
    saveInstructions: (agentId, text) =>
      attemptPromise("instructions", async () => {
        const current = await deps.instructions.read(agentId);
        if (current.text !== text) await deps.instructions.save({ agentId, text, expected: current.text });
      }),
    pinAgent: (agentId) => deps.pinAgent(agentId).pipe(Effect.mapError(stepFailure("pin"))),
    createMemory: (agentId, text) => attempt("memory", () => deps.agents.createMemory({ agentId, text }).id),
    updateMemory: (agentId, memoryId, text) =>
      attempt("memory", () => {
        deps.agents.updateMemory({ agentId, memoryId, text });
      }),
    createRoutine: (input) =>
      attempt("routine", () => deps.agents.createRoutine(input, { recordConversationEvent: false }).id),
    updateRoutine: (input) =>
      attempt("routine", () => {
        deps.agents.updateRoutine(input, { recordConversationEvent: false });
      }),
  };
}

export function marionImportLocalIds(
  deps: Pick<MarionImportTargetDependencies, "agents" | "skills" | "universal">,
): Effect.Effect<ReadonlySet<string>, MarionImportFailure> {
  return Effect.gen(function* () {
    const ids = new Set<string>(["model-defaults"]);
    for (const agent of deps.agents.listAgents()) {
      ids.add(agent.id);
      for (const memory of deps.agents.listMemories(agent.id)) ids.add(memory.id);
      for (const routine of deps.agents.listRoutines(agent.id)) ids.add(routine.id);
    }
    for (const memory of deps.universal.memories()) ids.add(memory.id);
    const skills = yield* Effect.try({
      try: () => deps.skills.library(),
      catch: (cause) => new MarionImportFailure({ cause }),
    });
    for (const skill of yield* skills
      .list()
      .pipe(Effect.mapError((failure) => new MarionImportFailure({ cause: failure.cause }))))
      ids.add(skill.id);
    return ids;
  });
}
