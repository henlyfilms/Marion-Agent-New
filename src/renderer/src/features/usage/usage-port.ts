import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface UsagePort {
  billing: MarionDesktopApi["billing"];
  agent: Pick<MarionDesktopApi["agent"], "getHostAnalytics" | "listAgents" | "onScopedEvent">;
  openUrl: MarionDesktopApi["openUrl"];
}

export function usagePort(): UsagePort {
  return window.marion;
}
