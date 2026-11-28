import { createSimpleContext } from "../../simple-context";
import { useServers } from "../servers/servers-context";
import { createConnectorRegistry, createConnectorSet, LOCAL_CONNECTOR_TRANSPORTS } from "./connector-registry";
import { githubConnectorPort } from "./github-connector-port";

const context = createSimpleContext({
  name: "ConnectorsProvider",
  init: () => {
    const { activeServer } = useServers();
    const computer = createConnectorSet({ github: githubConnectorPort, ...LOCAL_CONNECTOR_TRANSPORTS }, {});
    return {
      active: createConnectorRegistry(activeServer, computer),
    };
  },
});
export const ConnectorsProvider = context.provider;
export const useConnectors = context.use;
