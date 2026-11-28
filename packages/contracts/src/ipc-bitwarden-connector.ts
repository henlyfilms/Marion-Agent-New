export interface BitwardenConnectorStatus {
  connected: boolean;
  connecting: boolean;
  serverUrl: string | null;
  error: string | null;
}

export const DISCONNECTED_BITWARDEN_CONNECTOR: BitwardenConnectorStatus = {
  connected: false,
  connecting: false,
  serverUrl: null,
  error: null,
};

export interface BitwardenHostConnectInput {
  serverUrl: string;
  clientId: string;
  clientSecret: string;
  masterPassword: string;
}
