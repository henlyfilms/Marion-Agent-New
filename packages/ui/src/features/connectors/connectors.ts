import { CONNECTOR_IDS, type ConnectorId } from "@openbot/contracts/ipc";

export { CONNECTOR_IDS, type ConnectorId } from "@openbot/contracts/ipc";

const CONNECTOR_ID_SET = new Set<string>(CONNECTOR_IDS);

export function isConnectorId(value: string): value is ConnectorId {
  return CONNECTOR_ID_SET.has(value);
}
