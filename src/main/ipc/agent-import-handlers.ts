import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseAgentImportSkillSource,
  parseApplyAgentImportInput,
  parseApplyHermesImportInput,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { app, type BrowserWindow, dialog, type OpenDialogOptions, type SaveDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { AgentImportService } from "../agent-import-service";
import { hermesRoot, profileRoot } from "../hermes-import-reader";
import type { HermesImportService } from "../hermes-import-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { stringPayload } from "./validation";

export interface AgentImportIpcDependencies {
  agentImport: AgentImportService;
  hermesImport: HermesImportService;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
  exportSkillDirectory: string;
}

export function agentImportIpcHandlers({
  agentImport,
  hermesImport,
  getMainWindow,
  translate,
  exportSkillDirectory,
}: AgentImportIpcDependencies): Pick<IpcGroupHandlers, "agentImport"> {
  const chooseExport = async (): Promise<string | null> => {
    const mainWindow = getMainWindow();
    const options: OpenDialogOptions = {
      title: translate("dialog.chooseAgentExport"),
      properties: ["openFile"],
      filters: [{ name: translate("dialog.filter.agentExports"), extensions: ["zip"] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  };

  const chooseHermesFolder = async (): Promise<string | null> => {
    const mainWindow = getMainWindow();
    const options: OpenDialogOptions = {
      title: translate("dialog.chooseHermesFolder"),
      defaultPath: hermesRoot(),
      properties: ["openDirectory", "showHiddenFiles"],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  };

  return {
    agentImport: {
      choose: scopedQueryHandler(async () => {
        const path = await chooseExport();
        return path ? runCauseEffect(agentImport.stage(path)) : null;
      }),
      apply: scopedHandler(parseApplyAgentImportInput, (input) => runCauseEffect(agentImport.apply(input))),
      discard: scopedHandler(stringPayload("token"), (token) => Effect.runPromise(agentImport.discard(token))),
      readSkill: payloadHandler(parseAgentImportSkillSource, (source) =>
        readFile(join(exportSkillDirectory, source, "SKILL.md"), "utf8"),
      ),
      saveSkill: payloadHandler(parseAgentImportSkillSource, async (source) => {
        const mainWindow = getMainWindow();
        const options: SaveDialogOptions = {
          title: translate("dialog.saveExportSkill"),
          defaultPath: join(app.getPath("downloads"), "SKILL.md"),
          filters: [{ name: "Markdown", extensions: ["md"] }],
        };
        const result = mainWindow
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return { saved: false };
        await copyFile(join(exportSkillDirectory, source, "SKILL.md"), result.filePath);
        return { saved: true };
      }),
      readHermes: scopedQueryHandler(() => runCauseEffect(hermesImport.stage(hermesRoot()))),
      chooseHermes: handler(async () => {
        const folder = await chooseHermesFolder();
        if (!folder) return null;
        const preview = await runCauseEffect(hermesImport.stage(profileRoot(folder)));
        if (!preview) throw new Error(sourceText("error.import.hermesNoProfiles"));
        return preview;
      }),
      applyHermes: scopedHandler(parseApplyHermesImportInput, (input) => runCauseEffect(hermesImport.apply(input))),
      discardHermes: scopedHandler(stringPayload("token"), (token) => Effect.runPromise(hermesImport.discard(token))),
    },
  };
}
