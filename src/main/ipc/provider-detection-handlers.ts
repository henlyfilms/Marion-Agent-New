import { Effect } from "effect";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ProviderDetection } from "../provider-detection";
import type { ProviderDetectionSettingsStore } from "../provider-detection-settings-store";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { parseDiscoverModels, parseProviderDetectionSettings } from "./provider-detection-inputs";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

export interface ProviderDetectionIpcDependencies {
  detection: ProviderDetection;
  settings: Pick<ProviderDetectionSettingsStore, "get" | "set">;
}

export function providerDetectionIpcHandlers({
  detection,
  settings,
}: ProviderDetectionIpcDependencies): Pick<IpcGroupHandlers, "providerDetection"> {
  return {
    providerDetection: {
      scanModelServers: scopedQueryHandler(() => Effect.runPromise(detection.scanModelServers())),
      scanAgents: scopedQueryHandler(() => Effect.runPromise(detection.scanAgents())),
      discoverModels: scopedHandler(parseDiscoverModels, (input) => Effect.runPromise(detection.discoverModels(input))),
      getSettings: scopedQueryHandler(() => settings.get()),
      setSettings: scopedHandler(parseProviderDetectionSettings, (next) => runCauseEffect(settings.set(next))),
    },
  };
}
