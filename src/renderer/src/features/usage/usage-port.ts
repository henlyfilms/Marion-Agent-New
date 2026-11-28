import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface UsagePort {
  agent: Pick<OpenBotDesktopApi["agent"], "getHostAnalytics" | "listAgents" | "onScopedEvent">;
}

export function usagePort(): UsagePort {
  return window.openbot;
}
