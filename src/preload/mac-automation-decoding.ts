import {
  APP_SIGNATURE_KINDS,
  LOCAL_SIGNER_STATES,
  LOCAL_SIGNING_FAILURES,
  LOCAL_SIGNING_STEPS,
  type LocalSigningSetupResult,
  type LocalSigningStatus,
  type LocalSigningStep,
  MAC_ACCESS_ITEMS,
  MAC_ACCESS_STATES,
  MAC_ACCESS_STATUSES,
  MAC_AUTOMATION_STATUSES,
  MAC_AUTOMATION_TARGETS,
  MAC_HEALTH_AUTOMATION_APPS,
  MAC_HEALTH_CAPABILITIES,
  MAC_HEALTH_REASONS,
  MAC_HEALTH_STATES,
  type MacAccessResult,
  type MacAccessState,
  type MacAutomationResult,
  type MacHealthDetail,
  type MacPermissionCheck,
  type MacPermissionHealth,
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
    !isOneOf(MAC_ACCESS_STATUSES, value.status)
  ) {
    throw new Error("Invalid Mac access answer.");
  }
  return { item: value.item, status: value.status };
}

export function decodeMacAccessState(value: unknown): MacAccessState {
  if (!isOneOf(MAC_ACCESS_STATES, value)) throw new Error("Invalid Mac access state.");
  return value;
}

function decodeMacHealthDetail(value: unknown): MacHealthDetail {
  if (
    !isDynamicRecord(value) ||
    typeof value.name !== "string" ||
    !isOneOf(MAC_HEALTH_STATES, value.state) ||
    !isOneOf(MAC_HEALTH_REASONS, value.reason)
  ) {
    throw new Error("Invalid Mac permission detail.");
  }
  return { name: value.name, state: value.state, reason: value.reason };
}

function decodeMacPermissionCheck(value: unknown): MacPermissionCheck {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(MAC_HEALTH_CAPABILITIES, value.capability) ||
    !(value.app === null || isOneOf(MAC_HEALTH_AUTOMATION_APPS, value.app)) ||
    !isOneOf(MAC_HEALTH_STATES, value.state) ||
    !isOneOf(MAC_HEALTH_REASONS, value.reason) ||
    !Array.isArray(value.details) ||
    !(value.appVersion === null || typeof value.appVersion === "string")
  ) {
    throw new Error("Invalid Mac permission check.");
  }
  return {
    capability: value.capability,
    app: value.app,
    state: value.state,
    reason: value.reason,
    details: value.details.map(decodeMacHealthDetail),
    appVersion: value.appVersion,
  };
}

export function decodeMacPermissionHealth(value: unknown): MacPermissionHealth {
  if (!isDynamicRecord(value) || typeof value.checkedAt !== "string" || !Array.isArray(value.checks)) {
    throw new Error("Invalid Mac permission health.");
  }
  return { checkedAt: value.checkedAt, checks: value.checks.map(decodeMacPermissionCheck) };
}

export function decodeLocalSigningStatus(value: unknown): LocalSigningStatus {
  if (
    !isDynamicRecord(value) ||
    !isOneOf(LOCAL_SIGNER_STATES, value.signer) ||
    !isOneOf(APP_SIGNATURE_KINDS, value.appSignature) ||
    typeof value.canSetUp !== "boolean"
  ) {
    throw new Error("Invalid local signing state.");
  }
  return { signer: value.signer, appSignature: value.appSignature, canSetUp: value.canSetUp };
}

export function decodeLocalSigningSetupResult(value: unknown): LocalSigningSetupResult {
  if (!isDynamicRecord(value) || !(value.failure === null || isOneOf(LOCAL_SIGNING_FAILURES, value.failure))) {
    throw new Error("Invalid local signing result.");
  }
  return { status: decodeLocalSigningStatus(value.status), failure: value.failure };
}

export function decodeLocalSigningStep(value: unknown): LocalSigningStep {
  if (!isOneOf(LOCAL_SIGNING_STEPS, value)) throw new Error("Invalid local signing step.");
  return value;
}
