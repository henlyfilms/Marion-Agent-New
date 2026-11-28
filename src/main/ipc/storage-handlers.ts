import {
  parseClearStorageInput,
  parseDeleteStoredFileInput,
  parseGetStorageUsageInput,
  parseLibraryFolderAction,
  parseOpenStorageLocationInput,
  parseOpenStoredFileInput,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { StorageAgent, StorageUsageService } from "../../backend/storage-usage";
import type { LibraryFoldersService } from "../library-folders-service";
import type { MachineAlertMonitor } from "../machine-alerts";
import type { ProviderRuntimeManager } from "../provider-runtime-manager";
import { agentRequest } from "./agent-inputs";
import { type OpenAttachmentDependencies, openAttachmentForServer } from "./attachment-handlers";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

export interface StorageIpcDependencies extends OpenAttachmentDependencies {
  storage: Pick<StorageUsageService, "usage" | "deleteFile" | "clear" | "disk">;
  libraryFolders: Pick<LibraryFoldersService, "snapshot" | "change" | "removeFiles">;
  machine: Pick<MachineAlertMonitor, "metrics">;
  providerRuntimes: Pick<ProviderRuntimeManager, "removableRuntimes" | "removeRemovableRuntimes">;
  agents: () => StorageAgent[];
  openPath: (path: string) => Promise<string>;
}

export function storageIpcHandlers({
  storage,
  libraryFolders,
  machine,
  providerRuntimes,
  mailbox,
  getMainWindow,
  translate,
  agents,
  openPath,
}: StorageIpcDependencies): Pick<IpcGroupHandlers, "storage"> {
  return {
    storage: {
      getUsage: scopedHandler(parseGetStorageUsageInput, (parsed) => runCauseEffect(storage.usage(parsed))),
      getDisk: scopedQueryHandler(() => runCauseEffect(storage.disk())),
      getMachineMetrics: scopedQueryHandler(() => runCauseEffect(machine.metrics())),
      deleteFile: scopedHandler(parseDeleteStoredFileInput, async (parsed) => {
        await runCauseEffect(storage.deleteFile(parsed.fileId));
        await runCauseEffect(libraryFolders.removeFiles([parsed.fileId]));
      }),
      clear: scopedHandler(parseClearStorageInput, (parsed) => runCauseEffect(storage.clear(parsed.category))),
      openFile: payloadHandler(agentRequest(parseOpenStoredFileInput), (scoped) => {
        const parsed = scoped.payload;
        return openAttachmentForServer({ mailbox, getMainWindow, translate }, scoped.serverId, {
          attachmentId: parsed.fileId,
          action: parsed.action,
        });
      }),
      getLibraryFolders: scopedQueryHandler(() => libraryFolders.snapshot()),
      changeLibraryFolders: scopedHandler(parseLibraryFolderAction, (action) =>
        runCauseEffect(libraryFolders.change(action)),
      ),
      openLocation: payloadHandler(parseOpenStorageLocationInput, async ({ agentId }) => {
        const agent = agents().find((candidate) => candidate.id === agentId);
        if (!agent) throw new Error(sourceText("error.storage.agentMissing"));
        const error = await openPath(agent.workspacePath);
        if (error) throw new Error(error);
      }),
      getRemovableRuntimes: handler(() => runCauseEffect(providerRuntimes.removableRuntimes())),
      removeRemovableRuntimes: handler(() => runCauseEffect(providerRuntimes.removeRemovableRuntimes())),
    },
  };
}
