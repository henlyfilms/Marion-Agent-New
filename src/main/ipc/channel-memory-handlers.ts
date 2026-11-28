import type { AgentService } from "../../backend/agent-service";
import {
  parseChannelId,
  parseCreateChannelMemory,
  parseDeleteChannelMemory,
  parseUpdateChannelMemory,
} from "./agent-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

interface ChannelMemoryIpcDependencies {
  service: AgentService;
}

export function channelMemoryIpcHandlers({
  service,
}: ChannelMemoryIpcDependencies): Pick<IpcGroupHandlers, "channelMemories"> {
  return {
    channelMemories: {
      listChannelMemories: scopedHandler(parseChannelId, (channelId) => service.listChannelMemories(channelId)),
      createChannelMemory: scopedHandler(parseCreateChannelMemory, (parsed) => service.createChannelMemory(parsed)),
      updateChannelMemory: scopedHandler(parseUpdateChannelMemory, (parsed) => service.updateChannelMemory(parsed)),
      deleteChannelMemory: scopedHandler(parseDeleteChannelMemory, (parsed) => service.deleteChannelMemory(parsed)),
      clearChannelMemories: scopedHandler(parseChannelId, (channelId) => service.clearChannelMemories(channelId)),
    },
  };
}
