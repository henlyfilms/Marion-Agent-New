import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface ComputerUsePort {
  computerUse: MarionDesktopApi["computerUse"];
  update: Pick<MarionDesktopApi["update"], "getStatus" | "restartWhenIdle">;
}

export function computerUsePort(): ComputerUsePort {
  return window.marion;
}
