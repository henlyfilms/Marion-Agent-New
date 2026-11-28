import type { MarionDesktopApi } from "@marion/contracts/ipc";
import type { AgentFolderCalls } from "@marion/ui/features/conversation/AgentFolders";
import type {
  AgentInstructionsCalls,
  AgentInstructionsFileCalls,
} from "@marion/ui/features/conversation/AgentInstructionsView";

export function agentFolderCalls(): AgentFolderCalls {
  return {
    list: (agentId) => window.marion.agent.listAgentFolders(agentId),
    choose: (agentId, replace) =>
      window.marion.agent.chooseAgentFolder(replace === undefined ? { agentId } : { agentId, replace }),
    add: (agentId, path) => window.marion.agent.addAgentFolder({ agentId, path }),
    remove: (agentId, path) => window.marion.agent.removeAgentFolder({ agentId, path }),
    drop: (agentId, folder) => window.marion.agent.addDroppedAgentFolder(agentId, folder),
    exclude: (agentId) => window.marion.agent.chooseAgentExclusion(agentId),
    addExclusion: (agentId, path) => window.marion.agent.addAgentExclusion({ agentId, path }),
    include: (agentId, path) => window.marion.agent.removeAgentExclusion({ agentId, path }),
  };
}

export type AgentInstructionsApi = Pick<MarionDesktopApi["agent"], "readAgentInstructions" | "saveAgentInstructions">;

type InstructionsWatcher = Parameters<AgentInstructionsFileCalls["watch"]>[0];

const instructionsWatchers = new Map<string, Set<InstructionsWatcher>>();

function watchersOf(serverKey: string): Set<InstructionsWatcher> {
  let watchers = instructionsWatchers.get(serverKey);
  if (!watchers) {
    watchers = new Set();
    instructionsWatchers.set(serverKey, watchers);
  }
  return watchers;
}

export function agentInstructionsCalls(
  serverId?: string,
  api?: AgentInstructionsApi,
): Omit<AgentInstructionsCalls, "openLink"> {
  const watchers = watchersOf(serverId ?? "");
  const agent = () => api ?? window.marion.agent;
  return {
    read: (agentId) => agent().readAgentInstructions(agentId, serverId),
    save: async (agentId, text, expected) => {
      const file = await agent().saveAgentInstructions({ agentId, text, expected }, serverId);
      for (const watcher of watchers) watcher(agentId, file);
      return file;
    },
    watch: (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    reveal: serverId === undefined ? (agentId) => window.marion.agent.revealAgentInstructions(agentId) : undefined,
  };
}
