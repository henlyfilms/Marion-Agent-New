import {
  type AgentFailoverPolicy,
  type AgentRoleMode,
  resolveAgentFailoverPolicy,
  resolveAgentRoleMode,
} from "@marion/contracts/ipc";

type FailoverWork = "interactive" | "scheduled";

export function effectiveFailoverPolicy(
  agent: { readonly failoverPolicy?: AgentFailoverPolicy | undefined },
  work: FailoverWork,
): AgentFailoverPolicy {
  const policy = resolveAgentFailoverPolicy(agent);
  return policy === "inherit" && work === "scheduled" ? "hold" : policy;
}

export function newAgentFailoverPolicy(roleMode: AgentRoleMode | undefined): AgentFailoverPolicy | undefined {
  return resolveAgentRoleMode({ roleMode }) === "reporter" ? undefined : "hold";
}
