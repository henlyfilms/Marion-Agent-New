import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface AgentDockPort {
  agentDock: MarionDesktopApi["agentDock"];
  agent: Pick<MarionDesktopApi["agent"], "respondToBrowserSecret">;
}

export function agentDockPort(): AgentDockPort {
  return window.marion;
}
