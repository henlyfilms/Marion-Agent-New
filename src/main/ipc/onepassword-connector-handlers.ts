import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { OnePasswordConnectInput, OnePasswordHostConnectInput } from "@openbot/contracts/ipc";
import { registerSecretValue } from "@openbot/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { OnePasswordConnectorService } from "../onepassword-connector-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { isObject, requireString, stringPayload } from "./validation";

const MAX_TOKEN_LENGTH = 4096;

export interface OnePasswordConnectorIpcDependencies {
  onePasswordConnector: Pick<
    OnePasswordConnectorService,
    "status" | "checkSetup" | "installCli" | "openApp" | "connect" | "connectWithToken" | "cancel" | "disconnect"
  >;
}

function decodeConnectInput(value: unknown): OnePasswordConnectInput {
  if (!isObject(value)) throw new Error("Invalid 1Password connect input.");
  return {
    accountId: value.accountId === null ? null : requireString(value.accountId, "accountId", INPUT_LIMITS.identifier),
  };
}

function decodeHostConnectInput(value: unknown): OnePasswordHostConnectInput {
  if (!isObject(value)) throw new Error("Invalid 1Password connect input.");
  const token = requireString(value.token, "token", MAX_TOKEN_LENGTH);
  registerSecretValue(token.trim());
  return { token };
}

export function onePasswordConnectorIpcHandlers({
  onePasswordConnector,
}: OnePasswordConnectorIpcDependencies): Pick<IpcGroupHandlers, "onePasswordConnector"> {
  return {
    onePasswordConnector: {
      status: handler(() => onePasswordConnector.status()),
      checkSetup: handler(() => runCauseEffect(onePasswordConnector.checkSetup())),
      installCli: handler(() => runCauseEffect(onePasswordConnector.installCli())),
      openApp: handler(() => runCauseEffect(onePasswordConnector.openApp())),
      connect: payloadHandler(decodeConnectInput, (input) => runCauseEffect(onePasswordConnector.connect(input))),
      connectWithToken: payloadHandler(stringPayload("token", MAX_TOKEN_LENGTH), (token) =>
        runCauseEffect(onePasswordConnector.connectWithToken(token)),
      ),
      cancel: handler(() => onePasswordConnector.cancel()),
      disconnect: handler(() => runCauseEffect(onePasswordConnector.disconnect())),
      hostStatus: scopedQueryHandler(() => onePasswordConnector.status()),
      hostConnectWithToken: scopedHandler(decodeHostConnectInput, ({ token }) =>
        runCauseEffect(onePasswordConnector.connectWithToken(token)),
      ),
      hostDisconnect: scopedQueryHandler(() => runCauseEffect(onePasswordConnector.disconnect())),
    },
  };
}
