import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface AccountPort {
  agent: Pick<OpenBotDesktopApi["agent"], "getUsage">;
  auth: Pick<
    OpenBotDesktopApi["auth"],
    | "getState"
    | "listAccountSessions"
    | "logout"
    | "onEvent"
    | "openCompanySignIn"
    | "requestEmailCode"
    | "retry"
    | "revokeAccountSession"
    | "updateAvatar"
    | "updateChatColor"
    | "updateName"
    | "verifyEmailCode"
  >;
}

export function accountPort(): AccountPort {
  return window.openbot;
}
