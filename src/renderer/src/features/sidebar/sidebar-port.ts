import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface SidebarPort {
  agent: Pick<
    MarionDesktopApi["agent"],
    "getSidebarLayout" | "mutateSidebarLayout" | "getSidebarPins" | "setSidebarPins" | "seedSidebarPins"
  >;
  storage: Pick<MarionDesktopApi["storage"], "getDisk" | "getMachineMetrics">;
  hostAdmin: Pick<MarionDesktopApi["hostAdmin"], "getMachineAlerts">;
}

export type SidebarCardsPort = Pick<SidebarPort, "storage" | "hostAdmin">;

export function sidebarPort(): SidebarPort {
  return window.marion;
}
