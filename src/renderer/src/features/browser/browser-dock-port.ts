import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface BrowserDockPort {
  agent: Pick<MarionDesktopApi["agent"], "respondToBrowserSecret">;
  browserDock: Pick<
    MarionDesktopApi["browserDock"],
    "getPresentation" | "onPresentation" | "performAction" | "setFrame"
  >;
}

export function browserDockPort(): BrowserDockPort {
  return window.marion;
}
