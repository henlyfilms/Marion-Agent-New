import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface OnboardingPort {
  getSetupState: OpenBotDesktopApi["getSetupState"];
  saveSetup: OpenBotDesktopApi["saveSetup"];
  openUrl: OpenBotDesktopApi["openUrl"];
  getAnalyticsDefault: OpenBotDesktopApi["getAnalyticsDefault"];
}

export function onboardingPort(): OnboardingPort {
  return window.openbot;
}
