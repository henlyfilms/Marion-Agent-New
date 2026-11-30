import {
  MAC_ACCESS_ITEMS,
  MAC_AUTOMATION_STATUSES,
  MAC_AUTOMATION_TARGETS,
  type MacAccessResult,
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

function decodeMacAccessResult(value: unknown): MacAccessResult {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(MAC_ACCESS_ITEMS, value.item) ||
    !isOneOf(MAC_AUTOMATION_STATUSES, value.status)
  ) {
    throw new Error("Invalid Mac access answer.");
  }
  return { item: value.item, status: value.status };
}

export function decodeMacAccessResults(value: unknown): MacAccessResult[] {
  if (!Array.isArray(value)) throw new Error("Invalid Mac access answers.");
  return value.map(decodeMacAccessResult);
}
