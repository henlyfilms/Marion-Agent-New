import type { AgentService } from "../../backend/agent-service";
import {
  parseAgentId,
  parseCreateAgentMemory,
  parseDeleteAgentMemory,
  parseSetAgentMemoryInclusion,
  parseUpdateAgentMemory,
} from "./agent-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

interface MemoryIpcDependencies {
  service: AgentService;
}

export function memoryIpcHandlers({ service }: MemoryIpcDependencies): Pick<IpcGroupHandlers, "agentMemories"> {
  return {
    agentMemories: {
      getMemorySelection: scopedHandler(parseAgentId, (agentId) => service.getMemorySelection(agentId)),
      setMemoryInclusion: scopedHandler(parseSetAgentMemoryInclusion, (input) => service.setMemoryInclusion(input)),
      listMemories: scopedHandler(parseAgentId, (agentId) => service.listMemories(agentId)),
      createMemory: scopedHandler(parseCreateAgentMemory, (parsed) => service.createMemory(parsed)),
      updateMemory: scopedHandler(parseUpdateAgentMemory, (parsed) => service.updateMemory(parsed)),
      deleteMemory: scopedHandler(parseDeleteAgentMemory, (parsed) => service.deleteMemory(parsed)),
      clearMemories: scopedHandler(parseAgentId, (agentId) => service.clearMemories(agentId)),
    },
  };
}
