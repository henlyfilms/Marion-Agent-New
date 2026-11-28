import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface ServersPort {
  agent: Pick<
    MarionDesktopApi["agent"],
    | "getStatus"
    | "listAgents"
    | "listConversationReads"
    | "listHiddenAgents"
    | "listAgentNotificationLevels"
    | "setServerNotificationLevel"
    | "onScopedEvent"
    | "listMcpServers"
    | "listModels"
    | "removeMcpServer"
    | "saveMcpServer"
    | "setMcpServerEnabled"
    | "testMcpServer"
    | "signInMcpServer"
    | "completeMcpSignInRelay"
    | "cancelMcpSignIn"
    | "signOutMcpServer"
    | "listMcpSignIns"
    | "mcpSignInApp"
    | "saveMcpSignInApp"
    | "removeMcpSignInApp"
  >;
  events: MarionDesktopApi["events"];
  browser: Pick<MarionDesktopApi["browser"], "setVisible">;
  notifications: Pick<MarionDesktopApi["notifications"], "onOpened" | "onWorkflowOpened">;
}

export function serversPort(): ServersPort {
  return window.marion;
}
