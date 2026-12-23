import {
  type AgentNotificationLevelsSnapshot,
  type ComputerSummary,
  type ComputersOverview,
  LOCAL_SERVER_ID,
  type ServerNotificationLevel,
  type ServerSummary,
} from "@marion/contracts/ipc";
import { currentText } from "@marion/ui/text";
import { createMemo, createSignal, flush, onSettled } from "solid-js";
import { actionToast } from "../../action-toast";
import { usePlatform } from "../../platform";
import { createSimpleContext } from "../../simple-context";
import { serversPort } from "./servers-port";

const LOCAL_SERVER: ServerSummary = {
  id: LOCAL_SERVER_ID,
  notificationsMuted: false,
  notificationsMutedUntil: null,
  notificationLevel: "all",
  name: "Local",
  kind: "local",
  state: "online",
  logoUrl: null,
  active: true,
};

function computerServer(computer: ComputerSummary, active: boolean): ServerSummary {
  return {
    ...LOCAL_SERVER,
    id: computer.id,
    name: computer.name,
    kind: "computer",
    state: computer.state === "online" ? "online" : computer.state === "offline" ? "offline" : "connecting",
    active,
  };
}

const Servers = createSimpleContext({
  name: "Servers",
  init: () => {
    const firstServerId = usePlatform().chatWindow?.serverId ?? LOCAL_SERVER_ID;
    if (firstServerId !== LOCAL_SERVER_ID) serversPort().computers.select(firstServerId);
    const [computersLoaded, setComputersLoaded] = createSignal(false);
    const [localLevel, setLocalLevel] = createSignal<ServerNotificationLevel>(LOCAL_SERVER.notificationLevel);
    const [overview, setOverview] = createSignal<ComputersOverview>({
      thisComputer: "",
      computers: [],
      available: [],
      moves: [],
      copies: [],
      macSteps: [],
    });
    const [activeServerId, setActiveServerId] = createSignal(firstServerId);
    const servers = createMemo((): ServerSummary[] => [
      { ...LOCAL_SERVER, notificationLevel: localLevel(), active: activeServerId() === LOCAL_SERVER_ID },
      ...overview().computers.map((computer) => computerServer(computer, computer.id === activeServerId())),
    ]);
    const activeServer = createMemo(() => servers().find((server) => server.active));
    const serverScopeKey = createMemo(() => {
      const id = activeServerId();
      return `${id}:${overview().computers.find((computer) => computer.id === id)?.reloads ?? 0}`;
    });
    let serverSelectionGeneration = 0;

    function beginServerSelection(): () => boolean {
      const generation = ++serverSelectionGeneration;
      return () => generation === serverSelectionGeneration;
    }

    function currentServerSelection(): () => boolean {
      const generation = serverSelectionGeneration;
      return () => generation === serverSelectionGeneration;
    }

    function activateServer(serverId: string): boolean {
      if (!servers().some((server) => server.id === serverId)) return false;
      if (serverId === activeServerId()) return true;
      beginServerSelection();
      serversPort().computers.select(serverId);
      flush(() => setActiveServerId(serverId));
      return true;
    }

    function applyOverview(next: ComputersOverview): void {
      setOverview(next);
      setComputersLoaded(true);
      const active = activeServerId();
      if (active === LOCAL_SERVER_ID || next.computers.some((computer) => computer.id === active)) return;
      serversPort().computers.select(LOCAL_SERVER_ID);
      setActiveServerId(LOCAL_SERVER_ID);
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
        });
      }
    }

    onSettled(() => {
      void serversPort()
        .agent.listAgentNotificationLevels(LOCAL_SERVER_ID)
        .then(applyLevels, () => undefined);
      const stopLevels = serversPort().agent.onScopedEvent(({ serverId, event }) => {
        if (serverId === LOCAL_SERVER_ID && event.type === "agent-notification-levels-changed") applyLevels(event);
      });
      const { computers } = serversPort();
      void computers.list().then(applyOverview, () => undefined);
      const stopComputers = computers.onChanged(applyOverview);
      return () => {
        stopComputers();
        stopLevels();
      };
    });

    return {
      servers,
      serversLoaded: () => computersLoaded() || activeServerId() === LOCAL_SERVER_ID,
      activeServer,
      activeServerId,
      serverScopeKey,
      computers: overview,
      activateServer,
      applyOverview,
      setServerNotificationLevel,
      initialServersReady: Promise.resolve(),
      beginServerSelection,
      currentServerSelection,
    };
  },
});

export const ServersProvider = Servers.provider;
export const useServers = Servers.use;
