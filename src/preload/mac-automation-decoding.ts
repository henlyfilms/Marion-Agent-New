import {
  MAC_ACCESS_ITEMS,
  MAC_ACCESS_STATES,
  MAC_AUTOMATION_STATUSES,
  MAC_AUTOMATION_TARGETS,
  type MacAccessResult,
  type MacAccessState,
  type MacAutomationResult,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";

function decodeMacAutomationResult(value: unknown): MacAutomationResult {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(MAC_AUTOMATION_TARGETS, value.target) ||
    !isOneOf(MAC_AUTOMATION_STATUSES, value.status)
  ) {
    throw new Error("Invalid Automation answer.");
  }
  return { target: value.target, status: value.status };
}

export function decodeMacAutomationResults(value: unknown): MacAutomationResult[] {
  if (!Array.isArray(value)) throw new Error("Invalid Automation answers.");
  return value.map(decodeMacAutomationResult);
}

export function decodeMacAccessResult(value: unknown): MacAccessResult {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(MAC_ACCESS_ITEMS, value.item) ||
    !isOneOf(MAC_AUTOMATION_STATUSES, value.status)
  ) {
    throw new Error("Invalid Mac access answer.");
  }
  return { item: value.item, status: value.status };
}

export function decodeMacAccessState(value: unknown): MacAccessState {
  if (!isOneOf(MAC_ACCESS_STATES, value)) throw new Error("Invalid Mac access state.");
  return value;
}
