import {
  type AgentReasoningEffort,
  type ClientAgentModelOption,
  type ClientAgentSummary,
  isKnownAgentProvider,
  type ModelDefaultProvider,
  type ModelDefaults,
  modelLabelOrId,
  providerDefaultEffort,
  resolveAgentRuntime,
} from "@marion/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@marion/i18n";
import type { AgentRuntimeDefaultsView } from "@marion/ui/features/conversation/AgentSettingsPanel";
import { createSignal, onSettled } from "solid-js";
import { settingsPort } from "./settings-port";

export const EFFORT_LABEL = {
  none: "provider.effort.none",
  minimal: "provider.effort.minimal",
  low: "provider.effort.low",
  medium: "provider.effort.medium",
  high: "provider.effort.high",
  xhigh: "provider.effort.xhigh",
  max: "provider.effort.max",
  ultra: "provider.effort.ultra",
} as const satisfies Record<AgentReasoningEffort, AppTextKey>;

const BUILDER_EFFORT_PROVIDERS: ReadonlySet<ModelDefaultProvider> = new Set(["codex", "claude"]);

export function builderTakesEffort(provider: ModelDefaultProvider): boolean {
  return BUILDER_EFFORT_PROVIDERS.has(provider);
}

export function createModelDefaults(): () => ModelDefaults | null {
  const [defaults, setDefaults] = createSignal<ModelDefaults | null>(null);
  onSettled(() => {
    let active = true;
    const port = settingsPort();
    void port
      .getModelDefaults()
      .then((loaded) => {
        if (active) setDefaults(loaded);
      })
      .catch(() => undefined);
    const unsubscribe = port.onModelDefaults((next) => setDefaults(next));
    return () => {
      active = false;
      unsubscribe();
    };
  });
  return defaults;
}

export function agentRuntimeDefaultsView(
  agent: Pick<
    ClientAgentSummary,
    "provider" | "model" | "reasoningEffort" | "followsDefaultModel" | "followsDefaultEffort"
  >,
  defaults: ModelDefaults,
  models: readonly ClientAgentModelOption[],
  t: AppTranslate,
): AgentRuntimeDefaultsView | undefined {
  const provider = agent.provider;
  if (!isKnownAgentProvider(provider)) return undefined;
  const resolved = resolveAgentRuntime({ ...agent, provider }, defaults);
  const defaultModel = defaults.providers[defaults.provider].model;
  return {
    followsDefaultModel: resolved.followsDefaultModel,
    effortSource: resolved.source,
    defaultModelName: modelLabelOrId(
      defaultModel,
      models.find((model) => model.provider === defaults.provider && model.id === defaultModel)?.name,
    ),
    defaultEffortName: t(EFFORT_LABEL[providerDefaultEffort(defaults, provider)]),
  };
}
