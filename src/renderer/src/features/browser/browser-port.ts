import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface BrowserPort {
  browser: Pick<
    OpenBotDesktopApi["browser"],
    | "activate"
    | "answerPermission"
    | "answerHttpSignIn"
    | "close"
    | "dockPictureInPicture"
    | "dockWindow"
    | "getControlState"
    | "getDisplayState"
    | "getWindowModel"
    | "hidePictureInPicture"
    | "navigate"
    | "onDisplayState"
    | "onWindowEvent"
    | "onWindowModel"
    | "open"
    | "publishWindowModel"
    | "reload"
    | "sendWindowAction"
    | "setVisible"
    | "stop"
  >;
}

export function browserPort(): BrowserPort {
  return window.openbot;
}
