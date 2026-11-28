import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export type ScreenshotsPort = Pick<OpenBotDesktopApi["screenshots"], "listRecent" | "attach">;

export function screenshotsPort(): ScreenshotsPort {
  return window.openbot.screenshots;
}
