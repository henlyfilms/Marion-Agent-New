import {
  type AddedAgent,
  LOCAL_SERVER_ID,
  type NotificationOpenedEvent,
  type WorkflowNotificationOpenedEvent,
} from "@openbot/contracts/ipc";
import { currentText } from "@openbot/ui/text";
import { onSettled } from "solid-js";
import { actionToast } from "../../action-toast";
import { usePlatform } from "../../platform";
import { createSimpleContext } from "../../simple-context";
import { useAgents } from "../agents/agents-context";
import { useSettings } from "../settings/settings-context";
import { useWindowPage } from "../window/window-page-context";
import { watchAgentWorkflows } from "../workflows/agent-workflow-toast";
import { useServerSwitch } from "./server-switch";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";

const ServerSelection = createSimpleContext({
  name: "Server selection",
  init: () => {
    const { servers } = useServers();
    const { setSkillsMarketplaceOpen } = useSettings();
    const { setPendingAgentSelection, setPendingChannelSelection, setPendingThreadSelection } = useServerSwitch();
    const { agentList, agentSetupOpen, creatingAgent } = useAgents();
    const { chatWindow } = usePlatform();
    const windowPage = useWindowPage();

    async function selectServer(serverId: string, _trackSelection = true): Promise<boolean> {
      if (agentSetupOpen() && creatingAgent()) return false;
      if (chatWindow) return false;
      return serverId === LOCAL_SERVER_ID;
    }

    async function openInstalledMarketplaceAgent(agent: AddedAgent, serverId = "local"): Promise<void> {
      try {
        if (!(await selectServer(serverId, false))) return;
      } catch {
        actionToast.error(currentText().t("server.select.openAgentFailed", { name: agent.name }), {
          report: { operation: "team", source: "action", cause_code: "unknown" },
        });
        return;
      }
      setPendingAgentSelection(agent.id);
      setSkillsMarketplaceOpen(false);
    }

    async function openNotifiedAgent(event: NotificationOpenedEvent): Promise<void> {
      const onServer = servers().find((server) => server.active)?.id === event.serverId;
      if (!onServer && !(await selectServer(event.serverId, false))) return;
      if (event.channelId) {
        setPendingChannelSelection(event.channelId);
        return;
      }
      if (event.threadId) setPendingThreadSelection({ agentId: event.agentId, threadId: event.threadId });
      setPendingAgentSelection(event.agentId);
    }

    onSettled(() =>
      serversPort().notifications.onOpened((event) => {
        void openNotifiedAgent(event).catch(() => undefined);
      }),
    );

    async function openNotifiedWorkflow(event: WorkflowNotificationOpenedEvent): Promise<void> {
      const onServer = servers().find((server) => server.active)?.id === event.serverId;
      if (!onServer && !(await selectServer(event.serverId, false))) return;
      windowPage.openWorkflows(null, event);
    }

    onSettled(() =>
      serversPort().notifications.onWorkflowOpened((event) => {
        void openNotifiedWorkflow(event).catch(() => undefined);
      }),
    );

    if (!chatWindow)
      watchAgentWorkflows({
        activeServer: () => servers().find((server) => server.active),
        workflowsOnScreen: () => windowPage.page() === "workflows",
        agentName: (agentId) => agentList().find((agent) => agent.id === agentId)?.name,
        open: (workflow) => void openNotifiedWorkflow(workflow).catch(() => undefined),
      });

    return {
      selectServer,
      openInstalledMarketplaceAgent,
    };
  },
});

export const ServerSelectionProvider = ServerSelection.provider;
export const useServerSelection = ServerSelection.use;
