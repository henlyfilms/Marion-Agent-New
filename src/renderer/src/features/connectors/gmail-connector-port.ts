import type { MarionDesktopApi } from "@marion/contracts/ipc";
import { appPort } from "../../app-port";

export type GmailConnectorPort = MarionDesktopApi["gmailConnector"] & {
  openUrl: (url: string) => Promise<void>;
};

export function gmailConnectorPort(): GmailConnectorPort {
  const api = window.marion.gmailConnector;
  return {
    status: () => api.status(),
    connect: (input) => api.connect(input),
    disconnect: (input) => api.disconnect(input),
    check: (input) => api.check(input),
    setAgents: (input) => api.setAgents(input),
    onChanged: (listener) => api.onChanged(listener),
    openUrl: (url) => appPort().openUrl(url),
  };
}
