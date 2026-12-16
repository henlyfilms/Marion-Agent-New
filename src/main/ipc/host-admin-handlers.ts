import {
  decodeMachineAlertSettings,
  hostAgentMemoryLimit,
  hostBrowsingMemory,
  hostMemoryReview,
  hostRemoteChatContent,
  hostSkillLearning,
  isClaudeCompactWindowTokens,
  isGeminiBatchKeyInput,
  isGeminiReservePercent,
  isPromptCacheTtl,
  isProviderEnvironmentProvider,
  isSkillLearningMode,
  PROVIDER_ENVIRONMENT_LIMITS,
  type PromptCacheTtl,
  type ProviderEnvironmentProvider,
  type ProviderEnvironmentUpdate,
  type ProviderEnvironmentVariableInput,
  parseHostTurnLimitsInput,
  parseProviderModelVisibilityChange,
  parseProviderModelVisibilityProvider,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { AgentMemoryLimitSetting } from "../agent-memory-limit-preference-store";
import type { BrowsingMemoryPreferenceStore } from "../browsing-memory-preference-store";
import type { CacheExpiryCompactionControl } from "../cache-expiry-compaction-preference-store";
import type { ClaudeCompactWindowControl } from "../claude-compact-window-preference-store";
import type { ClaudeUserSetupControl } from "../claude-user-setup-preference-store";
import type { GeminiBatchKeyControl } from "../gemini-batch-key";
import type { GeminiReserveControl } from "../gemini-reserve-preference-store";
import type { HostTurnLimitsPreferenceStore } from "../host-turn-limits-preference-store";
import type { MachineAlertMonitor } from "../machine-alerts";
import type { MemoryReviewPreferenceStore } from "../memory-review-preference-store";
import type { ModelVisibility } from "../model-visibility";
import type { PromptCacheTtlPreferenceStore } from "../prompt-cache-ttl-preference-store";
import type { ProviderEnvironmentControl } from "../provider-environment-store";
import type { RemoteChatContentPreferenceStore } from "../remote-chat-content-preference-store";
import { parseServerPersonality, type ServerPersonalityPreferenceStore } from "../server-personality-preference-store";
import { parseServerTimezone, type ServerTimezonePreferenceStore } from "../server-timezone-preference-store";
import type { SkillLearningPreferenceStore } from "../skill-learning-preference-store";
import { parseAgentMemoryLimitPreference, parseMemoryReviewPreference } from "./app-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { isObject } from "./validation";

interface HostAdminIpcDependencies {
  serverTimezone: Pick<ServerTimezonePreferenceStore, "get" | "set">;
  hostTurnLimits: Pick<HostTurnLimitsPreferenceStore, "get" | "set">;
  serverPersonality: Pick<ServerPersonalityPreferenceStore, "get" | "set">;
  agentMemoryLimit: AgentMemoryLimitSetting;
  memoryReview: MemoryReviewPreferenceStore;
  skillLearning: SkillLearningPreferenceStore;
  browsingMemory: BrowsingMemoryPreferenceStore;
  remoteChatContent: RemoteChatContentPreferenceStore;
  machineAlerts: Pick<MachineAlertMonitor, "alerts" | "setAlerts" | "canBeResponsible">;
  promptCacheTtl: Pick<PromptCacheTtlPreferenceStore, "get" | "set">;
  claudeUserSetup: ClaudeUserSetupControl;
  cacheExpiryCompaction: CacheExpiryCompactionControl;
  claudeCompactWindow: ClaudeCompactWindowControl;
  geminiReserve: GeminiReserveControl;
  geminiBatchKey: Pick<GeminiBatchKeyControl, "status" | "set">;
  providerEnvironment: Pick<ProviderEnvironmentControl, "get" | "set">;
  modelVisibility: Pick<ModelVisibility, "settings" | "set">;
}

export function hostAdminIpcHandlers({
  serverTimezone,
  hostTurnLimits,
  serverPersonality,
  agentMemoryLimit,
  memoryReview,
  skillLearning,
  browsingMemory,
  remoteChatContent,
  machineAlerts,
  promptCacheTtl,
  claudeUserSetup,
  cacheExpiryCompaction,
  claudeCompactWindow,
  geminiReserve,
  geminiBatchKey,
  providerEnvironment,
  modelVisibility,
}: HostAdminIpcDependencies): Pick<IpcGroupHandlers, "hostAdmin"> {
  return {
    hostAdmin: {
      getTimezone: scopedQueryHandler(() => serverTimezone.get()),
      setTimezone: scopedHandler(parseServerTimezone, (timezone) => runCauseEffect(serverTimezone.set(timezone))),
      getTurnLimits: scopedQueryHandler(() => hostTurnLimits.get()),
      setTurnLimits: scopedHandler(parseHostTurnLimitsInput, (input) => runCauseEffect(hostTurnLimits.set(input))),
      getPersonality: scopedQueryHandler(() => serverPersonality.get()),
      setPersonality: scopedHandler(parseServerPersonality, (personality) =>
        runCauseEffect(serverPersonality.set(personality)),
      ),
      getAgentMemoryLimit: scopedQueryHandler(() => hostAgentMemoryLimit(agentMemoryLimit.get())),
      setAgentMemoryLimit: scopedHandler(parseMemoryLimitCount, async (limit) =>
        hostAgentMemoryLimit(await runCauseEffect(agentMemoryLimit.set(parseAgentMemoryLimitPreference({ limit })))),
      ),
      getMemoryReview: scopedQueryHandler(() => hostMemoryReview(memoryReview.get())),
      setMemoryReview: scopedHandler(parseMemoryReviewCount, async (interval) =>
        hostMemoryReview(await runCauseEffect(memoryReview.set(parseMemoryReviewPreference({ interval })))),
      ),
      getSkillLearning: scopedQueryHandler(() => hostSkillLearning(skillLearning.get())),
      setSkillLearning: scopedHandler(parseSkillLearningText, async (mode) => {
        if (!isSkillLearningMode(mode)) throw new Error("Skill learning mode is required.");
        return hostSkillLearning(await runCauseEffect(skillLearning.set({ mode })));
      }),
      getBrowsingMemory: scopedQueryHandler(() => hostBrowsingMemory(browsingMemory.get())),
      setBrowsingMemory: scopedHandler(parseBrowsingMemoryEnabled, async (enabled) =>
        hostBrowsingMemory(await runCauseEffect(browsingMemory.set({ enabled }))),
      ),
      getRemoteChatContent: scopedQueryHandler(() => hostRemoteChatContent(remoteChatContent.get())),
      setRemoteChatContent: scopedHandler(parseRemoteChatContentEnabled, async (enabled) =>
        hostRemoteChatContent(await runCauseEffect(remoteChatContent.set({ enabled }))),
      ),
      getMachineAlerts: scopedQueryHandler(() => machineAlerts.alerts()),
      setMachineAlerts: scopedHandler(decodeMachineAlertSettings, (settings) => {
        if (!machineAlerts.canBeResponsible(settings.responsibleMemberId))
          throw new Error(sourceText("error.team.machineAlertMemberInvalid"));
        return runCauseEffect(machineAlerts.setAlerts(settings));
      }),
      getPromptCacheTtl: scopedQueryHandler(() => promptCacheTtl.get()),
      setPromptCacheTtl: scopedHandler(parsePromptCacheTtl, (ttl) => runCauseEffect(promptCacheTtl.set(ttl))),
      getClaudeUserSetup: scopedQueryHandler(() => claudeUserSetup.get()),
      setClaudeUserSetup: scopedHandler(parseClaudeUserSetup, (enabled) =>
        runCauseEffect(claudeUserSetup.set(enabled)),
      ),
      getCacheExpiryCompaction: scopedQueryHandler(() => cacheExpiryCompaction.get()),
      setCacheExpiryCompaction: scopedHandler(parseCacheExpiryCompaction, (enabled) =>
        runCauseEffect(cacheExpiryCompaction.set(enabled)),
      ),
      getClaudeCompactWindow: scopedQueryHandler(() => claudeCompactWindow.get()),
      setClaudeCompactWindow: scopedHandler(parseClaudeCompactWindow, (tokens) =>
        runCauseEffect(claudeCompactWindow.set(tokens)),
      ),
      getGeminiReserve: scopedQueryHandler(() => geminiReserve.get()),
      setGeminiReserve: scopedHandler(parseGeminiReserve, (percent) => runCauseEffect(geminiReserve.set(percent))),
      getGeminiBatchKey: scopedQueryHandler(() => geminiBatchKey.status()),
      setGeminiBatchKey: scopedHandler(parseGeminiBatchKey, (key) => runCauseEffect(geminiBatchKey.set(key))),
      getProviderEnvironment: scopedHandler(parseProviderEnvironmentProvider, (provider) =>
        providerEnvironment.get(provider),
      ),
      setProviderEnvironment: scopedHandler(parseProviderEnvironmentUpdate, (update) =>
        runCauseEffect(providerEnvironment.set(update)),
      ),
      getModelVisibility: scopedHandler(parseProviderModelVisibilityProvider, (provider) =>
        runCauseEffect(modelVisibility.settings(provider)),
      ),
      setModelVisibility: scopedHandler(parseProviderModelVisibilityChange, (change) =>
        runCauseEffect(modelVisibility.set(change)),
      ),
    },
  };
}

function parseClaudeUserSetup(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid Claude setup setting.");
  return value;
}

function parseCacheExpiryCompaction(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid cache expiry compaction setting.");
  return value;
}

function parseGeminiReserve(value: unknown): number {
  if (!isGeminiReservePercent(value)) throw new Error("Invalid Gemini reserve.");
  return value;
}

function parseGeminiBatchKey(value: unknown): string | null {
  if (!isGeminiBatchKeyInput(value)) throw new Error("Invalid Gemini batch key.");
  return value;
}

function parseClaudeCompactWindow(value: unknown): number | null {
  if (!isClaudeCompactWindowTokens(value)) throw new Error("Invalid Claude compaction size.");
  return value;
}

function parseProviderEnvironmentProvider(value: unknown): ProviderEnvironmentProvider {
  if (!isProviderEnvironmentProvider(value)) throw new Error("A provider with variables is required.");
  return value;
}

function parseProviderEnvironmentUpdate(value: unknown): ProviderEnvironmentUpdate {
  if (
    !isObject(value) ||
    !Array.isArray(value.variables) ||
    value.variables.length > PROVIDER_ENVIRONMENT_LIMITS.variables
  )
    throw new Error("Invalid provider variables.");
  const provider = parseProviderEnvironmentProvider(value.provider);
  const variables: ProviderEnvironmentVariableInput[] = value.variables.map((item: unknown) => {
    if (
      !isObject(item) ||
      typeof item.name !== "string" ||
      item.name.length > PROVIDER_ENVIRONMENT_LIMITS.name ||
      typeof item.sensitive !== "boolean" ||
      (item.value !== null && (typeof item.value !== "string" || item.value.length > PROVIDER_ENVIRONMENT_LIMITS.value))
    )
      throw new Error("Invalid provider variables.");
    return { name: item.name, value: item.value, sensitive: item.sensitive };
  });
  return { provider, variables };
}

function parsePromptCacheTtl(value: unknown): PromptCacheTtl {
  if (!isPromptCacheTtl(value)) throw new Error("Prompt cache time is required.");
  return value;
}

function parseMemoryReviewCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Memory review interval is required.");
  return value;
}

function parseSkillLearningText(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 32) throw new Error("Skill learning mode is required.");
  return value;
}

function parseRemoteChatContentEnabled(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error(sourceText("error.team.remoteChatContentRequired"));
  return value;
}

function parseBrowsingMemoryEnabled(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Browsing memory setting is required.");
  return value;
}

function parseMemoryLimitCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new Error("Agent memory limit is required.");
  return value;
}
