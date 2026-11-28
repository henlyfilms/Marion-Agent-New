import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { runCauseEffect } from "../../backend/effect-boundary";
import { type BackgroundProcessAgent, listBackgroundProcesses, stopBackgroundProcess } from "../background-processes";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { requireString } from "./validation";

export interface BackgroundProcessIpcDependencies {
  platform: NodeJS.Platform;
  agents: () => readonly BackgroundProcessAgent[];
}

export function backgroundProcessIpcHandlers({
  platform,
  agents,
}: BackgroundProcessIpcDependencies): Pick<IpcGroupHandlers, "backgroundProcesses"> {
  return {
    backgroundProcesses: {
      list: scopedQueryHandler(() => runCauseEffect(listBackgroundProcesses(platform, agents()))),
      stop: scopedHandler(
        (value) => requireString(value, "id", INPUT_LIMITS.identifier),
        (id) => runCauseEffect(stopBackgroundProcess(platform, id)),
      ),
    },
  };
}
