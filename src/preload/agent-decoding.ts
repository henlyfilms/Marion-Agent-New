import {
  type AccountUsage,
  type AgentMemory,
  type AgentMemorySelectionState,
  type AgentNotificationLevelsSnapshot,
  type AgentRuntimeSnapshot,
  type AgentSessionSettings,
  type AgentStatus,
  type ClientAgentModelOption,
  type ClientAgentSummary,
  type DuplicateAgentResult,
  decodeOptionalAgentAnalytics,
  decodeOptionalHostAnalytics,
  decodeProviderUsageResetOutcome,
  decodeProviderUsageResets,
  type HiddenAgentsSnapshot,
  isAccountUsage,
  isAgentHostSettings,
  isAgentMemory,
  isAgentMemorySelectionState,
  isAgentNotificationLevelsSnapshot,
  isAgentProvider,
  isAgentRuntimeSnapshot,
  isAgentSessionSettings,
  isAgentStatus,
  isClientAgentModelOption,
  isClientAgentSummary,
  isExternalSessionContinueResult,
  isExternalSessionList,
  isExternalSessionThread,
  isExternalSessionTranscript,
  isHiddenAgentsSnapshot,
  isRoutine,
  isRoutineCalendar,
  isRoutineFeed,
  isRoutineRun,
  isRuntimePrompt,
  isSessionList,
  isSharedTable,
  isSidebarLayoutSnapshot,
  isSidebarPinsSnapshot,
  type ProviderApiKeyState,
  type ProviderCodeLoginStart,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
  type SharedTable,
  type SidebarLayoutSnapshot,
  type SidebarPinsSnapshot,
} from "@marion/contracts/ipc";
import { decodeRecord, guardedDecoder, guardedListDecoder } from "@marion/contracts/ipc-decoding";
import { isDynamicRecord, isHttpsUrl, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

export const decodeRoutine = guardedDecoder(isRoutine, "routine response");
export const decodeAgentHostSettingsFromMain = guardedDecoder(isAgentHostSettings, "agent host settings response");
export const decodeRoutines = guardedListDecoder(isRoutine, "routine list response");
export const decodeRoutineRun = guardedDecoder(isRoutineRun, "routine run response");
export const decodeRoutineRuns = guardedListDecoder(isRoutineRun, "routine history response");
export const decodePendingPrompts = guardedListDecoder(isRuntimePrompt, "pending prompts response");
export const decodeAutomationRunCommand = guardedDecoder(isString, "run command response");
export const decodeSideQuestionAnswer = guardedDecoder(isString, "side question answer");
export const decodeRoutineCalendar = guardedDecoder(isRoutineCalendar, "routine calendar response");
export const decodeRoutineFeed = guardedDecoder(isRoutineFeed, "routine feed response");
export const decodeExternalSessionList = guardedDecoder(isExternalSessionList, "external session list response");
export const decodeExternalSessionTranscript = guardedDecoder(isExternalSessionTranscript, "external session response");
export const decodeExternalSessionContinueResult = guardedDecoder(
  isExternalSessionContinueResult,
  "external session continue response",
);
export const decodeExternalSessionThread = guardedDecoder(isExternalSessionThread, "external session thread response");
export const decodeSessionList = guardedDecoder(isSessionList, "session list response");

export function decodeProviderApiKeyState(value: unknown): ProviderApiKeyState {
  if (
    !isDynamicRecord(value) ||
    !isAgentProvider(value.provider) ||
    !isOneOf(["missing", "saved", "unreadable"] as const, value.status)
  ) {
    throw new Error("Invalid provider key state response.");
  }
  return { provider: value.provider, status: value.status };
}

export function decodeProviderCodeLoginStart(value: unknown): ProviderCodeLoginStart {
  if (!isDynamicRecord(value)) throw new Error("Invalid code login response.");
  if (value.kind === "connected") return { kind: "connected" };
  if (!isHttpsUrl(value.verificationUrl) || !isNumber(value.expiresAt)) {
    throw new Error("Invalid code login response.");
  }
  if (value.kind === "paste" || value.kind === "link") {
    return { kind: value.kind, verificationUrl: value.verificationUrl, expiresAt: value.expiresAt };
  }
  if (
    value.kind !== "code" ||
    !isString(value.userCode) ||
    (value.verificationUrlComplete !== undefined && !isHttpsUrl(value.verificationUrlComplete))
  ) {
    throw new Error("Invalid code login response.");
  }
  return {
    kind: "code",
    userCode: value.userCode,
    verificationUrl: value.verificationUrl,
    ...(value.verificationUrlComplete === undefined ? {} : { verificationUrlComplete: value.verificationUrlComplete }),
    expiresAt: value.expiresAt,
  };
}

export function decodeAgentStatusFromMain(value: unknown): AgentStatus {
  if (!isAgentStatus(value)) throw new Error("Invalid agent status response.");
  return value;
}

export function decodeAgentRuntimeSnapshot(value: unknown): AgentRuntimeSnapshot | null {
  if (value !== null && !isAgentRuntimeSnapshot(value)) throw new Error("Invalid agent runtime snapshot response.");
  return value;
}

export function decodeAccountUsageFromMain(value: unknown): AccountUsage {
  if (!isAccountUsage(value)) throw new Error("Invalid agent usage response.");
  return value;
}

export function decodeProviderUsageResetsFromMain(value: unknown): ProviderUsageResets[] {
  const resets = decodeProviderUsageResets(value);
  if (!Array.isArray(value) || resets.length !== value.length)
    throw new Error("Invalid provider usage resets response.");
  return resets;
}

export function decodeProviderUsageResetOutcomeFromMain(value: unknown): ProviderUsageResetOutcome {
  return decodeProviderUsageResetOutcome(value);
}

export function decodeAgentModels(value: unknown): ClientAgentModelOption[] {
  if (!Array.isArray(value) || !value.every(isClientAgentModelOption)) {
    throw new Error("Invalid agent model response.");
  }
  return value;
}

export function decodeAgent(value: unknown): ClientAgentSummary {
  if (!isClientAgentSummary(value)) throw new Error("Invalid agent response.");
  return value;
}

export function decodeAgents(value: unknown): ClientAgentSummary[] {
  if (!Array.isArray(value) || !value.every(isClientAgentSummary)) {
    throw new Error("Invalid agent list response.");
  }
  return value;
}

export function decodeQuitShortcutHint(value: unknown): ClientAgentSummary[] | null {
  return value === null ? null : decodeAgents(value);
}

export function decodeMemory(value: unknown): AgentMemory {
  if (!isAgentMemory(value)) throw new Error("Invalid agent memory response.");
  return value;
}

export function decodeTables(value: unknown): SharedTable[] {
  if (!Array.isArray(value) || !value.every(isSharedTable)) throw new Error("Invalid shared tables response.");
  return value;
}

export function decodeMemories(value: unknown): AgentMemory[] {
  if (!Array.isArray(value) || !value.every(isAgentMemory)) throw new Error("Invalid agent memories response.");
  return value;
}

export function decodeSidebarLayout(value: unknown): SidebarLayoutSnapshot {
  if (!isSidebarLayoutSnapshot(value)) throw new Error("Invalid sidebar layout response.");
  return value;
}

export function decodeDuplicateAgentResultFromMain(value: unknown): DuplicateAgentResult {
  const item = decodeRecord(value, "agent duplication");
  return { agent: decodeAgent(item.agent), layout: decodeSidebarLayout(item.layout) };
}

export function decodeAgentAnalyticsFromMain(value: unknown) {
  return decodeOptionalAgentAnalytics(value);
}

export function decodeHostAnalyticsFromMain(value: unknown) {
  return decodeOptionalHostAnalytics(value);
}

export function decodeMemorySelection(value: unknown): AgentMemorySelectionState {
  if (!isAgentMemorySelectionState(value)) throw new Error("Invalid agent memory selection response.");
  return value;
}

export function decodeOptionalMemorySelection(value: unknown): AgentMemorySelectionState | null {
  return value === null ? null : decodeMemorySelection(value);
}
export function decodeAgentSessionSettingsFromMain(value: unknown): AgentSessionSettings {
  if (!isAgentSessionSettings(value)) throw new Error("Invalid session settings response.");
  return value;
}

export function decodeHiddenAgentsFromMain(value: unknown): HiddenAgentsSnapshot {
  if (!isHiddenAgentsSnapshot(value)) throw new Error("Invalid hidden agents response.");
  return value;
}

export function decodeSidebarPinsFromMain(value: unknown): SidebarPinsSnapshot {
  if (!isSidebarPinsSnapshot(value)) throw new Error("Invalid pinned chats response.");
  return value;
}

export function decodeAgentNotificationLevelsFromMain(value: unknown): AgentNotificationLevelsSnapshot {
  if (!isAgentNotificationLevelsSnapshot(value)) throw new Error("Invalid agent notification levels response.");
  return value;
}
