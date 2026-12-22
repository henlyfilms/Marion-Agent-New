import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface TurnsPort {
  agent: Pick<
    MarionDesktopApi["agent"],
    | "cancelQueuedMessage"
    | "cancelWait"
    | "clearContext"
    | "compactContext"
    | "compactTaskContext"
    | "deleteHistory"
    | "interrupt"
    | "listActiveQueues"
    | "listQueue"
    | "listRoutines"
    | "listWaits"
    | "readPendingApproval"
    | "reorderQueue"
    | "setQueuePaused"
    | "respondToApproval"
    | "respondToBrowserTakeover"
    | "respondToPrompt"
    | "steerQueuedMessage"
    | "stopBuilderRuns"
    | "updateQueuedMessage"
  >;
}

export function turnsPort(): TurnsPort {
  return window.marion;
}
