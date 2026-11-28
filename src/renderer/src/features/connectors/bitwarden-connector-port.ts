import type { BitwardenConnectorStatus, BitwardenHostConnectInput, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";

type DesktopBitwarden = OpenBotDesktopApi["bitwardenConnector"];

export type BitwardenConnectorPort = Pick<DesktopBitwarden, "status" | "connect" | "disconnect" | "onChanged"> & {
  connectHost: (input: BitwardenHostConnectInput) => Promise<BitwardenConnectorStatus>;
};

const unsupported = () => Promise.reject(new Error(sourceText("error.team.connectorsUnsupported")));

export function bitwardenConnectorPort(): BitwardenConnectorPort {
  const api = window.openbot.bitwardenConnector;
  return {
    status: () => api.status(),
    connect: (key) => api.connect(key),
    disconnect: () => api.disconnect(),
    onChanged: (listener) => api.onChanged(listener),
    connectHost: unsupported,
  };
}
