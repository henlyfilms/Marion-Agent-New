import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface SettingsPort {
  getAgentDefaults: OpenBotDesktopApi["getAgentDefaults"];
  getModelDefaults: OpenBotDesktopApi["getModelDefaults"];
  setModelDefaults: OpenBotDesktopApi["setModelDefaults"];
  onModelDefaults: OpenBotDesktopApi["onModelDefaults"];
  getUniversalMemories: OpenBotDesktopApi["getUniversalMemories"];
  changeUniversalMemories: OpenBotDesktopApi["changeUniversalMemories"];
  onUniversalMemories: OpenBotDesktopApi["onUniversalMemories"];
  getUniversalSkills: OpenBotDesktopApi["getUniversalSkills"];
  setUniversalSkill: OpenBotDesktopApi["setUniversalSkill"];
  onUniversalSkills: OpenBotDesktopApi["onUniversalSkills"];
  skills: Pick<OpenBotDesktopApi["skills"], "localList">;
  marionLife: OpenBotDesktopApi["marionLife"];
  webhookRelay: OpenBotDesktopApi["webhookRelay"];
  linuxComputer: OpenBotDesktopApi["linuxComputer"];
  marionImport: OpenBotDesktopApi["marionImport"];
  learning: OpenBotDesktopApi["learning"];
  getAgentMemoryLimitPreference: OpenBotDesktopApi["getAgentMemoryLimitPreference"];
  getAppBehaviorPreference: OpenBotDesktopApi["getAppBehaviorPreference"];
  getApprovalAutomation: OpenBotDesktopApi["getApprovalAutomation"];
  getBusyMessageModePreference: OpenBotDesktopApi["getBusyMessageModePreference"];
  getExternalLinkPreference: OpenBotDesktopApi["getExternalLinkPreference"];
  listExternalLinkBrowsers: OpenBotDesktopApi["listExternalLinkBrowsers"];
  chooseExternalLinkApp: OpenBotDesktopApi["chooseExternalLinkApp"];
  onExternalLinkFallback: OpenBotDesktopApi["onExternalLinkFallback"];
  onAgentMemoryLimitPreference: OpenBotDesktopApi["onAgentMemoryLimitPreference"];
  onApprovalAutomation: OpenBotDesktopApi["onApprovalAutomation"];
  onOpenSettings: OpenBotDesktopApi["onOpenSettings"];
  onOpenUpdateSettings: OpenBotDesktopApi["onOpenUpdateSettings"];
  setAppBehaviorPreference: OpenBotDesktopApi["setAppBehaviorPreference"];
  setExternalLinkPreference: OpenBotDesktopApi["setExternalLinkPreference"];
  agent: Pick<
    OpenBotDesktopApi["agent"],
    | "listAgents"
    | "listModels"
    | "updateAgent"
    | "listAgentNotificationLevels"
    | "setAgentNotificationLevel"
    | "onScopedEvent"
  >;
  dynamicIsland: Pick<
    OpenBotDesktopApi["dynamicIsland"],
    "getBuiltInDisplayGeometry" | "getPreference" | "onPreference" | "setPreference" | "setXWayland"
  >;
  notifications: Pick<OpenBotDesktopApi["notifications"], "getPreference" | "openSettings" | "setPreference" | "test">;
  update: Pick<OpenBotDesktopApi["update"], "getPreference" | "onPreference" | "setPreference">;
}

export function settingsPort(): SettingsPort {
  return window.openbot;
}
