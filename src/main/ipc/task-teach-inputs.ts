import {
  isTaskTeachParameterName,
  TASK_TEACH_MAX_PARAMETERS,
  TASK_TEACH_NAME_CHARACTERS,
  type TaskTeachRepairInput,
  type TaskTeachRunInput,
  type TaskTeachSaveInput,
  type TaskTeachStartInput,
  type TaskTeachStopInput,
  taskTeachParametersFrom,
  taskTeachStepsFrom,
} from "@marion/contracts/ipc";
import { isBoolean, isString } from "@marion/contracts/runtime-values";
import { isObject, requireString } from "./validation";

const VALUE_CHARACTERS = 4_000;

export function parseTaskTeachStart(value: unknown): TaskTeachStartInput {
  if (!isObject(value)) throw new Error("A task recording request is required.");
  if (value.surface === "browser") return { surface: "browser", tabId: requireString(value.tabId, "tabId") };
  if (value.surface === "linux" || value.surface === "mac")
    return { surface: value.surface, agentId: requireString(value.agentId, "agentId") };
  throw new Error("Invalid task recording surface.");
}

export function parseTaskTeachStop(value: unknown): TaskTeachStopInput {
  if (!isObject(value) || !isBoolean(value.save)) throw new Error("Invalid task recording stop request.");
  return { save: value.save };
}

export function parseTaskTeachSave(value: unknown): TaskTeachSaveInput {
  if (!isObject(value)) throw new Error("A recorded task is required.");
  const steps = taskTeachStepsFrom(value.steps);
  const parameters = steps ? taskTeachParametersFrom(value.parameters, steps) : null;
  if (!steps || !parameters) throw new Error("Invalid recorded task steps.");
  return {
    name: requireString(value.name, "name", TASK_TEACH_NAME_CHARACTERS),
    agentId: requireString(value.agentId, "agentId"),
    steps,
    parameters,
  };
}

export function parseTaskTeachRun(value: unknown): TaskTeachRunInput {
  if (!isObject(value) || !isObject(value.values)) throw new Error("A recorded task run request is required.");
  const entries = Object.entries(value.values);
  if (entries.length > TASK_TEACH_MAX_PARAMETERS) throw new Error("Too many task inputs.");
  const values: Record<string, string> = {};
  for (const [name, entry] of entries) {
    if (!isTaskTeachParameterName(name) || !isString(entry) || entry.length > VALUE_CHARACTERS)
      throw new Error("Invalid task input.");
    values[name] = entry;
  }
  return {
    workflowId: requireString(value.workflowId, "workflowId"),
    requestId: requireString(value.requestId, "requestId"),
    values,
  };
}

export function parseTaskTeachRepair(value: unknown): TaskTeachRepairInput {
  if (!isObject(value)) throw new Error("A task repair request is required.");
  return { workflowId: requireString(value.workflowId, "workflowId"), runId: requireString(value.runId, "runId") };
}
