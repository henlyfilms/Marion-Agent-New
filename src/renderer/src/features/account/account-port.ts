import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface AccountPort {
  agent: Pick<MarionDesktopApi["agent"], "getUsage">;
  profile: Pick<MarionDesktopApi["profile"], "get" | "onChanged" | "updateAvatar" | "updateChatColor" | "updateName">;
}

export function accountPort(): AccountPort {
  return window.marion;
}
