import { integerInRange, isBoundedString, isFiniteNumber } from "./ipc-bounded-values";
import { type DynamicRecord, isBoolean, isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const TASK_TEACH_SURFACES = ["browser", "mac", "linux"] as const;
export type TaskTeachSurface = (typeof TASK_TEACH_SURFACES)[number];

export const TASK_TEACH_MAX_STEPS = 200;
export const TASK_TEACH_MAX_DURATION_MS = 10 * 60 * 1000;
export const TASK_TEACH_MAX_PARAMETERS = 40;
export const TASK_TEACH_NAME_CHARACTERS = 80;

const TEXT_CHARACTERS = 500;
const CSS_CHARACTERS = 2_000;
const URL_CHARACTERS = 2_048;
const KEY_CHARACTERS = 32;
const ID_CHARACTERS = 64;
const COORDINATE_LIMIT = 100_000;
const MAX_TABS = 20;

export const TASK_TEACH_FIELD_TYPES = ["text", "email", "number", "date", "phone", "url", "secret"] as const;
export type TaskTeachFieldType = (typeof TASK_TEACH_FIELD_TYPES)[number];

export const TASK_TEACH_APPROVALS = ["external-send", "spending", "deletion", "publishing", "submit"] as const;
export type TaskTeachApproval = (typeof TASK_TEACH_APPROVALS)[number];

export const TASK_TEACH_TAB_ACTIONS = ["new", "switch", "popup"] as const;
export type TaskTeachTabAction = (typeof TASK_TEACH_TAB_ACTIONS)[number];

export const TASK_TEACH_SELECTOR_KINDS = ["testId", "id", "role", "text", "css", "point"] as const;
export type TaskTeachSelectorKind = (typeof TASK_TEACH_SELECTOR_KINDS)[number];

export interface TaskTeachTarget {
  role?: string;
  name?: string;
  testId?: string;
  id?: string;
  text?: string;
  css?: string;
  x?: number;
  y?: number;
  app?: string;
  window?: string;
}

export interface TaskTeachExpect {
  path?: string;
}

interface TaskTeachStepBase {
  id: string;
  surface: TaskTeachSurface;
  tab?: number;
}

export type TaskTeachStep =
  | (TaskTeachStepBase & { kind: "open"; url: string; title?: string })
  | (TaskTeachStepBase & { kind: "tab"; action: TaskTeachTabAction })
  | (TaskTeachStepBase & {
      kind: "click";
      target: TaskTeachTarget;
      approval?: TaskTeachApproval;
      expect?: TaskTeachExpect;
    })
  | (TaskTeachStepBase & { kind: "scroll"; deltaX: number; deltaY: number; target?: TaskTeachTarget })
  | (TaskTeachStepBase & { kind: "select"; target: TaskTeachTarget; option: string })
  | (TaskTeachStepBase & { kind: "check"; target: TaskTeachTarget; checked: boolean })
  | (TaskTeachStepBase & { kind: "key"; key: string; approval?: TaskTeachApproval })
  | (TaskTeachStepBase & { kind: "type"; target: TaskTeachTarget; parameter: string });

export type TaskTeachStepKind = TaskTeachStep["kind"];

export interface TaskTeachParameter {
  name: string;
  label: string;
  type: TaskTeachFieldType;
  example?: string;
}

export interface TaskTeachDraft {
  surfaces: TaskTeachSurface[];
  agentId: string;
  steps: TaskTeachStep[];
  parameters: TaskTeachParameter[];
}

export type TaskTeachPhase = "idle" | "recording" | "paused";
export type TaskTeachLimit = "steps" | "time";

export interface TaskTeachState {
  phase: TaskTeachPhase;
  agentId: string | null;
  surface: TaskTeachSurface | null;
  startedAt: number | null;
  pausedMs: number;
  steps: TaskTeachStep[];
  parameters: TaskTeachParameter[];
  limit: TaskTeachLimit | null;
}

export type TaskTeachStartInput = { surface: "browser"; tabId: string } | { surface: "linux" | "mac"; agentId: string };

export interface TaskTeachStopInput {
  save: boolean;
}

export interface TaskTeachSaveInput {
  name: string;
  agentId: string;
  steps: TaskTeachStep[];
  parameters: TaskTeachParameter[];
}

export interface TaskTeachSaved {
  workflowId: string;
  skillId: string;
  revision: number;
}

export interface TaskTeachSurfaceInfo {
  surface: TaskTeachSurface;
  available: boolean;
}

export interface TaskTeachMacro {
  steps: TaskTeachStep[];
  parameters: TaskTeachParameter[];
}

export const TASK_TEACH_MACRO_FIELD = "macro";

export type TaskTeachStepRunStatus = "done" | "fallback" | "failed" | "skipped";

export interface TaskTeachStepRun {
  id: string;
  status: TaskTeachStepRunStatus;
  via?: TaskTeachSelectorKind;
}

export interface TaskTeachRepair {
  id: string;
  target: TaskTeachTarget;
}

export interface TaskTeachRunReport {
  steps: TaskTeachStepRun[];
  repairs: TaskTeachRepair[];
}

export const TASK_TEACH_IDLE_STATE: TaskTeachState = {
  phase: "idle",
  agentId: null,
  surface: null,
  startedAt: null,
  pausedMs: 0,
  steps: [],
  parameters: [],
  limit: null,
};

const PARAMETER_NAME = /^[a-z][a-z0-9_]{0,39}$/u;

export function isTaskTeachParameterName(value: unknown): value is string {
  return isString(value) && PARAMETER_NAME.test(value);
}

function text(value: unknown, maximum = TEXT_CHARACTERS): value is string {
  return isBoundedString(value, maximum) && value.length > 0;
}

function coordinate(value: unknown): value is number {
  return isFiniteNumber(value) && Math.abs(value) <= COORDINATE_LIMIT;
}

function optionalText(record: DynamicRecord, key: string, maximum = TEXT_CHARACTERS): boolean {
  return record[key] === undefined || text(record[key], maximum);
}

function taskTeachTargetFrom(value: unknown): TaskTeachTarget | null {
  if (!isDynamicRecord(value)) return null;
  const textKeys = ["role", "name", "testId", "id", "text", "app", "window"] as const;
  if (!textKeys.every((key) => optionalText(value, key))) return null;
  if (!optionalText(value, "css", CSS_CHARACTERS)) return null;
  if (value.x !== undefined && !coordinate(value.x)) return null;
  if (value.y !== undefined && !coordinate(value.y)) return null;
  const target: TaskTeachTarget = {};
  for (const key of textKeys) {
    const entry = value[key];
    if (isString(entry)) target[key] = entry;
  }
  if (isString(value.css)) target.css = value.css;
  if (isFiniteNumber(value.x) && isFiniteNumber(value.y)) {
    target.x = value.x;
    target.y = value.y;
  }
  return Object.keys(target).length > 0 ? target : null;
}

function approvalFrom(value: unknown): { approval?: TaskTeachApproval } | null {
  if (value === undefined) return {};
  return isOneOf(TASK_TEACH_APPROVALS, value) ? { approval: value } : null;
}

function taskTeachStepFrom(value: unknown): TaskTeachStep | null {
  if (!isDynamicRecord(value) || !text(value.id, ID_CHARACTERS) || !isOneOf(TASK_TEACH_SURFACES, value.surface))
    return null;
  if (value.tab !== undefined && !integerInRange(value.tab, 0, MAX_TABS - 1)) return null;
  const base = { id: value.id, surface: value.surface, ...(value.tab === undefined ? {} : { tab: value.tab }) };
  switch (value.kind) {
    case "open":
      if (!text(value.url, URL_CHARACTERS) || !optionalText(value, "title")) return null;
      return { ...base, kind: "open", url: value.url, ...(isString(value.title) ? { title: value.title } : {}) };
    case "tab":
      return isOneOf(TASK_TEACH_TAB_ACTIONS, value.action) ? { ...base, kind: "tab", action: value.action } : null;
    case "click": {
      const target = taskTeachTargetFrom(value.target);
      const approval = approvalFrom(value.approval);
      if (!target || !approval) return null;
      let expect: TaskTeachExpect | undefined;
      if (value.expect !== undefined) {
        if (!isDynamicRecord(value.expect) || !optionalText(value.expect, "path", URL_CHARACTERS)) return null;
        expect = isString(value.expect.path) ? { path: value.expect.path } : {};
      }
      return { ...base, kind: "click", target, ...approval, ...(expect ? { expect } : {}) };
    }
    case "scroll": {
      if (!coordinate(value.deltaX) || !coordinate(value.deltaY)) return null;
      const target = value.target === undefined ? undefined : taskTeachTargetFrom(value.target);
      if (target === null) return null;
      return { ...base, kind: "scroll", deltaX: value.deltaX, deltaY: value.deltaY, ...(target ? { target } : {}) };
    }
    case "select": {
      const target = taskTeachTargetFrom(value.target);
      return target && text(value.option) ? { ...base, kind: "select", target, option: value.option } : null;
    }
    case "check": {
      const target = taskTeachTargetFrom(value.target);
      return target && isBoolean(value.checked) ? { ...base, kind: "check", target, checked: value.checked } : null;
    }
    case "key": {
      const approval = approvalFrom(value.approval);
      return text(value.key, KEY_CHARACTERS) && approval ? { ...base, kind: "key", key: value.key, ...approval } : null;
    }
    case "type": {
      const target = taskTeachTargetFrom(value.target);
      return target && isTaskTeachParameterName(value.parameter)
        ? { ...base, kind: "type", target, parameter: value.parameter }
        : null;
    }
    default:
      return null;
  }
}

function taskTeachParameterFrom(value: unknown): TaskTeachParameter | null {
  if (!isDynamicRecord(value) || !isTaskTeachParameterName(value.name) || !text(value.label)) return null;
  if (!isOneOf(TASK_TEACH_FIELD_TYPES, value.type)) return null;
  if (value.example !== undefined && (!isBoundedString(value.example, TEXT_CHARACTERS) || value.type === "secret"))
    return null;
  return {
    name: value.name,
    label: value.label,
    type: value.type,
    ...(isString(value.example) && value.example ? { example: value.example } : {}),
  };
}

export function taskTeachStepsFrom(value: unknown): TaskTeachStep[] | null {
  if (!Array.isArray(value) || value.length > TASK_TEACH_MAX_STEPS) return null;
  const steps: TaskTeachStep[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    const step = taskTeachStepFrom(entry);
    if (!step || ids.has(step.id)) return null;
    ids.add(step.id);
    steps.push(step);
  }
  return steps;
}

export function taskTeachParametersFrom(value: unknown, steps: readonly TaskTeachStep[]): TaskTeachParameter[] | null {
  if (!Array.isArray(value) || value.length > TASK_TEACH_MAX_PARAMETERS) return null;
  const parameters: TaskTeachParameter[] = [];
  const names = new Set<string>();
  for (const entry of value) {
    const parameter = taskTeachParameterFrom(entry);
    if (!parameter || names.has(parameter.name)) return null;
    names.add(parameter.name);
    parameters.push(parameter);
  }
  return steps.every((step) => step.kind !== "type" || names.has(step.parameter)) ? parameters : null;
}

export function encodeTaskTeachMacro(macro: TaskTeachMacro): string {
  return JSON.stringify({ steps: macro.steps, parameters: macro.parameters });
}

export function readTaskTeachMacro(value: unknown): TaskTeachMacro | null {
  if (!isString(value) || !value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isDynamicRecord(parsed)) return null;
  const steps = taskTeachStepsFrom(parsed.steps);
  const parameters = steps ? taskTeachParametersFrom(parsed.parameters, steps) : null;
  return steps && parameters ? { steps, parameters } : null;
}

export function taskTeachRunReportFrom(value: unknown): TaskTeachRunReport | null {
  if (!isString(value) || !value.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isDynamicRecord(parsed)) return null;
  const report = parsed.taskReport;
  if (!isDynamicRecord(report) || !Array.isArray(report.steps) || !Array.isArray(report.repairs)) return null;
  const steps: TaskTeachStepRun[] = [];
  for (const entry of report.steps) {
    if (!isDynamicRecord(entry) || !text(entry.id, ID_CHARACTERS)) return null;
    if (!isOneOf(["done", "fallback", "failed", "skipped"] as const, entry.status)) return null;
    if (entry.via !== undefined && !isOneOf(TASK_TEACH_SELECTOR_KINDS, entry.via)) return null;
    steps.push({ id: entry.id, status: entry.status, ...(entry.via === undefined ? {} : { via: entry.via }) });
  }
  const repairs: TaskTeachRepair[] = [];
  for (const entry of report.repairs) {
    const target = isDynamicRecord(entry) ? taskTeachTargetFrom(entry.target) : null;
    if (!isDynamicRecord(entry) || !text(entry.id, ID_CHARACTERS) || !target) return null;
    repairs.push({ id: entry.id, target });
  }
  return { steps, repairs };
}

export interface TaskTeachRunProgress {
  workflowId: string;
  runId: string;
  report: TaskTeachRunReport;
  current: string | null;
}

export function taskTeachStepOutput(values: Readonly<Record<string, string>>, report: TaskTeachRunReport): string {
  return JSON.stringify({ taskValues: values, taskReport: report });
}

function lastJsonRecord(text: string): DynamicRecord | null {
  for (let start = text.lastIndexOf("{"); start >= 0; start = text.lastIndexOf("{", start - 1)) {
    try {
      const parsed = JSON.parse(text.slice(start));
      if (isDynamicRecord(parsed)) return parsed;
    } catch {}
    if (start === 0) break;
  }
  return null;
}

export function taskTeachValuesFrom(input: string, parameters: readonly TaskTeachParameter[]): Record<string, string> {
  const record = lastJsonRecord(input.trim());
  const source = record && isDynamicRecord(record.taskValues) ? record.taskValues : record;
  const values: Record<string, string> = {};
  if (!source) return values;
  for (const parameter of parameters) {
    if (parameter.type === "secret") continue;
    const value = source[parameter.name];
    if (isString(value)) values[parameter.name] = value;
    else if (isFiniteNumber(value) || isBoolean(value)) values[parameter.name] = String(value);
  }
  return values;
}

export interface TaskTeachRunInput {
  workflowId: string;
  requestId: string;
  values: Record<string, string>;
}

export interface TaskTeachRepairInput {
  workflowId: string;
  runId: string;
}

export interface TaskTeachRepaired {
  revision: number;
  repaired: number;
}
