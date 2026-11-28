import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export type GitHubConnectorPort = Pick<
  OpenBotDesktopApi["githubConnector"],
  "status" | "connect" | "cancel" | "disconnect" | "repositories" | "openVerification" | "openInstall" | "onChanged"
>;

export function githubConnectorPort(): GitHubConnectorPort {
  return window.openbot.githubConnector;
}
