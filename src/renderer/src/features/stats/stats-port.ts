import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface StatsPort {
  marionStats: Pick<MarionDesktopApi["marionStats"], "summary">;
  agent: Pick<MarionDesktopApi["agent"], "onScopedEvent">;
}

export function statsPort(): StatsPort {
  return window.marion;
}
