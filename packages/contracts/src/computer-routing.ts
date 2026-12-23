import { IPC_ENDPOINTS, type IpcGroupName } from "./ipc-endpoints";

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
  IPC_ENDPOINTS.app.getApprovalAutomation.channel,
  IPC_ENDPOINTS.app.approvalAutomation.channel,
  IPC_ENDPOINTS.app.getBusyMessageModePreference.channel,
  IPC_ENDPOINTS.app.getAgentDefaults.channel,
  IPC_ENDPOINTS.app.getModelDefaults.channel,
  IPC_ENDPOINTS.app.setModelDefaults.channel,
  IPC_ENDPOINTS.app.modelDefaults.channel,
  IPC_ENDPOINTS.app.getAgentMemoryLimitPreference.channel,
  IPC_ENDPOINTS.app.agentMemoryLimitPreference.channel,
  IPC_ENDPOINTS.app.getSentMessageStats.channel,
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
      if (!THIS_COMPUTER_GROUPS.has(group) || SELECTED_COMPUTER_CHANNELS.has(channel)) channels.add(channel);
    }
  return channels;
}

const FOLLOWS_SELECTED_COMPUTER = selectedComputerChannels();

const NEEDS_OWN_WINDOW: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.agentFolders.chooseAgentFolder.channel,
  IPC_ENDPOINTS.agentFolders.chooseAgentExclusion.channel,
  IPC_ENDPOINTS.agentInstructions.revealAgentInstructions.channel,
  IPC_ENDPOINTS.channelFolders.chooseChannelFolder.channel,
  IPC_ENDPOINTS.storage.openFile.channel,
  IPC_ENDPOINTS.storage.openLocation.channel,
  IPC_ENDPOINTS.workflows.exportFile.channel,
  IPC_ENDPOINTS.screenshots.attach.channel,
  IPC_ENDPOINTS.vault.importCsv.channel,
  IPC_ENDPOINTS.vault.hostImportCsv.channel,
  IPC_ENDPOINTS.marionStats.importStats.channel,
  IPC_ENDPOINTS.mcpServers.copyMcpSignInLink.channel,
  ...Object.values(IPC_ENDPOINTS.agentImport).map(({ channel }) => channel),
  ...Object.values(IPC_ENDPOINTS.instanceTransfer).map(({ channel }) => channel),
]);

export function needsOwnWindow(channel: string): boolean {
  return NEEDS_OWN_WINDOW.has(channel);
}

const PHONE_SHARING: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.phoneAccess.getStatus.channel,
  IPC_ENDPOINTS.phoneAccess.setEnabled.channel,
  IPC_ENDPOINTS.phoneAccess.linkTailscale.channel,
  IPC_ENDPOINTS.phoneAccess.resetPairing.channel,
]);

export function sharesPhoneAccess(channel: string): boolean {
  return PHONE_SHARING.has(channel);
}

const OPENS_PAGE: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.providers.connectProvider.channel,
  IPC_ENDPOINTS.providers.connectProviderInMainlandChina.channel,
  IPC_ENDPOINTS.providers.connectProviderAccount.channel,
  IPC_ENDPOINTS.mcpServers.signInMcpServer.channel,
  IPC_ENDPOINTS.passwordManagers.openSignIn.channel,
  IPC_ENDPOINTS.passwordManagers.hostOpenSignIn.channel,
  IPC_ENDPOINTS.linkAccount.connect.channel,
  IPC_ENDPOINTS.githubConnector.connect.channel,
  IPC_ENDPOINTS.githubConnector.disconnect.channel,
  IPC_ENDPOINTS.githubConnector.openVerification.channel,
  IPC_ENDPOINTS.githubConnector.openInstall.channel,
  IPC_ENDPOINTS.githubConnector.hostOpenVerification.channel,
  IPC_ENDPOINTS.githubConnector.hostOpenInstall.channel,
]);

export function opensPage(channel: string): boolean {
  return OPENS_PAGE.has(channel);
}

export function reachesOtherComputers(channel: string): boolean {
  return FOLLOWS_SELECTED_COMPUTER.has(channel) || PHONE_SHARING.has(channel);
}

export function followsSelectedComputer(channel: string): boolean {
  return FOLLOWS_SELECTED_COMPUTER.has(channel);
}
