import { isOneOf } from "./runtime-values";

export const AGENT_FAILOVER_POLICIES = ["inherit", "hold", "backup"] as const;
export type AgentFailoverPolicy = (typeof AGENT_FAILOVER_POLICIES)[number];
export const DEFAULT_AGENT_FAILOVER_POLICY: AgentFailoverPolicy = "inherit";

export function isAgentFailoverPolicy(value: unknown): value is AgentFailoverPolicy {
  return isOneOf(AGENT_FAILOVER_POLICIES, value);
}

export function resolveAgentFailoverPolicy(agent: {
  readonly failoverPolicy?: AgentFailoverPolicy | undefined;
}): AgentFailoverPolicy {
  return agent.failoverPolicy ?? DEFAULT_AGENT_FAILOVER_POLICY;
}
