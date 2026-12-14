import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface StatsPort {
  marionStats: Pick<
    MarionDesktopApi["marionStats"],
    | "summary"
    | "agentDetail"
    | "wrapped"
    | "memory"
    | "workloadSettings"
    | "setWorkloadSettings"
    | "runDespiteMemory"
    | "onMemoryChanged"
  >;
  agent: Pick<MarionDesktopApi["agent"], "onScopedEvent">;
}

export type LocalMemoryPort = Pick<StatsPort["marionStats"], "memory" | "runDespiteMemory" | "onMemoryChanged">;

export function statsPort(): StatsPort {
  return window.marion;
}
