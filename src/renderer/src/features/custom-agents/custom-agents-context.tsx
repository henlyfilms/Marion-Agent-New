import { onSettled, untrack } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { useServers } from "../servers/servers-context";
import { desktopCustomAgentsApi } from "./custom-agents-port";
import { createCustomAgentsStore } from "./stores/custom-agents-store";

const CustomAgents = createSimpleContext({
  name: "Custom agents",
  init: () => {
    const serverId = untrack(useServers().activeServerId);
    const store = createCustomAgentsStore(() => desktopCustomAgentsApi(serverId));
    onSettled(() => {
      void store.refreshCustomAgents().catch(() => undefined);
    });
    return store;
  },
});

export const CustomAgentsProvider = CustomAgents.provider;
export const useCustomAgents = CustomAgents.use;
