import { untrack } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { useCustomAgents } from "../custom-agents/custom-agents-context";
import { useServers } from "../servers/servers-context";
import { useCustomProviders } from "./custom-providers-context";
import { desktopProviderDetectionCalls } from "./custom-providers-port";
import { createProviderDetectionStore } from "./stores/provider-detection-store";

const ProviderDetection = createSimpleContext({
  name: "Provider detection",
  init: () => {
    const serverId = untrack(useServers().activeServerId);
    return createProviderDetectionStore({
      api: () => desktopProviderDetectionCalls(serverId),
      endpoints: useCustomProviders(),
      agents: useCustomAgents(),
    });
  },
});

export const ProviderDetectionProvider = ProviderDetection.provider;
export const useProviderDetection = ProviderDetection.use;
