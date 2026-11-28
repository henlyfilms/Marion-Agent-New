import type { BitwardenHostConnectInput } from "@openbot/contracts/ipc";
import {
  BITWARDEN_CONNECTOR_KEY_LIMIT,
  BITWARDEN_CONNECTOR_PASSWORD_LIMIT,
  BITWARDEN_CONNECTOR_URL_LIMIT,
} from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { registerSecretValue } from "@openbot/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { BitwardenConnectorService } from "../bitwarden-connector-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { isObject, requireString, stringPayload } from "./validation";

export interface BitwardenConnectorIpcDependencies {
  bitwardenConnector: Pick<BitwardenConnectorService, "status" | "connect" | "connectWithApiKey" | "disconnect">;
}

function decodeHostConnectInput(value: unknown): BitwardenHostConnectInput {
  if (!isObject(value)) throw new Error("Invalid Bitwarden connect input.");
  const input = {
    serverUrl: requireString(value.serverUrl, "serverUrl", BITWARDEN_CONNECTOR_URL_LIMIT).trim(),
    clientId: requireString(value.clientId, "clientId", BITWARDEN_CONNECTOR_KEY_LIMIT).trim(),
    clientSecret: requireString(value.clientSecret, "clientSecret", BITWARDEN_CONNECTOR_KEY_LIMIT).trim(),
    masterPassword: requireString(value.masterPassword, "masterPassword", BITWARDEN_CONNECTOR_PASSWORD_LIMIT),
  };
  registerSecretValue(input.clientId);
  registerSecretValue(input.clientSecret);
  registerSecretValue(input.masterPassword, { allowShort: true });
  return input;
}

export function bitwardenConnectorIpcHandlers({
  bitwardenConnector,
}: BitwardenConnectorIpcDependencies): Pick<IpcGroupHandlers, "bitwardenConnector"> {
  return {
    bitwardenConnector: {
      status: handler(() => bitwardenConnector.status()),
      connect: payloadHandler(stringPayload("sessionKey", 4096), (key) =>
        runCauseEffect(bitwardenConnector.connect(key)),
      ),
      disconnect: handler(() => runCauseEffect(bitwardenConnector.disconnect())),
      hostStatus: scopedQueryHandler(() => bitwardenConnector.status()),
      hostConnect: scopedHandler(decodeHostConnectInput, (input) =>
        runCauseEffect(bitwardenConnector.connectWithApiKey(input)),
      ),
      hostDisconnect: scopedQueryHandler(() => runCauseEffect(bitwardenConnector.disconnect())),
    },
  };
}
