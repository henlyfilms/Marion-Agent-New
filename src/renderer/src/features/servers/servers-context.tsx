import {
  type AgentNotificationLevelsSnapshot,
  LOCAL_SERVER_ID,
  type ServerNotificationLevel,
  type ServerSummary,
} from "@openbot/contracts/ipc";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";
import { classifyFailure } from "@openbot/telemetry";
import { currentText } from "@openbot/ui/text";
import { createMemo, createSignal, onSettled } from "solid-js";
import { actionToast } from "../../action-toast";
import { createSimpleContext } from "../../simple-context";
import { serverSupportsCapability } from "./server-capabilities";
import { serversPort } from "./servers-port";

export const LOCAL_SERVER: ServerSummary = {
  id: LOCAL_SERVER_ID,
  notificationsMuted: false,
  notificationsMutedUntil: null,
  notificationLevel: "all",
  name: "Local",
  kind: "local",
  state: "online",
  apiUrl: null,
  remoteDesktopAvailable: false,
  logoUrl: null,
  role: null,
  active: true,
  compatibility: null,
  issue: null,
};

const Servers = createSimpleContext({
  name: "Servers",
  init: () => {
    const [localLevel, setLocalLevel] = createSignal<ServerNotificationLevel>(LOCAL_SERVER.notificationLevel);
    const localServer = createMemo((): ServerSummary => ({ ...LOCAL_SERVER, notificationLevel: localLevel() }));
    const servers = () => [localServer()];
    const activeServer = localServer;
    const activeServerId = () => LOCAL_SERVER_ID;
    let serverSelectionGeneration = 0;

    function beginServerSelection(): () => boolean {
      const generation = ++serverSelectionGeneration;
      return () => generation === serverSelectionGeneration;
    }

    function currentServerSelection(): () => boolean {
      const generation = serverSelectionGeneration;
      return () => generation === serverSelectionGeneration;
    }

    function applyLevels(levels: AgentNotificationLevelsSnapshot): void {
      setLocalLevel(levels.server ?? LOCAL_SERVER.notificationLevel);
    }

    async function setServerNotificationLevel(serverId: string, level: ServerNotificationLevel): Promise<void> {
      if (serverId !== LOCAL_SERVER_ID) return;
      try {
        applyLevels(await serversPort().agent.setServerNotificationLevel({ level }, LOCAL_SERVER_ID));
      } catch (error) {
        const text = currentText();
        actionToast.error(text.t("server.notifications.changeFailedTitle"), {
          error,
          fallback: text.t("server.notifications.changeFailedDescription"),
          report: { operation: "team", source: "action", cause_code: classifyFailure(error) },
        });
      }
    }

    function activeServerSupportsCapability(capability: TeamCurrentCapability): boolean {
      return serverSupportsCapability(LOCAL_SERVER, capability);
    }

    onSettled(() => {
      void serversPort()
        .agent.listAgentNotificationLevels(LOCAL_SERVER_ID)
        .then(applyLevels, () => undefined);
      const stopLevels = serversPort().agent.onScopedEvent(({ serverId, event }) => {
        if (serverId === LOCAL_SERVER_ID && event.type === "agent-notification-levels-changed") applyLevels(event);
      });
      return () => {
        stopLevels();
      };
    });

    return {
      servers,
      serversLoaded: () => true,
      activeServer,
      activeServerId,
      activeServerSupportsCapability,
      setServerNotificationLevel,
      initialServersReady: Promise.resolve(),
      beginServerSelection,
      currentServerSelection,
    };
  },
});

export const ServersProvider = Servers.provider;
export const useServers = Servers.use;
