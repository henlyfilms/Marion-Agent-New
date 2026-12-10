import type { MarionCodePickFolderInput } from "@marion/contracts/ipc";
import type { BrowserWindow } from "electron";
import { dialog } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MarionCodeService } from "../marion-code/marion-code-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject } from "./validation";

export interface MarionCodeIpcDependencies {
  marionCode: MarionCodeService;
  getMainWindow: () => BrowserWindow | null;
}

function parsePickFolderInput(value: unknown): MarionCodePickFolderInput | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value)) throw new Error("Invalid folder picker input.");
  if (value.initialPath !== undefined && typeof value.initialPath !== "string") {
    throw new Error("Invalid folder picker path.");
  }
  return { initialPath: value.initialPath };
}

export function marionCodeIpcHandlers({
  marionCode,
  getMainWindow,
}: MarionCodeIpcDependencies): Pick<IpcGroupHandlers, "marionCode"> {
  return {
    marionCode: {
      getStatus: handler(() => runCauseEffect(marionCode.status())),
      ensureStarted: handler(() => runCauseEffect(marionCode.ensureStarted())),
      restart: handler(() => runCauseEffect(marionCode.restart())),
      pickFolder: payloadHandler(parsePickFolderInput, async (input) => {
        const parent = getMainWindow();
        const options = {
          properties: ["openDirectory" as const],
          ...(input?.initialPath ? { defaultPath: input.initialPath } : {}),
        };
        const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      }),
    },
  };
}
