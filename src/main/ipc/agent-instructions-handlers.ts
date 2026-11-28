import { parseSaveAgentInstructionsInput } from "@openbot/contracts/ipc";
import { shell } from "electron";
import type { AgentInstructionsFiles } from "../agent-instructions-files";
import { parseAgentId } from "./agent-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

export interface AgentInstructionsIpcDependencies {
  files: AgentInstructionsFiles;
}

export function agentInstructionsIpcHandlers({
  files,
}: AgentInstructionsIpcDependencies): Pick<IpcGroupHandlers, "agentInstructions"> {
  return {
    agentInstructions: {
      readAgentInstructions: scopedHandler(parseAgentId, (agentId) => files.read(agentId)),
      saveAgentInstructions: scopedHandler(parseSaveAgentInstructionsInput, (input) => files.save(input)),
      revealAgentInstructions: payloadHandler(parseAgentId, async (agentId) => {
        shell.showItemInFolder(await files.revealPath(agentId));
      }),
    },
  };
}
