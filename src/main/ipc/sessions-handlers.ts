import type { AgentService } from "../../backend/agent-service";
import { handler, type IpcGroupHandlers } from "./define-ipc-group";

export interface SessionsIpcDependencies {
  service: AgentService;
}

export function sessionsIpcHandlers({ service }: SessionsIpcDependencies): Pick<IpcGroupHandlers, "sessions"> {
  return {
    sessions: {
      list: handler(() => service.listSessions()),
    },
  };
}
