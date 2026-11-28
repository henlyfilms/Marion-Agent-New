import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AgentMemory,
  type AgentSummary,
  type CreateRoutineInput,
  isRoutineSchedule,
  MARION_IMPORT_NORMALIZATIONS,
  type MarionImportCounts,
  type Routine,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { createAgentInstructionsFiles } from "../src/main/agent-instructions-files";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { MarionImportLedger } from "../src/main/marion-import/import-ledger";
import { MarionImportService } from "../src/main/marion-import/marion-import-service";
import {
  createMarionImportTargets,
  type MarionImportTargetDependencies,
  marionImportLocalIds,
} from "../src/main/marion-import/marion-import-targets";
import { ModelDefaultsPreferenceStore } from "../src/main/model-defaults-preference-store";
import { UniversalTeamPreferenceStore } from "../src/main/universal-team-preference-store";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(repository, "src/main/marion-import/test-fixtures/synthetic-bots-export.md");
const reportPath = join(repository, ".openbot-build", "marion-import-e2e.json");
const root = await mkdtemp(join(tmpdir(), "marion-import-e2e-"));
const run = Effect.runPromise;

interface Snapshot {
  agents: number;
  memories: number;
  routines: number;
  activeRoutines: number;
  librarySkills: number;
  installed: number;
  universalMemories: number;
  lockedUniversalMemories: number;
  universalSkills: number;
  instructionFiles: number;
}

interface Report {
  status: "running" | "pass" | "fail";
  firstPreview?: MarionImportCounts;
  firstApply?: MarionImportCounts;
  afterFirst?: Snapshot;
  secondPreview?: MarionImportCounts;
  secondApply?: MarionImportCounts;
  afterSecond?: Snapshot;
  agentNames?: string[];
  modelDefaults?: unknown;
  reports?: string[];
  reason?: string;
}

const report: Report = { status: "running" };

const agents = new Map<string, AgentSummary>();
const agentUpdates = new Map<string, UpdateAgentInput>();
const memories = new Map<string, AgentMemory>();
const routines = new Map<string, Routine>();
const installed = new Set<string>();
let next = 0;

function summary(id: string, name: string, description: string): AgentSummary {
  return {
    id,
    name,
    title: "",
    description,
    notifications: false,
    provider: "codex",
    model: "test-model",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath: join(root, "agents", id),
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

function nextId(prefix: string): string {
  next += 1;
  return `${prefix}-${next}`;
}

const STAMP = "2030-01-05T00:00:00.000Z";

function routineOf(id: string, input: CreateRoutineInput): Routine {
  if (!isRoutineSchedule(input.schedule)) throw new Error("The routine schedule is invalid.");
  return {
    id,
    agentId: input.agentId,
    name: input.name,
    instruction: input.instruction,
    active: input.active,
    timezone: input.timezone,
    trigger: {
      id: `${id}-trigger`,
      routineId: id,
      schedule: input.schedule,
      nextRunAt: STAMP,
      createdAt: STAMP,
      updatedAt: STAMP,
    },
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

async function startServices(directory: string) {
  const modelDefaults = new ModelDefaultsPreferenceStore(join(directory, "model-defaults.json"));
  await run(modelDefaults.load());
  const universal = new UniversalTeamPreferenceStore(join(directory, "universal-team.json"));
  await run(universal.load());
  const ledger = new MarionImportLedger(join(directory, "marion-import-ledger-v1.json"));
  await run(ledger.load());
  const library = new LocalSkillLibrary(join(directory, "skills"), () => [...agents.values()]);
  const instructions = createAgentInstructionsFiles({
    listAgents: () => [...agents.values()],
    instructionsSaving: () => () => undefined,
  });
  const dependencies: MarionImportTargetDependencies = {
    agents: {
      listAgents: () => [...agents.values()],
      listMemories: (agentId) => [...memories.values()].filter((memory) => memory.agentId === agentId),
      listRoutines: (agentId) => [...routines.values()].filter((routine) => routine.agentId === agentId),
      createAgentProfile: (input) =>
        Effect.promise(async () => {
          const created = summary(nextId("agent"), input.name, input.description);
          await mkdir(created.workspacePath, { recursive: true });
          agents.set(created.id, created);
          return created;
        }),
      updateAgent: (input) =>
        Effect.sync(() => {
          const current = agents.get(input.agentId);
          if (!current) throw new Error("The agent is missing.");
          const updated: AgentSummary = {
            ...current,
            name: input.name ?? current.name,
            title: input.title ?? current.title,
            description: input.description ?? current.description,
          };
          agents.set(input.agentId, updated);
          agentUpdates.set(input.agentId, { ...agentUpdates.get(input.agentId), ...input });
          return updated;
        }),
      createMemory: ({ agentId, text }) => {
        if (text.length > 500) throw new Error("The memory is too long.");
        const memory: AgentMemory = {
          id: nextId("memory"),
          agentId,
          text,
          origin: "manual",
          sourceTurnId: null,
          createdAt: STAMP,
          updatedAt: STAMP,
        };
        memories.set(memory.id, memory);
        return memory;
      },
      updateMemory: ({ agentId, memoryId, text }) => {
        const current = memories.get(memoryId);
        if (!current) throw new Error("The memory is missing.");
        const memory = { ...current, agentId, text };
        memories.set(memoryId, memory);
        return memory;
      },
      createRoutine: (input) => {
        const routine = routineOf(nextId("routine"), input);
        routines.set(routine.id, routine);
        return routine;
      },
      updateRoutine: (input) => {
        const current = routines.get(input.routineId);
        if (!current) throw new Error("The routine is missing.");
        const updated: Routine = {
          ...current,
          name: input.name ?? current.name,
          instruction: input.instruction ?? current.instruction,
          active: input.active ?? current.active,
          trigger: input.schedule ? { ...current.trigger, schedule: input.schedule } : current.trigger,
        };
        routines.set(input.routineId, updated);
        return updated;
      },
      setModelDefaults: (change) => modelDefaults.update(change),
    },
    instructions,
    skills: {
      library: () => library,
      installLocal: (input) =>
        Effect.sync(() => {
          installed.add(`${input.agentId}:${input.skillId}`);
        }),
    },
    universal,
    pinAgent: () => Effect.void,
  };
  const service = new MarionImportService({
    targets: createMarionImportTargets(dependencies),
    ledger,
    localIds: () => marionImportLocalIds(dependencies),
    timezone: () => "Europe/Paris",
    reportDirectory: join(directory, "import-reports"),
  });
  return { service, library, universal, modelDefaults };
}

async function snapshot(services: Awaited<ReturnType<typeof startServices>>): Promise<Snapshot> {
  let instructionFiles = 0;
  for (const agent of agents.values()) {
    const text = await readFile(join(agent.workspacePath, "AGENTS.md"), "utf8").catch(() => "");
    if (text.length > 0) instructionFiles += 1;
  }
  return {
    agents: agents.size,
    memories: memories.size,
    routines: routines.size,
    activeRoutines: [...routines.values()].filter((routine) => routine.active).length,
    librarySkills: (await run(services.library.list())).length,
    installed: installed.size,
    universalMemories: services.universal.memories().length,
    lockedUniversalMemories: services.universal.memories().filter((memory) => memory.locked).length,
    universalSkills: services.universal.skillIds().length,
    instructionFiles,
  };
}

try {
  const userData = join(root, "user-data");
  const first = await startServices(userData);
  const preview = await run(first.service.stage(fixture));
  report.firstPreview = preview.counts;
  assert.deepEqual(preview.counts, { create: 16, update: 0, skip: 0 });
  assert.deepEqual(
    preview.normalizations.map((entry) => entry.id),
    [...MARION_IMPORT_NORMALIZATIONS],
  );
  const applied = await run(
    first.service.apply({ token: preview.token, normalizations: [...MARION_IMPORT_NORMALIZATIONS] }),
  );
  report.firstApply = applied.counts;
  assert.equal(applied.status, "done", applied.failure ?? "");
  report.afterFirst = await snapshot(first);
  assert.deepEqual(report.afterFirst, {
    agents: 2,
    memories: 5,
    routines: 3,
    activeRoutines: 0,
    librarySkills: 4,
    installed: 3,
    universalMemories: 1,
    lockedUniversalMemories: 1,
    universalSkills: 1,
    instructionFiles: 2,
  });
  report.agentNames = [...agents.values()].map((agent) => `${agent.name} / ${agent.title}`);
  assert.deepEqual(report.agentNames, ["Pip / Test Lab", "Quokka / Sample Lead"]);
  const [pip, quokka] = [...agentUpdates.values()];
  assert.deepEqual(
    [pip?.provider, pip?.model, pip?.reasoningEffort, pip?.avatarShape, pip?.followsDefaultModel],
    ["antigravity", "test-gemini-model", "medium", "gem", false],
  );
  assert.deepEqual([quokka?.followsDefaultModel, quokka?.executive], [true, true]);
  report.modelDefaults = first.modelDefaults.get();

  const restarted = await startServices(userData);
  const again = await run(restarted.service.stage(fixture));
  report.secondPreview = again.counts;
  assert.deepEqual(again.counts, { create: 0, update: 0, skip: 16 });
  const reapplied = await run(
    restarted.service.apply({ token: again.token, normalizations: [...MARION_IMPORT_NORMALIZATIONS] }),
  );
  report.secondApply = reapplied.counts;
  assert.deepEqual(reapplied.counts, { create: 0, update: 0, skip: 16 });
  report.afterSecond = await snapshot(restarted);
  assert.deepEqual(report.afterSecond, report.afterFirst);

  report.reports = (await readdir(join(userData, "import-reports"))).sort();
  assert.equal(report.reports.length, 4);
  report.status = "pass";
} catch (error) {
  report.status = "fail";
  report.reason = error instanceof Error ? error.message : "An operation failed.";
  process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
