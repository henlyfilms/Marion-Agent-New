import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export type OnePasswordConnectorPort = Omit<
  OpenBotDesktopApi["onePasswordConnector"],
  "hostStatus" | "hostConnectWithToken" | "hostDisconnect"
>;

export function onePasswordConnectorPort(): OnePasswordConnectorPort {
  return window.openbot.onePasswordConnector;
}
