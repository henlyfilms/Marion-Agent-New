import {
  type AgentModelId,
  type AgentProviderId,
  MODEL_DEFAULT_PROVIDERS,
  type ModelDefaults,
} from "@marion/contracts/ipc";

export function appDefaultModels(defaults: ModelDefaults | null): Partial<Record<AgentProviderId, AgentModelId>> {
  const models: Partial<Record<AgentProviderId, AgentModelId>> = {};
  if (!defaults) return models;
  for (const provider of MODEL_DEFAULT_PROVIDERS) models[provider] = defaults.providers[provider].model;
  return models;
}
