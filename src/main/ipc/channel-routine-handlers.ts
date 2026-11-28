import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import {
  parseChannelId,
  parseCreateChannelRoutine,
  parseDeleteChannelRoutine,
  parseListChannelRoutineRuns,
  parseTestChannelRoutine,
  parseUpdateChannelRoutine,
} from "./agent-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

interface ChannelRoutineIpcDependencies {
  service: AgentService;
}

export function channelRoutineIpcHandlers({
  service,
}: ChannelRoutineIpcDependencies): Pick<IpcGroupHandlers, "channelRoutines"> {
  return {
    channelRoutines: {
      listChannelRoutines: scopedHandler(parseChannelId, (channelId) => service.listChannelRoutines(channelId)),
      createChannelRoutine: scopedHandler(parseCreateChannelRoutine, (parsed) => service.createChannelRoutine(parsed)),
      updateChannelRoutine: scopedHandler(parseUpdateChannelRoutine, (parsed) => service.updateChannelRoutine(parsed)),
      deleteChannelRoutine: scopedHandler(parseDeleteChannelRoutine, (parsed) => service.deleteChannelRoutine(parsed)),
      testChannelRoutine: scopedHandler(parseTestChannelRoutine, (parsed) =>
        runCauseEffect(service.testChannelRoutine(parsed)),
      ),
      listChannelRoutineRuns: scopedHandler(parseListChannelRoutineRuns, (parsed) =>
        service.listChannelRoutineRuns(parsed, true),
      ),
    },
  };
}
