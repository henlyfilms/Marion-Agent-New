import type { AgentProviderState, AgentStatus } from "@marion/contracts/ipc";

export function fallbackProviderState(status: AgentStatus): AgentProviderState {
  return status.phase === "starting" || status.phase === "restarting" ? "checking" : "error";
}
