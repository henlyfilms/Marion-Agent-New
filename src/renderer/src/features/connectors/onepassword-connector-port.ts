import type { MarionDesktopApi } from "@marion/contracts/ipc";

export type OnePasswordConnectorPort = Omit<
  MarionDesktopApi["onePasswordConnector"],
  "hostStatus" | "hostConnectWithToken" | "hostDisconnect"
>;

export function onePasswordConnectorPort(): OnePasswordConnectorPort {
  return window.marion.onePasswordConnector;
}
