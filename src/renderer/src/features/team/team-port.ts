import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface TeamPort {
  getReaderMemberId: MarionDesktopApi["getReaderMemberId"];
}

export function teamPort(): TeamPort {
  return window.marion;
}
