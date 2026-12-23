import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface ServersPort {
  agent: Pick<
    MarionDesktopApi["agent"],
    | "getStatus"
    | "sendMessage"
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
  computers: Pick<
    MarionDesktopApi["computers"],
    | "list"
    | "add"
    | "remove"
    | "reconnect"
    | "select"
    | "onChanged"
    | "planMove"
    | "moveBot"
    | "restoreBot"
    | "dismissMove"
    | "keepBotHere"
    | "deleteCopy"
    | "dismissMessage"
    | "answerMacStep"
    | "stopMacStep"
  >;
  events: MarionDesktopApi["events"];
  browser: Pick<MarionDesktopApi["browser"], "setVisible">;
  notifications: Pick<MarionDesktopApi["notifications"], "onOpened" | "onWorkflowOpened">;
}

export function serversPort(): ServersPort {
  return window.marion;
}
