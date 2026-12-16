import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { IPC_ENDPOINTS, type LocalSigningSetupResult } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { app, BrowserWindow } from "electron";
import { type LocalSigningContext, readLocalSigningStatus, runCommand, setUpLocalSigning } from "../local-signing";
import { macHealthProbes, readMacAccessState, requestMacAccessItem } from "../mac-access";
import { requestMacAutomation } from "../mac-automation";
import { askMacPermission, checkMacPermissionHealth } from "../mac-permission-health";
import { sendToRenderer } from "../renderer-ipc";
import { parseMacAccessItem, parseMacAutomationTargets, parseMacHealthTarget } from "./app-inputs";
import { eventHandler, handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

export interface MacAutomationIpcDependencies {
  platform: NodeJS.Platform;
}

const SIGNING_SCRIPT = "setup-local-signing.sh";

function signingScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "signing", SIGNING_SCRIPT)
    : resolve(__dirname, "../../scripts", SIGNING_SCRIPT);
}

function signingContext(platform: NodeJS.Platform): LocalSigningContext {
  const scriptPath = signingScriptPath();
  return {
    platform,
    scriptPath,
    scriptExists: () => existsSync(scriptPath),
    executablePath: process.execPath,
    run: runCommand,
  };
}

export function macAutomationIpcHandlers({
  platform,
}: MacAutomationIpcDependencies): Pick<IpcGroupHandlers, "macAutomation"> {
  let setup: Promise<LocalSigningSetupResult> | null = null;
  return {
    macAutomation: {
      request: payloadHandler(parseMacAutomationTargets, (targets) =>
        Effect.runPromise(requestMacAutomation(platform, targets)),
      ),
      requestItem: payloadHandler(parseMacAccessItem, (item) =>
        Effect.runPromise(requestMacAccessItem(platform, item)),
      ),
      accessState: payloadHandler(parseMacAccessItem, async (item) => readMacAccessState(platform, item)),
      health: handler(() => checkMacPermissionHealth(macHealthProbes(platform))),
      askHealth: payloadHandler(parseMacHealthTarget, (target) => askMacPermission(macHealthProbes(platform), target)),
      signingStatus: handler(() => readLocalSigningStatus(signingContext(platform))),
      setUpSigning: eventHandler((event) => {
        if (setup) return setup;
        const window = BrowserWindow.fromWebContents(event.sender);
        setup = setUpLocalSigning(signingContext(platform), (step) =>
          sendToRenderer(window, IPC_ENDPOINTS.macAutomation.signingProgress, step),
        ).finally(() => {
          setup = null;
        });
        return setup;
      }),
    },
  };
}
