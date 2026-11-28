import type { AgentReasoningEffort } from "../ipc-agent-identity";

export const TEAM_REASONING_EFFORTS_CAPABILITY = "reasoning-efforts-v1";

export const TEAM_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const satisfies readonly AgentReasoningEffort[];
