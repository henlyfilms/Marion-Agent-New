import {
  type AgentProviderRef,
  agentProviderDescriptor,
  isAgentProviderRef,
  isKnownAgentProvider,
} from "./agent-providers";
import { INPUT_LIMITS } from "./input-limits";
import { type AgentModelId, type AgentModelListing, isAgentModel } from "./ipc-agent-identity";
import { isBoundedString } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord } from "./runtime-values";

const MODEL_VISIBILITY_LIMIT = 10_000;

interface ProviderModelEntry {
  id: AgentModelId;
  name: string;
}

export interface ProviderModelVisibility {
  provider: AgentProviderRef;
  models: ProviderModelEntry[];
  shown: AgentModelId[];
  changed: boolean;
}

export interface ProviderModelVisibilityChange {
  provider: AgentProviderRef;
  shown: AgentModelId[] | null;
}

export interface AgentModelListingEntry {
  provider: AgentProviderRef;
  id: AgentModelId;
  listing: AgentModelListing;
}

function isModelIdList(value: unknown): value is AgentModelId[] {
  return Array.isArray(value) && value.length <= MODEL_VISIBILITY_LIMIT && value.every(isAgentModel);
}

function isProviderModelEntry(value: unknown): value is ProviderModelEntry {
  return isDynamicRecord(value) && isAgentModel(value.id) && isBoundedString(value.name, INPUT_LIMITS.modelName);
}

export function parseProviderModelVisibilityProvider(value: unknown): AgentProviderRef {
  if (!isAgentProviderRef(value)) throw new Error("Provider is required.");
  return value;
}

export function parseProviderModelVisibilityChange(value: unknown): ProviderModelVisibilityChange {
  if (!isDynamicRecord(value) || !isAgentProviderRef(value.provider)) throw new Error("Invalid model list.");
  if (value.shown === null) return { provider: value.provider, shown: null };
  if (!isModelIdList(value.shown)) throw new Error("Invalid model list.");
  return { provider: value.provider, shown: [...new Set(value.shown)] };
}

export function decodeProviderModelVisibility(value: unknown): ProviderModelVisibility {
  if (
    !isDynamicRecord(value) ||
    !isAgentProviderRef(value.provider) ||
    !Array.isArray(value.models) ||
    value.models.length > MODEL_VISIBILITY_LIMIT ||
    !value.models.every(isProviderModelEntry) ||
    !isModelIdList(value.shown) ||
    !isBoolean(value.changed)
  )
    throw new Error("Invalid model list.");
  return {
    provider: value.provider,
    models: value.models.map((model) => ({ id: model.id, name: model.name })),
    shown: value.shown,
    changed: value.changed,
  };
}

export interface AgentSteeringModel {
  provider: AgentProviderRef;
  id: AgentModelId;
}

export function withWorkspaceOnlyLimit<
  Model extends { provider: AgentProviderRef; workspaceOnlyUnavailable?: boolean },
>(models: readonly Model[], limited: boolean): Model[] {
  return models.map((model) => {
    const unavailable =
      limited &&
      isKnownAgentProvider(model.provider) &&
      agentProviderDescriptor(model.provider).workspaceEnforcement === "confined-process";
    if (unavailable) return { ...model, workspaceOnlyUnavailable: true };
    return model.workspaceOnlyUnavailable === undefined ? model : { ...model, workspaceOnlyUnavailable: false };
  });
}
