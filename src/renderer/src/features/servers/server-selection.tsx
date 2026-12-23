import type { NotificationOpenedEvent, WorkflowNotificationOpenedEvent } from "@marion/contracts/ipc";
import { onSettled } from "solid-js";
import { usePlatform } from "../../platform";
import { createSimpleContext } from "../../simple-context";
import { useAgents } from "../agents/agents-context";
import { useOptionalMarionCode } from "../marion-code/marion-code-context";
import { useWindowPage } from "../window/window-page-context";
import { watchAgentWorkflows } from "../workflows/agent-workflow-toast";
import { useServerSwitch } from "./server-switch";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";

const ServerSelection = createSimpleContext({
  name: "Server selection",
  init: () => {
    const { servers, activateServer } = useServers();
    const { setPendingAgentSelection, setPendingChannelSelection, setPendingThreadSelection } = useServerSwitch();
    const { agentList, agentSetupOpen, creatingAgent } = useAgents();
    const { chatWindow } = usePlatform();
    const windowPage = useWindowPage();
    const marionCode = useOptionalMarionCode();

    async function selectServer(serverId: string, _trackSelection = true): Promise<boolean> {
      if (agentSetupOpen() && creatingAgent()) return false;
      if (chatWindow) return false;
      return activateServer(serverId);
    }

    async function openBotOn(serverId: string, agentId: string): Promise<boolean> {
      const active = servers().find((server) => server.active)?.id;
      if (active !== serverId && !(await selectServer(serverId))) return false;
      setPendingAgentSelection(agentId);
      return true;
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
      marionCode?.closeMarionCode();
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
      openBotOn,
      selectServer,
    };
  },
});

export const ServerSelectionProvider = ServerSelection.provider;
export const useServerSelection = ServerSelection.use;
