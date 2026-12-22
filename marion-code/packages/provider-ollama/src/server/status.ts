import {
  type ModelCapabilities,
  type RuntimeMode,
  type ServerProviderModel,
} from "@marion-code/contracts";
import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  providerModelsFromSettings,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@marion-code/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@marion-code/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { OllamaSettings } from "../settings.ts";
import { localModelNames } from "./localModelName.ts";
import {
  ollamaInvalidAnswerMessage,
  ollamaNoModelsMessage,
  ollamaNotRunningMessage,
  type OllamaModel,
  type OllamaProbeResult,
} from "./ollamaApi.ts";

const OLLAMA_SUPPORTED_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;
const OLLAMA_PRESENTATION = {
  displayName: "Ollama",
  badgeLabel: "Local",
  supportedRuntimeModes: OLLAMA_SUPPORTED_RUNTIME_MODES,
} as const;
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const DISABLED_MESSAGE = "Ollama is disabled in Marion Code settings.";

export function ollamaServerModels(
  models: ReadonlyArray<OllamaModel>,
): ReadonlyArray<ServerProviderModel> {
  const names = localModelNames(models.map((model) => model.name));
  return models.map((model, index) => ({
    slug: model.name,
    name: names[index] ?? model.name,
    isCustom: false,
    ...(index === 0 ? { isDefault: true } : {}),
    capabilities: EMPTY_CAPABILITIES,
  }));
}

const snapshot = (
  settings: OllamaSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  models: ReadonlyArray<OllamaModel> = [],
) =>
  buildServerProvider({
    presentation: OLLAMA_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: providerModelsFromSettings(
      ollamaServerModels(models),
      settings.customModels,
      EMPTY_CAPABILITIES,
    ),
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });

export const buildInitialOllamaProviderSnapshot = Effect.fn(
  "OllamaProvider.buildInitialOllamaProviderSnapshot",
)(function* (settings: OllamaSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return snapshot(settings, DateTime.formatIso(now), {
    installed: settings.enabled,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled ? "Checking Ollama..." : DISABLED_MESSAGE,
  });
});

export const checkOllamaProviderStatus = Effect.fn("checkOllamaProviderStatus")(function* (
  settings: OllamaSettings,
  probe: Effect.Effect<OllamaProbeResult>,
): Effect.fn.Return<ServerProviderDraft> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: DISABLED_MESSAGE,
    });
  }

  const ollama = yield* probe;
  if (ollama.status !== "ready") {
    return snapshot(settings, checkedAt, {
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message:
        ollama.status === "unreachable"
          ? ollamaNotRunningMessage(ollama.baseUrl)
          : ollamaInvalidAnswerMessage(ollama.baseUrl),
    });
  }
  if (ollama.models.length === 0 && settings.customModels.length === 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version: ollama.version,
      status: "error",
      auth: { status: "authenticated" },
      message: ollamaNoModelsMessage(ollama.modelsWithoutTools),
    });
  }
  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version: ollama.version,
      status: "ready",
      auth: { status: "authenticated" },
    },
    ollama.models,
  );
});
