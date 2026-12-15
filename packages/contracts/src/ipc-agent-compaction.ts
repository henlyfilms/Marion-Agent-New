import { type AgentRoleMode, agentEditsProjects } from "./ipc-agent-role-mode";
import { isDynamicRecord, isNumber, isOneOf } from "./runtime-values";

export const AGENT_COMPACTION_PRESETS = ["reporter", "builder"] as const;
export type AgentCompactionPreset = (typeof AGENT_COMPACTION_PRESETS)[number];

export type AgentCompaction = { mode: AgentCompactionPreset } | { mode: "custom"; tokens: number };

export const AGENT_COMPACTION_PRESET_LIMITS: Readonly<
  Record<AgentCompactionPreset, { readonly tokens: number; readonly windowShare: number }>
> = {
  reporter: { tokens: 180_000, windowShare: 0.65 },
  builder: { tokens: 400_000, windowShare: 0.75 },
};
export const AGENT_COMPACTION_CUSTOM_MIN_TOKENS = 50_000;
export const AGENT_COMPACTION_CUSTOM_MAX_TOKENS = 1_000_000;
export const AGENT_COMPACTION_CUSTOM_STEP_TOKENS = 10_000;
export const AGENT_COMPACTION_CUSTOM_WINDOW_SHARE = 0.9;
export const AGENT_COMPACTION_UNKNOWN_WINDOW_TOKENS = 200_000;

export function isAgentCompaction(value: unknown): value is AgentCompaction {
  if (!isDynamicRecord(value)) return false;
  if (isOneOf(AGENT_COMPACTION_PRESETS, value.mode)) return Object.keys(value).length === 1;
  return (
    value.mode === "custom" &&
    Object.keys(value).length === 2 &&
    isNumber(value.tokens) &&
    Number.isSafeInteger(value.tokens) &&
    value.tokens >= AGENT_COMPACTION_CUSTOM_MIN_TOKENS &&
    value.tokens <= AGENT_COMPACTION_CUSTOM_MAX_TOKENS
  );
}

export function resolveAgentCompaction(agent: {
  readonly compaction?: AgentCompaction | undefined;
  readonly roleMode?: AgentRoleMode | undefined;
}): AgentCompaction {
  return agent.compaction ?? { mode: agentEditsProjects(agent) ? "builder" : "reporter" };
}

export function agentCompactionTokens(compaction: AgentCompaction, contextWindowTokens: number | null): number {
  const window =
    contextWindowTokens !== null && contextWindowTokens > 0
      ? contextWindowTokens
      : AGENT_COMPACTION_UNKNOWN_WINDOW_TOKENS;
  if (compaction.mode === "custom")
    return Math.min(compaction.tokens, Math.floor(window * AGENT_COMPACTION_CUSTOM_WINDOW_SHARE));
  const { tokens, windowShare } = AGENT_COMPACTION_PRESET_LIMITS[compaction.mode];
  return Math.min(tokens, Math.floor(window * windowShare));
}
