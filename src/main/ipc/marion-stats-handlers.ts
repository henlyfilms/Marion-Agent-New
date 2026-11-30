import { homedir } from "node:os";
import { join } from "node:path";
import type { AppTranslate } from "@marion/i18n";
import { type BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MarionStatsService } from "../marion-stats/marion-stats-service";
import { OLD_MARION_DATABASE_FILE, OLD_MARION_DATABASE_FOLDER } from "../marion-stats/old-stats-reader";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { parseMarionStatsInput } from "./marion-stats-inputs";

export interface MarionStatsIpcDependencies {
  marionStats: MarionStatsService;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function marionStatsIpcHandlers({
  marionStats,
  getMainWindow,
  translate,
}: MarionStatsIpcDependencies): Pick<IpcGroupHandlers, "marionStats"> {
  const chooseStatsFile = async (): Promise<string | null> => {
    const mainWindow = getMainWindow();
    const options: OpenDialogOptions = {
      title: translate("dialog.chooseMarionStats"),
      defaultPath: join(homedir(), ...OLD_MARION_DATABASE_FOLDER, OLD_MARION_DATABASE_FILE),
      properties: ["openFile", "showHiddenFiles"],
      filters: [{ name: translate("dialog.filter.marionStats"), extensions: ["db", "json"] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  };

  return {
    marionStats: {
      importStats: handler(async () => {
        const path = await chooseStatsFile();
        return path ? runCauseEffect(marionStats.importFile(path)) : null;
      }),
      summary: payloadHandler(parseMarionStatsInput, (input) => runCauseEffect(marionStats.summary(input))),
    },
  };
}
