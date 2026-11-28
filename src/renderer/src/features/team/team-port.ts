import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface TeamPort {
  getReaderMemberId: OpenBotDesktopApi["getReaderMemberId"];
}

export function teamPort(): TeamPort {
  return window.openbot;
}
