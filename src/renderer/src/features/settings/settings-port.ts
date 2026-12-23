import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface SettingsPort {
  getAgentDefaults: MarionDesktopApi["getAgentDefaults"];
  getModelDefaults: MarionDesktopApi["getModelDefaults"];
  setModelDefaults: MarionDesktopApi["setModelDefaults"];
  onModelDefaults: MarionDesktopApi["onModelDefaults"];
  getUniversalMemories: MarionDesktopApi["getUniversalMemories"];
  changeUniversalMemories: MarionDesktopApi["changeUniversalMemories"];
  onUniversalMemories: MarionDesktopApi["onUniversalMemories"];
  getUniversalSkills: MarionDesktopApi["getUniversalSkills"];
  setUniversalSkill: MarionDesktopApi["setUniversalSkill"];
  onUniversalSkills: MarionDesktopApi["onUniversalSkills"];
  skills: Pick<MarionDesktopApi["skills"], "localList">;
  marionLife: MarionDesktopApi["marionLife"];
  webhookRelay: MarionDesktopApi["webhookRelay"];
  messagingGateways: MarionDesktopApi["messagingGateways"];
  phoneAccess: MarionDesktopApi["phoneAccess"];
  computers: MarionDesktopApi["computers"];
  linuxComputer: MarionDesktopApi["linuxComputer"];
  marionImport: MarionDesktopApi["marionImport"];
  marionStats: Pick<MarionDesktopApi["marionStats"], "importStats">;
  learning: MarionDesktopApi["learning"];
  getAgentMemoryLimitPreference: MarionDesktopApi["getAgentMemoryLimitPreference"];
  getAppBehaviorPreference: MarionDesktopApi["getAppBehaviorPreference"];
  getApprovalAutomation: MarionDesktopApi["getApprovalAutomation"];
  getFullAccessPreference: MarionDesktopApi["getFullAccessPreference"];
  setFullAccessPreference: MarionDesktopApi["setFullAccessPreference"];
  onFullAccessPreference: MarionDesktopApi["onFullAccessPreference"];
  getBusyMessageModePreference: MarionDesktopApi["getBusyMessageModePreference"];
  getExternalLinkPreference: MarionDesktopApi["getExternalLinkPreference"];
  listExternalLinkBrowsers: MarionDesktopApi["listExternalLinkBrowsers"];
  chooseExternalLinkApp: MarionDesktopApi["chooseExternalLinkApp"];
  onExternalLinkFallback: MarionDesktopApi["onExternalLinkFallback"];
  onAgentMemoryLimitPreference: MarionDesktopApi["onAgentMemoryLimitPreference"];
  onApprovalAutomation: MarionDesktopApi["onApprovalAutomation"];
  onOpenSettings: MarionDesktopApi["onOpenSettings"];
  onOpenUpdateSettings: MarionDesktopApi["onOpenUpdateSettings"];
  setAppBehaviorPreference: MarionDesktopApi["setAppBehaviorPreference"];
  openLoginItemsSettings: MarionDesktopApi["openLoginItemsSettings"];
  setExternalLinkPreference: MarionDesktopApi["setExternalLinkPreference"];
  agent: Pick<
    MarionDesktopApi["agent"],
    | "listAgents"
    | "listModels"
    | "updateAgent"
    | "listAgentNotificationLevels"
    | "setAgentNotificationLevel"
    | "onScopedEvent"
  >;
  dynamicIsland: Pick<
    MarionDesktopApi["dynamicIsland"],
    "getBuiltInDisplayGeometry" | "getPreference" | "onPreference" | "setPreference" | "setXWayland"
  >;
  notifications: Pick<MarionDesktopApi["notifications"], "getPreference" | "openSettings" | "setPreference" | "test">;
  update: Pick<MarionDesktopApi["update"], "getPreference" | "onPreference" | "setPreference">;
}

export function settingsPort(): SettingsPort {
  return window.marion;
}
