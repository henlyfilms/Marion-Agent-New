import type { AppTranslate } from "@openbot/i18n";
import { Effect } from "effect";
import { type BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MarionImportService } from "../marion-import/marion-import-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { parseApplyMarionImportInput } from "./marion-import-inputs";
import { stringPayload } from "./validation";

export interface MarionImportIpcDependencies {
  marionImport: MarionImportService;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function marionImportIpcHandlers({
  marionImport,
  getMainWindow,
  translate,
}: MarionImportIpcDependencies): Pick<IpcGroupHandlers, "marionImport"> {
  const chooseExport = async (): Promise<string | null> => {
    const mainWindow = getMainWindow();
    const options: OpenDialogOptions = {
      title: translate("dialog.chooseMarionExport"),
      properties: ["openFile"],
      filters: [{ name: translate("dialog.filter.marionExports"), extensions: ["md"] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  };

  return {
    marionImport: {
      choose: handler(async () => {
        const path = await chooseExport();
        return path ? runCauseEffect(marionImport.stage(path)) : null;
      }),
      apply: payloadHandler(parseApplyMarionImportInput, (input) => runCauseEffect(marionImport.apply(input))),
      discard: payloadHandler(stringPayload("token"), (token) => Effect.runPromise(marionImport.discard(token))),
    },
  };
}
