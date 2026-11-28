import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type GitHubConnectorPort = Pick<
  MarionDesktopApi["githubConnector"],
  "status" | "connect" | "cancel" | "disconnect" | "repositories" | "openVerification" | "openInstall" | "onChanged"
>;

export function githubConnectorPort(): GitHubConnectorPort {
  return window.marion.githubConnector;
}
