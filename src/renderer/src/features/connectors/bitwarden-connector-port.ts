import type { BitwardenConnectorStatus, BitwardenHostConnectInput, MarionDesktopApi } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";

type DesktopBitwarden = MarionDesktopApi["bitwardenConnector"];

export type BitwardenConnectorPort = Pick<DesktopBitwarden, "status" | "connect" | "disconnect" | "onChanged"> & {
  connectHost: (input: BitwardenHostConnectInput) => Promise<BitwardenConnectorStatus>;
};

const unsupported = () => Promise.reject(new Error(sourceText("error.team.connectorsUnsupported")));

export function bitwardenConnectorPort(): BitwardenConnectorPort {
  const api = window.marion.bitwardenConnector;
  return {
    status: () => api.status(),
    connect: (key) => api.connect(key),
    disconnect: () => api.disconnect(),
    onChanged: (listener) => api.onChanged(listener),
    connectHost: unsupported,
  };
}
