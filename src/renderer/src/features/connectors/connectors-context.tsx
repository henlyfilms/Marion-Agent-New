import type { ServerSummary } from "@openbot/contracts/ipc";
import { BITWARDEN_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/bitwarden-connector-v1";
import { ONEPASSWORD_CONNECTOR_CAPABILITY } from "@openbot/contracts/team-protocol/onepassword-connector-v1";
import { PASSWORD_MANAGERS_CAPABILITY } from "@openbot/contracts/team-protocol/password-managers-v1";
import { createMemo } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { remoteAdminServer } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { hostBitwardenConnectorPort } from "./bitwarden-connector-port";
import {
  type ConnectorOptions,
  type ConnectorRegistry,
  createConnectorRegistry,
  createConnectorSet,
  LOCAL_CONNECTOR_TRANSPORTS,
} from "./connector-registry";
import { githubConnectorPort, hostGitHubConnectorPort } from "./github-connector-port";
import { hostOnePasswordConnectorPort } from "./onepassword-connector-port";
import { hostPasswordManagerPort } from "./password-manager-port";

const context = createSimpleContext({
  name: "ConnectorsProvider",
  init: () => {
    const { activeServer } = useServers();
    const computer = createConnectorSet({ github: githubConnectorPort, ...LOCAL_CONNECTOR_TRANSPORTS }, {});
    const registry = (server: () => ServerSummary | undefined): ConnectorRegistry => {
      const target = createMemo(() => remoteAdminServer(server(), "connectors-v1"));
      const onePasswordTarget = createMemo(() => remoteAdminServer(server(), ONEPASSWORD_CONNECTOR_CAPABILITY));
      const bitwardenTarget = createMemo(() => remoteAdminServer(server(), BITWARDEN_CONNECTOR_CAPABILITY));
      const passwordManagersTarget = createMemo(() => remoteAdminServer(server(), PASSWORD_MANAGERS_CAPABILITY));
      const options: ConnectorOptions = {
        hostName: () => (target() ?? onePasswordTarget() ?? bitwardenTarget() ?? passwordManagersTarget())?.name,
      };
      const github = hostGitHubConnectorPort(() => target()?.id);
      const onePassword = hostOnePasswordConnectorPort(() => onePasswordTarget()?.id);
      const bitwarden = hostBitwardenConnectorPort(() => bitwardenTarget()?.id);
      const passwordManagers = hostPasswordManagerPort(() => passwordManagersTarget()?.id);
      const host = createConnectorSet(
        {
          github: () => github,
          onePassword: () => onePassword,
          bitwarden: () => bitwarden,
          passwordManagers: () => passwordManagers,
        },
        options,
      );
      return createConnectorRegistry(server, { computer, server: host });
    };
    return {
      active: registry(activeServer),
    };
  },
});
export const ConnectorsProvider = context.provider;
export const useConnectors = context.use;
