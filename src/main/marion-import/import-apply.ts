import type {
  CreateRoutineInput,
  MarionImportCounts,
  MarionImportStatus,
  ModelDefaultsChange,
  UpdateAgentInput,
  UpdateRoutineInput,
} from "@openbot/contracts/ipc";
import { Effect, Result, Schema } from "effect";
import { stringify } from "yaml";
import type { MarionLedger } from "./import-ledger";
import type {
  AgentProfilePayload,
  MarionImportPlan,
  MemoryPayload,
  PlannedAgent,
  PlannedStep,
  RoutinePayload,
  SkillPayload,
  UniversalMemoryPayload,
} from "./import-plan";

export class MarionImportStepFailed extends Schema.TaggedError<MarionImportStepFailed>()("MarionImportStepFailed", {
  step: Schema.String,
  cause: Schema.Defect(),
}) {}

type Step<A> = Effect.Effect<A, MarionImportStepFailed>;

export interface MarionImportTargets {
  setModelDefaults(change: ModelDefaultsChange): Step<void>;
  addUniversalMemory(text: string): Step<string>;
  changeUniversalMemory(memoryId: string, change: { text?: string; locked: boolean }): Step<void>;
  publishSkill(input: { skillId: string | null; markdown: string }): Step<string>;
  installSkill(agentId: string, skillId: string): Step<void>;
  markUniversalSkill(skillId: string): Step<void>;
  createAgent(input: { name: string; title: string; description: string }): Step<string>;
  updateAgent(input: UpdateAgentInput): Step<void>;
  saveInstructions(agentId: string, text: string): Step<void>;
  pinAgent(agentId: string): Step<void>;
  createMemory(agentId: string, text: string): Step<string>;
  updateMemory(agentId: string, memoryId: string, text: string): Step<void>;
  createRoutine(input: CreateRoutineInput): Step<string>;
  updateRoutine(input: UpdateRoutineInput): Step<void>;
}

export interface MarionImportOutcome {
  status: MarionImportStatus;
  counts: MarionImportCounts;
  failure: string | null;
  failedStep: string | null;
}

export function skillMarkdown(payload: SkillPayload): string {
  const frontmatter = stringify({ name: payload.name, description: payload.description }, { lineWidth: 0 }).trimEnd();
  return `---\n${frontmatter}\n---\n\n${payload.body}\n`;
}

export function agentUpdateInput(agentId: string, payload: AgentProfilePayload): UpdateAgentInput {
  const runtime: Partial<UpdateAgentInput> =
    payload.runtime.provider === null || payload.runtime.model === null
      ? { followsDefaultModel: true, followsDefaultEffort: true }
      : {
          provider: payload.runtime.provider,
          model: payload.runtime.model,
          followsDefaultModel: false,
          ...(payload.runtime.effort === null
            ? { followsDefaultEffort: true }
            : { reasoningEffort: payload.runtime.effort, followsDefaultEffort: false }),
        };
  return {
    agentId,
    name: payload.name,
    title: payload.title,
    description: payload.description,
    avatarColor: payload.avatarColor,
    avatarShape: payload.avatarShape,
    avatarGlow: payload.avatarGlow,
    avatarStemColor: payload.avatarStemColor,
    ...(payload.executive ? { executive: true } : {}),
    ...runtime,
  };
}

function failureText(failure: MarionImportStepFailed): string {
  const cause = failure.cause;
  const reason = cause instanceof Error ? cause.message : String(cause);
  return `${failure.step}: ${reason}`.slice(0, 400);
}

export function applyMarionImport(
  plan: MarionImportPlan,
  targets: MarionImportTargets,
  ledger: MarionLedger,
  now: () => string = () => new Date().toISOString(),
): Effect.Effect<MarionImportOutcome> {
  const counts: MarionImportCounts = { create: 0, update: 0, skip: 0 };

  const record = (step: PlannedStep<unknown>, localId: string, hash: string) =>
    ledger
      .record(step.key, { localId, hash, importedAt: now() })
      .pipe(Effect.mapError((error) => new MarionImportStepFailed({ step: step.key, cause: error.cause })));

  const finish = (step: PlannedStep<unknown>, localId: string) =>
    Effect.gen(function* () {
      yield* record(step, localId, step.hash);
      counts[step.action] += 1;
      return localId;
    });

  const run = <P>(step: PlannedStep<P>, work: (step: PlannedStep<P>) => Step<string>) =>
    step.action === "skip"
      ? Effect.sync(() => {
          counts.skip += 1;
          return step.localId;
        })
      : work(step).pipe(Effect.flatMap((localId) => finish(step, localId)));

  const modelDefaults = (step: PlannedStep<ModelDefaultsChange>) =>
    targets.setModelDefaults(step.payload).pipe(Effect.as("model-defaults"));

  const universalMemory = (step: PlannedStep<UniversalMemoryPayload>) =>
    Effect.gen(function* () {
      if (step.localId) {
        yield* targets.changeUniversalMemory(step.localId, { text: step.payload.text, locked: step.payload.locked });
        return step.localId;
      }
      const id = yield* targets.addUniversalMemory(step.payload.text);
      yield* record(step, id, "");
      yield* targets.changeUniversalMemory(id, { locked: step.payload.locked });
      return id;
    });

  const universalSkill = (step: PlannedStep<SkillPayload>) =>
    Effect.gen(function* () {
      const id = yield* targets.publishSkill({ skillId: step.localId, markdown: skillMarkdown(step.payload) });
      if (!step.localId) yield* record(step, id, "");
      yield* targets.markUniversalSkill(id);
      return id;
    });

  const profile = (step: PlannedStep<AgentProfilePayload>) =>
    Effect.gen(function* () {
      const created = step.localId === null;
      const id =
        step.localId ??
        (yield* targets.createAgent({
          name: step.payload.name,
          title: step.payload.title,
          description: step.payload.description,
        }));
      if (created) yield* record(step, id, "");
      yield* targets.updateAgent(agentUpdateInput(id, step.payload));
      yield* targets.saveInstructions(id, step.payload.instructions);
      if (created && step.payload.pinned) yield* targets.pinAgent(id);
      return id;
    });

  const memory = (agentId: string) => (step: PlannedStep<MemoryPayload>) =>
    step.localId
      ? targets.updateMemory(agentId, step.localId, step.payload.text).pipe(Effect.as(step.localId))
      : targets.createMemory(agentId, step.payload.text);

  const skill = (agentId: string) => (step: PlannedStep<SkillPayload>) =>
    Effect.gen(function* () {
      const id = yield* targets.publishSkill({ skillId: step.localId, markdown: skillMarkdown(step.payload) });
      if (!step.localId) yield* record(step, id, "");
      yield* targets.installSkill(agentId, id);
      return id;
    });

  const routine = (agentId: string) => (step: PlannedStep<RoutinePayload>) => {
    const schedule = { kind: "custom", expression: step.payload.expression } as const;
    const { name, instruction, active } = step.payload;
    return step.localId
      ? targets
          .updateRoutine({ agentId, routineId: step.localId, name, instruction, active, schedule })
          .pipe(Effect.as(step.localId))
      : targets.createRoutine({ agentId, name, instruction, active, timezone: step.payload.timezone, schedule });
  };

  const agent = (planned: PlannedAgent) =>
    Effect.gen(function* () {
      const agentId = yield* run(planned.profile, profile);
      for (const step of [...planned.memories, ...planned.skills, ...planned.routines])
        if (step.action !== "skip" && !agentId)
          return yield* new MarionImportStepFailed({ step: step.key, cause: new Error("The agent is missing.") });
      if (!agentId) {
        counts.skip += planned.memories.length + planned.skills.length + planned.routines.length;
        return;
      }
      for (const step of planned.memories) yield* run(step, memory(agentId));
      for (const step of planned.skills) yield* run(step, skill(agentId));
      for (const step of planned.routines) yield* run(step, routine(agentId));
    });

  const all = Effect.gen(function* () {
    if (plan.modelDefaults) yield* run(plan.modelDefaults, modelDefaults);
    for (const step of plan.universalMemories) yield* run(step, universalMemory);
    for (const step of plan.universalSkills) yield* run(step, universalSkill);
    for (const planned of plan.agents) yield* agent(planned);
  });

  return Effect.result(all).pipe(
    Effect.map((result): MarionImportOutcome => {
      if (Result.isSuccess(result)) return { status: "done", counts, failure: null, failedStep: null };
      return { status: "stopped", counts, failure: failureText(result.failure), failedStep: result.failure.step };
    }),
  );
}
