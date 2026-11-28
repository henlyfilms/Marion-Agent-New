import type { ServerSummary } from "@openbot/contracts/ipc";
import type { AgentSkillsMode } from "./AgentSkillsModal";

export function installedSkillsRequestKey(
  agentKey: string,
  server: ServerSummary | undefined,
  marketplaceOpen: boolean,
): string {
  return `${server?.id ?? "local"}\0${agentKey}\0supported\0${marketplaceOpen ? "hidden" : "visible"}`;
}

export function agentSkillsMode(server: ServerSummary | undefined): AgentSkillsMode {
  return server !== undefined ? "mutable" : "readonly";
}
