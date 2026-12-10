import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type MarionCodePort = MarionDesktopApi["marionCode"];

export function marionCodePort(): MarionCodePort {
  return window.marion.marionCode;
}
