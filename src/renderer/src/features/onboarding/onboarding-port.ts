import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface OnboardingPort {
  getSetupState: MarionDesktopApi["getSetupState"];
  saveSetup: MarionDesktopApi["saveSetup"];
  openUrl: MarionDesktopApi["openUrl"];
}

export function onboardingPort(): OnboardingPort {
  return window.marion;
}
