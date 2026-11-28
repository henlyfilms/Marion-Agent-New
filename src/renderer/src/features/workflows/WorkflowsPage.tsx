import { useTurns } from "../../turns";
import { useAuth } from "../account/account-context";
import { useAgents } from "../agents/agents-context";
import { useSetup } from "../onboarding/onboarding-context";
import { useServers } from "../servers/servers-context";
import { usePresence } from "../team/team-context";
import { useUsage } from "../usage/usage-context";
import { WorkflowsCanvas } from "./WorkflowsCanvas";
import { workflowAgentProgress } from "./workflow-agent-progress";
import { desktopWorkflowHost, type WorkflowHost } from "./workflows-port";

export function WorkflowsPage(props: { serverId: string }) {
  const { servers } = useServers();
  const server = () => servers().find((entry) => entry.id === props.serverId);
  return (
    <DesktopWorkflowsCanvas
      serverId={props.serverId}
      host={desktopWorkflowHost(props.serverId)}
      admin={server() !== undefined}
    />
  );
}

function DesktopWorkflowsCanvas(props: { serverId: string; host: WorkflowHost; admin: boolean }) {
  const { agentList, agentStatus, modelOptions, serverSetupChoice } = useAgents();
  const { setupState } = useSetup();
  const { owner } = useAuth();
  const { turnProgress, turnStepLines } = useTurns();
  const usage = useUsage();
  const { readerMemberId } = usePresence();
  const selfMemberId = readerMemberId;
  const request = {
    workflowId: () => {
      const requested = usage.workflowRequest();
      return requested?.serverId === props.serverId ? requested.workflowId : undefined;
    },
    taken: usage.takeWorkflowRequest,
  };
  return (
    <WorkflowsCanvas
      host={props.host}
      serverId={props.serverId}
      admin={props.admin}
      agents={agentList()}
      models={modelOptions()}
      status={agentStatus()}
      self={owner()?.name ?? undefined}
      preference={serverSetupChoice() ?? setupState()}
      request={request}
      agentProgress={(agentId) => workflowAgentProgress(agentId, turnProgress()[agentId], turnStepLines())}
      selfMemberId={selfMemberId()}
    />
  );
}
