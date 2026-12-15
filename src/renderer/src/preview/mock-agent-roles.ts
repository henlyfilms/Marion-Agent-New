import type { AgentRoleMode } from "@marion/contracts/ipc";

const PREVIEW_ROLE_MODES: Readonly<Record<string, AgentRoleMode>> = {
  chief: "reporter",
  research: "builder_reporter",
  sales: "builder",
};

export function withPreviewRoleMode<T extends { id: string; roleMode?: AgentRoleMode | undefined }>(agent: T): T {
  const roleMode = agent.roleMode ?? PREVIEW_ROLE_MODES[agent.id];
  return roleMode ? { ...agent, roleMode } : agent;
}
