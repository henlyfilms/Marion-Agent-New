import type { AgentProviderId } from "./agent-providers";
import { type AgentModelId, type AgentReasoningEffort, isAgentModel, isReasoningEffort } from "./ipc-agent-identity";
import { isBoolean, isDynamicRecord, isOneOf } from "./runtime-values";

export const MODEL_DEFAULT_PROVIDERS = ["codex", "antigravity", "claude"] as const;
export type ModelDefaultProvider = (typeof MODEL_DEFAULT_PROVIDERS)[number];

export function isModelDefaultProvider(value: unknown): value is ModelDefaultProvider {
  return isOneOf(MODEL_DEFAULT_PROVIDERS, value);
}

interface ProviderModelDefault {
  model: AgentModelId;
  effort: AgentReasoningEffort;
}

export interface ModelDefaults {
  provider: ModelDefaultProvider;
  providers: Record<ModelDefaultProvider, ProviderModelDefault>;
  quotaFallback: boolean;
}

export const BUILT_IN_REASONING_EFFORT: AgentReasoningEffort = "medium";

export const DEFAULT_MODEL_DEFAULTS: ModelDefaults = {
  provider: "codex",
  providers: {
    codex: { model: "gpt-6.3-astra", effort: "medium" },
    antigravity: { model: "gemini-4-neon", effort: "medium" },
    claude: { model: "claude-opus-5-6", effort: "medium" },
  },
  quotaFallback: true,
};

const MODEL_ID = /^(claude|gemini|gpt)-(\d[\d.]*|[a-z]+)((?:-[a-z\d.]+)*)$/;

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function readableModelId(id: string): string {
  const match = MODEL_ID.exec(id);
  if (!match) return id;
  const [, family = "", first = "", rest = ""] = match;
  const parts = [first, ...rest.split("-").filter(Boolean)].filter((part) => !/^\d{6,}$/.test(part));
  const words = parts
    .join("-")
    .replace(/(?<=^|-)(\d+)-(\d+)(?=-|$)/, "$1.$2")
    .split("-")
    .map(titleCase)
    .join(" ");
  return family === "gpt" ? `GPT-${words}` : `${titleCase(family)} ${words}`;
}

export function modelLabelOrId(id: string, listedName?: string | undefined): string {
  return listedName ?? readableModelId(id);
}

export interface QuotaFallbackStep {
  provider: ModelDefaultProvider;
  model: AgentModelId | null;
  effort: AgentReasoningEffort;
}

export const QUOTA_FALLBACK_CHAIN: readonly QuotaFallbackStep[] = [
  { provider: "codex", model: null, effort: "medium" },
  { provider: "antigravity", model: "gemini-4-neon", effort: "medium" },
  { provider: "claude", model: "claude-sonnet-5-5", effort: "medium" },
];

export function quotaFallbackModel(step: QuotaFallbackStep, defaults: ModelDefaults): AgentModelId {
  return step.model ?? defaults.providers[step.provider].model;
}

export interface ModelDefaultsChange {
  provider?: ModelDefaultProvider;
  providers?: Partial<Record<ModelDefaultProvider, Partial<ProviderModelDefault>>>;
  quotaFallback?: boolean;
}

export function applyModelDefaultsChange(current: ModelDefaults, change: ModelDefaultsChange): ModelDefaults {
  const providers = { ...current.providers };
  for (const provider of MODEL_DEFAULT_PROVIDERS) {
    const patch = change.providers?.[provider];
    if (patch) providers[provider] = { ...providers[provider], ...patch };
  }
  return {
    provider: change.provider ?? current.provider,
    providers,
    quotaFallback: change.quotaFallback ?? current.quotaFallback,
  };
}

function decodeProviderModelDefault(value: unknown, fallback: ProviderModelDefault): ProviderModelDefault {
  if (!isDynamicRecord(value)) return { ...fallback };
  return {
    model: isAgentModel(value.model) ? value.model : fallback.model,
    effort: isReasoningEffort(value.effort) ? value.effort : fallback.effort,
  };
}

export function decodeModelDefaults(value: unknown): ModelDefaults | null {
  if (!isDynamicRecord(value)) return null;
  const providers = isDynamicRecord(value.providers) ? value.providers : {};
  return {
    provider: isModelDefaultProvider(value.provider) ? value.provider : DEFAULT_MODEL_DEFAULTS.provider,
    providers: {
      codex: decodeProviderModelDefault(providers.codex, DEFAULT_MODEL_DEFAULTS.providers.codex),
      antigravity: decodeProviderModelDefault(providers.antigravity, DEFAULT_MODEL_DEFAULTS.providers.antigravity),
      claude: decodeProviderModelDefault(providers.claude, DEFAULT_MODEL_DEFAULTS.providers.claude),
    },
    quotaFallback: isBoolean(value.quotaFallback) ? value.quotaFallback : DEFAULT_MODEL_DEFAULTS.quotaFallback,
  };
}

export function isModelDefaults(value: unknown): value is ModelDefaults {
  if (!isDynamicRecord(value) || !isModelDefaultProvider(value.provider) || !isBoolean(value.quotaFallback))
    return false;
  const providers = value.providers;
  if (!isDynamicRecord(providers)) return false;
  return MODEL_DEFAULT_PROVIDERS.every((provider) => {
    const entry = providers[provider];
    return isDynamicRecord(entry) && isAgentModel(entry.model) && isReasoningEffort(entry.effort);
  });
}

export function isModelDefaultsChange(value: unknown): value is ModelDefaultsChange {
  if (!isDynamicRecord(value)) return false;
  if (value.provider !== undefined && !isModelDefaultProvider(value.provider)) return false;
  if (value.quotaFallback !== undefined && !isBoolean(value.quotaFallback)) return false;
  if (value.providers === undefined) return true;
  const providers = value.providers;
  if (!isDynamicRecord(providers)) return false;
  return Object.entries(providers).every(
    ([provider, entry]) =>
      isModelDefaultProvider(provider) &&
      isDynamicRecord(entry) &&
      (entry.model === undefined || isAgentModel(entry.model)) &&
      (entry.effort === undefined || isReasoningEffort(entry.effort)),
  );
}

export function providerDefaultEffort(defaults: ModelDefaults, provider: AgentProviderId): AgentReasoningEffort {
  return isModelDefaultProvider(provider) ? defaults.providers[provider].effort : BUILT_IN_REASONING_EFFORT;
}

const AGENT_EFFORT_SOURCES = ["agent_override", "provider_default"] as const;
export type AgentEffortSource = (typeof AGENT_EFFORT_SOURCES)[number];

export interface AgentRuntimeFields {
  provider: AgentProviderId;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  followsDefaultModel?: boolean | undefined;
  followsDefaultEffort?: boolean | undefined;
}

export interface ResolvedAgentRuntime {
  provider: AgentProviderId;
  model: AgentModelId;
  effort: AgentReasoningEffort;
  source: AgentEffortSource;
  followsDefaultModel: boolean;
}

export function resolveAgentRuntime(agent: AgentRuntimeFields, defaults: ModelDefaults): ResolvedAgentRuntime {
  const followsDefaultModel = agent.followsDefaultModel === true;
  const provider = followsDefaultModel ? defaults.provider : agent.provider;
  const model = followsDefaultModel ? defaults.providers[defaults.provider].model : agent.model;
  const followsDefaultEffort = agent.followsDefaultEffort === true;
  return {
    provider,
    model,
    effort: followsDefaultEffort ? providerDefaultEffort(defaults, provider) : agent.reasoningEffort,
    source: followsDefaultEffort ? "provider_default" : "agent_override",
    followsDefaultModel,
  };
}

export function effortWithin(
  effort: AgentReasoningEffort,
  model: { supportedReasoningEfforts: readonly AgentReasoningEffort[]; defaultReasoningEffort: AgentReasoningEffort },
): AgentReasoningEffort {
  return model.supportedReasoningEfforts.includes(effort) ? effort : model.defaultReasoningEffort;
}
