const AGENT_ACCESS_LEVELS = ["none", "view", "chat", "manage"] as const;
export type AgentAccessLevel = (typeof AGENT_ACCESS_LEVELS)[number];

export type AgentAccessLevels = Record<string, AgentAccessLevel>;

export interface AgentAccessRole {
  id: string;
  name: string;
  agents: AgentAccessLevels;
  memberIds: string[];
}

export function agentAccessRank(level: AgentAccessLevel): number {
  return AGENT_ACCESS_LEVELS.indexOf(level);
}
