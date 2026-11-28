import { untrack } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { useAgents } from "../agents/agents-context";
import { useServers } from "../servers/servers-context";
import { agentTasksPort } from "./agent-tasks-port";
import { createAgentTasks } from "./agent-tasks-state";

const AgentTasks = createSimpleContext({
  name: "AgentTasks",
  init: () => {
    const { activeServer, activeServerId } = useServers();
    const { activeAgentId, agentStatus } = useAgents();
    const scopeServerId = untrack(activeServerId);
    const local = () => {
      const server = activeServer();
      return !server || true;
    };
    return createAgentTasks({
      port: () => agentTasksPort(scopeServerId),
      activeAgentId,
      queuedMessageMovable: () => local() || true,
      available: () => local() || true,
      editable: () => local() || true,
      readable: () => local() || true,
      branchable: () => local() || true,
      filesAccepted: () => local() || true,
      repliable: () => local() || true,
      messageDeletable: () => local() || true,
      pageable: () => local() || true,
      aroundReadable: () => local() || true,
      archivedPageable: () => local() || true,
      reloadKey: () => {
        const server = activeServer();
        return `${server?.id ?? ""}:${server?.state ?? ""}:${agentStatus().phase}`;
      },
    });
  },
});

export const AgentTasksProvider = AgentTasks.provider;
export const useAgentTasks = AgentTasks.use;
