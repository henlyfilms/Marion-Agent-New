import { isDynamicRecord } from "./runtime-values";

export const MAC_STEPS_SETTINGS = ["ask", "without"] as const;
export type MacStepsSetting = (typeof MAC_STEPS_SETTINGS)[number];

export const MAC_STEP_LIMITS = {
  command: 4_000,
  folder: 1_000,
  reason: 500,
  output: 8_000,
  agentId: 128,
  agentName: 200,
  open: 20,
  openPerAgent: 5,
} as const;

export const MAC_STEP_OUTCOMES = ["finished", "timed_out", "stopped", "not_started", "unknown"] as const;
export type MacStepOutcome = (typeof MAC_STEP_OUTCOMES)[number];

export const MAC_STEP_STATES = ["open", "changed", "running"] as const;
export type MacStepState = (typeof MAC_STEP_STATES)[number];

export interface MacStepRequest {
  id: string;
  agentId: string;
  agentName: string;
  command: string;
  folder: string | null;
  reason: string;
}

export interface MacStep extends MacStepRequest {
  computerId: string;
  computerName: string;
  state: MacStepState;
}

export interface MacStepResult {
  outcome: MacStepOutcome;
  exitCode: number | null;
  output: string;
  outputCut: boolean;
}

export type MacStepAnswer = { type: "declined" } | { type: "ran"; result: MacStepResult };

export interface MacStepRef {
  computerId: string;
  id: string;
}

export interface AnswerMacStepInput extends MacStepRef {
  command: string;
  folder: string | null;
  allow: boolean;
}

export interface SetMacStepsInput {
  computerId: string;
  setting: MacStepsSetting;
}

const STEP_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const COMPUTER_ID_LIMIT = 80;
const FOLDER_START = /^(?:\/|~$|~\/)/u;

const BROKEN_UNICODE = /\p{Surrogate}/u;

function isExactText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= limit &&
    !value.includes("\0") &&
    !BROKEN_UNICODE.test(value)
  );
}

export function isMacStepCommand(value: unknown): value is string {
  return isExactText(value, MAC_STEP_LIMITS.command);
}

export function isMacStepFolder(value: unknown): value is string {
  return isExactText(value, MAC_STEP_LIMITS.folder) && FOLDER_START.test(value);
}

export function isMacStepReason(value: unknown): value is string {
  return isExactText(value, MAC_STEP_LIMITS.reason);
}

export function isMacStepId(value: unknown): value is string {
  return typeof value === "string" && STEP_ID.test(value);
}

export function sameMacStepText(
  a: Pick<MacStepRequest, "command" | "folder">,
  b: Pick<MacStepRequest, "command" | "folder">,
): boolean {
  return a.command === b.command && a.folder === b.folder;
}

export function isMacStepsSetting(value: unknown): value is MacStepsSetting {
  return MAC_STEPS_SETTINGS.some((setting) => setting === value);
}

export function decodeMacStepRequest(value: unknown): MacStepRequest | null {
  if (!isDynamicRecord(value)) return null;
  const { id, agentId, agentName, command, folder, reason } = value;
  if (
    !isMacStepId(id) ||
    !isExactText(agentId, MAC_STEP_LIMITS.agentId) ||
    !isExactText(agentName, MAC_STEP_LIMITS.agentName) ||
    !isMacStepCommand(command) ||
    !(folder === null || isMacStepFolder(folder)) ||
    !isMacStepReason(reason)
  )
    return null;
  return { id, agentId, agentName, command, folder, reason };
}

function decodeResult(value: unknown): MacStepResult | null {
  if (!isDynamicRecord(value)) return null;
  const { exitCode, output, outputCut } = value;
  const outcome = MAC_STEP_OUTCOMES.find((known) => known === value.outcome);
  if (
    outcome === undefined ||
    !(exitCode === null || (typeof exitCode === "number" && Number.isInteger(exitCode))) ||
    typeof output !== "string" ||
    output.length > MAC_STEP_LIMITS.output ||
    typeof outputCut !== "boolean"
  )
    return null;
  return { outcome, exitCode, output, outputCut };
}

export function decodeMacStepAnswer(value: unknown): MacStepAnswer | null {
  if (!isDynamicRecord(value)) return null;
  if (value.type === "declined") return { type: "declined" };
  const result = value.type === "ran" ? decodeResult(value.result) : null;
  return result && { type: "ran", result };
}

export function decodeMacStep(value: unknown): MacStep | null {
  const request = decodeMacStepRequest(value);
  if (!request || !isDynamicRecord(value)) return null;
  const { computerId, computerName } = value;
  const state = MAC_STEP_STATES.find((known) => known === value.state);
  if (typeof computerId !== "string" || typeof computerName !== "string" || state === undefined) return null;
  return { ...request, computerId, computerName, state };
}

export function decodeMacStepRef(value: unknown): MacStepRef {
  if (!isDynamicRecord(value) || !isExactText(value.computerId, COMPUTER_ID_LIMIT) || !isMacStepId(value.id))
    throw new Error("A step on this Mac needs a computer and an id.");
  return { computerId: value.computerId, id: value.id };
}

export function decodeAnswerMacStepInput(value: unknown): AnswerMacStepInput {
  const ref = decodeMacStepRef(value);
  if (
    !isDynamicRecord(value) ||
    !isMacStepCommand(value.command) ||
    !(value.folder === null || isMacStepFolder(value.folder)) ||
    typeof value.allow !== "boolean"
  )
    throw new Error("An answer to a step needs the command, the folder and a decision.");
  return { ...ref, command: value.command, folder: value.folder, allow: value.allow };
}

export function decodeSetMacStepsInput(value: unknown): SetMacStepsInput {
  if (!isDynamicRecord(value) || !isExactText(value.computerId, COMPUTER_ID_LIMIT) || !isMacStepsSetting(value.setting))
    throw new Error("The choice about steps on this Mac is not valid.");
  return { computerId: value.computerId, setting: value.setting };
}
