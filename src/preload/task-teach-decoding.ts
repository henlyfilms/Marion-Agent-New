import {
  TASK_TEACH_SURFACES,
  type TaskTeachDraft,
  type TaskTeachRepaired,
  type TaskTeachRunProgress,
  type TaskTeachSaved,
  type TaskTeachState,
  type TaskTeachSurfaceInfo,
  taskTeachParametersFrom,
  taskTeachRunReportFrom,
  taskTeachStepsFrom,
} from "@marion/contracts/ipc";
import {
  type DynamicRecord,
  isBoolean,
  isDynamicRecord,
  isNumber,
  isOneOf,
  isString,
} from "@marion/contracts/runtime-values";

const ID_LIMIT = 200;

function record(value: unknown, what: string): DynamicRecord {
  if (!isDynamicRecord(value)) throw new Error(`Invalid ${what}.`);
  return value;
}

function id(value: unknown): string {
  if (!isString(value) || !value || value.length > ID_LIMIT) throw new Error("Invalid task id.");
  return value;
}

function count(value: unknown): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 0) throw new Error("Invalid task number.");
  return value;
}

function steps(value: unknown) {
  const decoded = taskTeachStepsFrom(value);
  if (!decoded) throw new Error("Invalid recorded task steps.");
  return decoded;
}

function parameters(value: unknown, of: TaskTeachDraft["steps"]) {
  const decoded = taskTeachParametersFrom(value, of);
  if (!decoded) throw new Error("Invalid recorded task inputs.");
  return decoded;
}

export function decodeTaskTeachState(value: unknown): TaskTeachState {
  const state = record(value, "task recording state");
  if (state.phase !== "idle" && state.phase !== "recording" && state.phase !== "paused")
    throw new Error("Invalid task recording phase.");
  const decodedSteps = steps(state.steps);
  return {
    phase: state.phase,
    agentId: state.agentId === null ? null : id(state.agentId),
    surface: state.surface === null ? null : isOneOf(TASK_TEACH_SURFACES, state.surface) ? state.surface : null,
    startedAt: state.startedAt === null ? null : count(state.startedAt),
    pausedMs: count(state.pausedMs),
    steps: decodedSteps,
    parameters: parameters(state.parameters, decodedSteps),
    limit: state.limit === "steps" || state.limit === "time" ? state.limit : null,
  };
}

export function decodeTaskTeachSurfaces(value: unknown): TaskTeachSurfaceInfo[] {
  if (!Array.isArray(value)) throw new Error("Invalid task recording surfaces.");
  return value.map((entry) => {
    const surface = record(entry, "task recording surface");
    if (!isOneOf(TASK_TEACH_SURFACES, surface.surface) || !isBoolean(surface.available))
      throw new Error("Invalid task recording surface.");
    return { surface: surface.surface, available: surface.available };
  });
}

export function decodeTaskTeachDraft(value: unknown): TaskTeachDraft | null {
  if (value === null) return null;
  const draft = record(value, "recorded task");
  const decodedSteps = steps(draft.steps);
  if (!Array.isArray(draft.surfaces) || !draft.surfaces.every((entry) => isOneOf(TASK_TEACH_SURFACES, entry)))
    throw new Error("Invalid recorded task surfaces.");
  return {
    surfaces: draft.surfaces.filter((entry) => isOneOf(TASK_TEACH_SURFACES, entry)),
    agentId: id(draft.agentId),
    steps: decodedSteps,
    parameters: parameters(draft.parameters, decodedSteps),
  };
}

export function decodeTaskTeachSaved(value: unknown): TaskTeachSaved {
  const saved = record(value, "saved task");
  return { workflowId: id(saved.workflowId), skillId: id(saved.skillId), revision: count(saved.revision) };
}

export function decodeTaskTeachRepaired(value: unknown): TaskTeachRepaired {
  const repaired = record(value, "repaired task");
  return { revision: count(repaired.revision), repaired: count(repaired.repaired) };
}

export function decodeTaskTeachRunProgress(value: unknown): TaskTeachRunProgress {
  const progress = record(value, "task run progress");
  const report = taskTeachRunReportFrom(JSON.stringify({ taskReport: progress.report }));
  if (!report) throw new Error("Invalid task run report.");
  return {
    workflowId: id(progress.workflowId),
    runId: id(progress.runId),
    report,
    current: progress.current === null ? null : id(progress.current),
  };
}
