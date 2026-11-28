import { parseBrowseChannelFoldersInput, parseChannelFolderInput } from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import type { BrowserWindow } from "electron";
import type { ChannelFolders } from "../channel-folders";
import { pickFolder } from "../folder-dialog";
import { parseChannelId } from "./agent-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

export interface ChannelFolderIpcDependencies {
  folders: ChannelFolders;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function channelFolderIpcHandlers({
  folders,
  getMainWindow,
  translate,
}: ChannelFolderIpcDependencies): Pick<IpcGroupHandlers, "channelFolders"> {
  return {
    channelFolders: {
      listChannelFolders: scopedHandler(parseChannelId, (channelId) => folders.list(channelId)),
      chooseChannelFolder: payloadHandler(parseChannelId, async (channelId) => {
        const channel = folders.requireChannel(channelId);
        const picked = await pickFolder(getMainWindow(), {
          title: translate("dialog.chooseChannelFolder", { channel: channel.name }),
          properties: ["openDirectory", "createDirectory"],
        });
        if (picked === undefined) return { outcome: "cancelled", list: await folders.list(channelId) };
        return folders.add(channelId, picked);
      }),
      addChannelFolder: scopedHandler(parseChannelFolderInput, ({ channelId, path }) => folders.add(channelId, path)),
      removeChannelFolder: scopedHandler(parseChannelFolderInput, ({ channelId, path }) =>
        folders.remove(channelId, path),
      ),
      browseChannelFolders: scopedHandler(parseBrowseChannelFoldersInput, () => {
        throw new Error(sourceText("error.team.folderUnavailable"));
      }),
    },
  };
}
