import { isOneOf } from "./runtime-values";

export const AGENT_ROLE_MODES = ["builder", "reporter", "builder_reporter"] as const;
export type AgentRoleMode = (typeof AGENT_ROLE_MODES)[number];
export const DEFAULT_AGENT_ROLE_MODE: AgentRoleMode = "builder_reporter";

export function isAgentRoleMode(value: unknown): value is AgentRoleMode {
  return isOneOf(AGENT_ROLE_MODES, value);
}

export function resolveAgentRoleMode(agent: { readonly roleMode?: AgentRoleMode | undefined }): AgentRoleMode {
  return agent.roleMode ?? DEFAULT_AGENT_ROLE_MODE;
}

export function agentEditsProjects(agent: { readonly roleMode?: AgentRoleMode | undefined }): boolean {
  return resolveAgentRoleMode(agent) !== "reporter";
}

export function agentDispatchesBuilders(agent: { readonly roleMode?: AgentRoleMode | undefined }): boolean {
  return resolveAgentRoleMode(agent) !== "builder";
}
