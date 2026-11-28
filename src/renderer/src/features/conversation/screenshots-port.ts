import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type ScreenshotsPort = Pick<MarionDesktopApi["screenshots"], "listRecent" | "attach">;

export function screenshotsPort(): ScreenshotsPort {
  return window.marion.screenshots;
}
