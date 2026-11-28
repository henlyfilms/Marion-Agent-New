import type { HostedServerEntryPoint } from "@openbot/contracts/hosted-servers";
import {
  type AgentNotificationLevelsSnapshot,
  LOCAL_SERVER_ID,
  type ServerNotificationLevel,
  type ServerSummary,
} from "@openbot/contracts/ipc";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";
import { classifyFailure } from "@openbot/telemetry";
import { serverPlanDeletionDates } from "@openbot/ui/features/servers/ServerPlanEnd";
import { currentText } from "@openbot/ui/text";
import { createMemo, createSignal, onSettled, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { createSimpleContext } from "../../simple-context";
import { refreshEndedPlansOnFocus } from "./ServerPlanReminder";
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
    const [addServerEntryPoint, setAddServerEntryPoint] = createSignal<HostedServerEntryPoint | null>(null);
    const addServerOpen = () => addServerEntryPoint() !== null;
    const setAddServerOpen = (...args: [open: false] | [open: true, entryPoint: HostedServerEntryPoint]) =>
      setAddServerEntryPoint(args[0] ? args[1] : null);
    const [hostedServersAvailable, setHostedServersAvailable] = createSignal(false);
    const [hostedServerIds, setHostedServerIds] = createSignal<ReadonlySet<string>>(new Set());
    const [hostedServersLoaded, setHostedServersLoaded] = createSignal(false);
    const [planDeletesAtById, setPlanDeletesAtById] = createSignal<ReadonlyMap<string, number>>(new Map());
    const planDeletesAt = (serverId: string) => planDeletesAtById().get(serverId) ?? null;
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

    let hostedListRequest = 0;
    async function refreshHostedServersAvailable(): Promise<boolean> {
      const request = ++hostedListRequest;
      const list = await serversPort()
        .hostedServers.list()
        .catch(() => null);
      if (!list) return hostedServersAvailable();
      if (request !== hostedListRequest) return list.available;
      setHostedServersAvailable(list.available);
      setHostedServerIds(new Set(list.servers.map((server) => server.serverId)));
      setPlanDeletesAtById(serverPlanDeletionDates(list.servers));
      setHostedServersLoaded(true);
      return list.available;
    }

    onSettled(() => {
      void serversPort()
        .agent.listAgentNotificationLevels(LOCAL_SERVER_ID)
        .then(applyLevels, () => undefined);
      const stopLevels = serversPort().agent.onScopedEvent(({ serverId, event }) => {
        if (serverId === LOCAL_SERVER_ID && event.type === "agent-notification-levels-changed") applyLevels(event);
      });
      void refreshHostedServersAvailable();
      let signedInUserId: string | null = null;
      const unsubscribeAuth = serversPort().auth.onEvent((state) => {
        if (state.status !== "signed_in" && state.status !== "signed_out") return;
        const userId = state.status === "signed_in" ? state.user.id : null;
        if (userId === signedInUserId) return;
        signedInUserId = userId;
        if (userId) void refreshHostedServersAvailable();
        else {
          setHostedServersAvailable(false);
          setHostedServerIds(new Set<string>());
          setPlanDeletesAtById(new Map());
          setHostedServersLoaded(false);
        }
      });
      const stopPlanRefresh = refreshEndedPlansOnFocus(
        () => untrack(planDeletesAtById).size > 0,
        refreshHostedServersAvailable,
      );
      return () => {
        stopLevels();
        unsubscribeAuth();
        stopPlanRefresh();
      };
    });

    return {
      servers,
      serversLoaded: () => true,
      activeServer,
      activeServerId,
      activeServerSupportsCapability,
      setServerNotificationLevel,
      addServerOpen,
      addServerEntryPoint,
      setAddServerOpen,
      hostedServersAvailable,
      hostedServerIds,
      hostedServersLoaded,
      planDeletesAt,
      refreshHostedServersAvailable,
      initialServersReady: Promise.resolve(),
      beginServerSelection,
      currentServerSelection,
    };
  },
});

export const ServersProvider = Servers.provider;
export const useServers = Servers.use;
