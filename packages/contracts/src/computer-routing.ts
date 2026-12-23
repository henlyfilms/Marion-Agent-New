import { IPC_ENDPOINTS, type IpcGroupName, isDesktopOnlyRequest } from "./ipc-endpoints";

const THIS_COMPUTER_GROUPS: ReadonlySet<string> = new Set<IpcGroupName>([
  "app",
  "maintenance",
  "voice",
  "dynamicIsland",
  "browserDock",
  "agentDock",
  "computerUse",
  "macAutomation",
  "phoneAccess",
  "computers",
  "marionCode",
  "marionImport",
  "billing",
  "externalSessions",
  "profile",
  "update",
  "notifications",
  "browser",
  "plugins",
]);

const SELECTED_COMPUTER_CHANNELS: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.app.getFullAccessPreference.channel,
  IPC_ENDPOINTS.app.setFullAccessPreference.channel,
  IPC_ENDPOINTS.app.fullAccessPreference.channel,
  IPC_ENDPOINTS.app.getApprovalAutomation.channel,
  IPC_ENDPOINTS.app.approvalAutomation.channel,
  IPC_ENDPOINTS.app.getBusyMessageModePreference.channel,
  IPC_ENDPOINTS.app.getAgentDefaults.channel,
  IPC_ENDPOINTS.app.getModelDefaults.channel,
  IPC_ENDPOINTS.app.setModelDefaults.channel,
  IPC_ENDPOINTS.app.modelDefaults.channel,
  IPC_ENDPOINTS.app.getUniversalMemories.channel,
  IPC_ENDPOINTS.app.changeUniversalMemories.channel,
  IPC_ENDPOINTS.app.universalMemories.channel,
  IPC_ENDPOINTS.app.getUniversalSkills.channel,
  IPC_ENDPOINTS.app.setUniversalSkill.channel,
  IPC_ENDPOINTS.app.universalSkills.channel,
  IPC_ENDPOINTS.app.getAgentMemoryLimitPreference.channel,
  IPC_ENDPOINTS.app.agentMemoryLimitPreference.channel,
  IPC_ENDPOINTS.app.getSentMessageStats.channel,
  IPC_ENDPOINTS.browser.listTabs.channel,
  IPC_ENDPOINTS.browser.getDisplayState.channel,
  IPC_ENDPOINTS.browser.getControlState.channel,
  IPC_ENDPOINTS.browser.capturePreview.channel,
  IPC_ENDPOINTS.browser.displayState.channel,
]);

const THIS_COMPUTER_CHANNELS: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.agent.openMessageLink.channel,
  IPC_ENDPOINTS.agentAttachments.releaseFilePreview.channel,
  IPC_ENDPOINTS.agentAttachments.addPreviewPage.channel,
  IPC_ENDPOINTS.screenshots.listRecent.channel,
]);

function selectedComputerChannels(): ReadonlySet<string> {
  const channels = new Set<string>();
  for (const [group, endpoints] of Object.entries(IPC_ENDPOINTS))
    for (const endpoint of Object.values(endpoints)) {
      const { channel } = endpoint;
      if (THIS_COMPUTER_CHANNELS.has(channel)) continue;
      if (endpoint.kind === "request" && isDesktopOnlyRequest(channel)) continue;
      if (!THIS_COMPUTER_GROUPS.has(group) || SELECTED_COMPUTER_CHANNELS.has(channel)) channels.add(channel);
    }
  return channels;
}

const FOLLOWS_SELECTED_COMPUTER = selectedComputerChannels();

export function followsSelectedComputer(channel: string): boolean {
  return FOLLOWS_SELECTED_COMPUTER.has(channel);
}
