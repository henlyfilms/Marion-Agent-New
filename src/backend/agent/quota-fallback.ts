import {
  type AgentModelChoice,
  type AgentReasoningEffort,
  isModelDefaultProvider,
  type ModelDefaultProvider,
  type ModelDefaults,
  QUOTA_FALLBACK_CHAIN,
  quotaFallbackModel,
} from "@openbot/contracts/ipc";

export interface QuotaFallbackCandidate {
  choice: AgentModelChoice;
  provider: ModelDefaultProvider;
  effort: AgentReasoningEffort;
}

export interface QuotaFallbackState {
  ready(choice: AgentModelChoice): boolean;
  resetsAt(choice: AgentModelChoice): number | null;
}

export interface ExhaustedProvider {
  provider: ModelDefaultProvider;
  model: string;
  resetsAt: number | null;
}

export type QuotaFallbackDecision =
  | { kind: "stay" }
  | { kind: "switch"; candidate: QuotaFallbackCandidate }
  | { kind: "exhausted"; providers: ExhaustedProvider[] };

export interface QuotaFallbackInput {
  current: AgentModelChoice;
  currentLimited: boolean;
  defaults: ModelDefaults;
  state: QuotaFallbackState;
}

export function quotaFallbackCandidates(current: AgentModelChoice, defaults: ModelDefaults): QuotaFallbackCandidate[] {
  return QUOTA_FALLBACK_CHAIN.filter((step) => step.provider !== current.provider).map((step) => ({
    choice: { provider: step.provider, model: quotaFallbackModel(step, defaults) },
    provider: step.provider,
    effort: step.effort,
  }));
}

export function decideQuotaFallback(input: QuotaFallbackInput): QuotaFallbackDecision {
  const { current, defaults, state } = input;
  if (!defaults.quotaFallback || !isModelDefaultProvider(current.provider) || !input.currentLimited)
    return { kind: "stay" };
  const candidates = quotaFallbackCandidates(current, defaults);
  const next = candidates.find((candidate) => state.ready(candidate.choice));
  if (next) return { kind: "switch", candidate: next };
  return {
    kind: "exhausted",
    providers: [
      { provider: current.provider, model: current.model, resetsAt: state.resetsAt(current) },
      ...candidates.map((candidate) => ({
        provider: candidate.provider,
        model: candidate.choice.model,
        resetsAt: state.resetsAt(candidate.choice),
      })),
    ],
  };
}
