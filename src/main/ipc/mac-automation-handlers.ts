import { Effect } from "effect";
import { readMacAccessState, requestMacAccessItem } from "../mac-access";
import { requestMacAutomation } from "../mac-automation";
import { parseMacAccessItem, parseMacAutomationTargets } from "./app-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

export interface MacAutomationIpcDependencies {
  platform: NodeJS.Platform;
}

export function macAutomationIpcHandlers({
  platform,
}: MacAutomationIpcDependencies): Pick<IpcGroupHandlers, "macAutomation"> {
  return {
    macAutomation: {
      request: payloadHandler(parseMacAutomationTargets, (targets) =>
        Effect.runPromise(requestMacAutomation(platform, targets)),
      ),
      requestItem: payloadHandler(parseMacAccessItem, (item) =>
        Effect.runPromise(requestMacAccessItem(platform, item)),
      ),
      accessState: payloadHandler(parseMacAccessItem, async (item) => readMacAccessState(platform, item)),
    },
  };
}
