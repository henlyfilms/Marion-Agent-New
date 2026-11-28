import { join } from "node:path";
import {
  type AgentExclusionChange,
  parseAddAgentFolderInput,
  parseAgentFolderInput,
  parseBrowseAgentFoldersInput,
  parseChooseAgentFolderInput,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import type { BrowserWindow } from "electron";
import type { AgentFolders } from "../agent-folders";
import { pickFolder } from "../folder-dialog";
import { parseAgentId } from "./agent-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

export interface AgentFolderIpcDependencies {
  folders: AgentFolders;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function agentFolderIpcHandlers({
  folders,
  getMainWindow,
  translate,
}: AgentFolderIpcDependencies): Pick<IpcGroupHandlers, "agentFolders"> {
  return {
    agentFolders: {
      listAgentFolders: scopedHandler(parseAgentId, (agentId) => folders.list(agentId)),
      chooseAgentFolder: payloadHandler(parseChooseAgentFolderInput, async ({ agentId, replace }) => {
        const agent = folders.requireAgent(agentId);
        const picked = await pickFolder(getMainWindow(), {
          title: translate("dialog.chooseAgentFolder", { agent: agent.name }),
          properties: ["openDirectory", "createDirectory"],
          ...(replace === undefined ? {} : { defaultPath: join(replace, "..") }),
        });
        if (picked === undefined) return { outcome: "cancelled", list: await folders.list(agentId) };
        return folders.add(agentId, picked, replace);
      }),
      addAgentFolder: scopedHandler(parseAddAgentFolderInput, ({ agentId, path, replace }) =>
        folders.add(agentId, path, replace),
      ),
      chooseAgentExclusion: payloadHandler(parseAgentId, async (agentId): Promise<AgentExclusionChange> => {
        const agent = folders.requireAgent(agentId);
        const picked = await pickFolder(getMainWindow(), {
          title: translate("dialog.chooseAgentExclusion", { agent: agent.name }),
          properties: ["openDirectory"],
          defaultPath: agent.additionalFolders?.[0] ?? agent.workspacePath,
        });
        if (picked === undefined) return { outcome: "cancelled", list: await folders.list(agentId) };
        return folders.exclude(agentId, picked);
      }),
      addAgentExclusion: scopedHandler(parseAgentFolderInput, ({ agentId, path }) => folders.exclude(agentId, path)),
      removeAgentExclusion: scopedHandler(parseAgentFolderInput, ({ agentId, path }) => folders.include(agentId, path)),
      removeAgentFolder: scopedHandler(parseAgentFolderInput, ({ agentId, path }) => folders.remove(agentId, path)),
      browseAgentFolders: scopedHandler(parseBrowseAgentFoldersInput, () => {
        throw new Error(sourceText("error.team.folderUnavailable"));
      }),
    },
  };
}
