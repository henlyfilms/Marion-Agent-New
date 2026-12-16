import {
  type ModelCapabilities,
  type RuntimeMode,
  type ServerProviderModel,
} from "@marion-code/contracts";
import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  isCommandMissingCause,
  parseCliVersionResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@marion-code/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@marion-code/shared/model";
import { resolveSpawnCommand } from "@marion-code/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import type { OllamaSettings } from "../settings.ts";
import {
  ollamaInvalidAnswerMessage,
  ollamaNoModelsMessage,
  ollamaNotRunningMessage,
  type OllamaModel,
  type OllamaProbeResult,
} from "./ollamaApi.ts";
import { ollamaHarnessCommand } from "./openCodeHarness.ts";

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
const HARNESS_VERSION_PROBE_TIMEOUT_MS = 10_000;
const DISABLED_MESSAGE = "Ollama is disabled in Marion Code settings.";

export function ollamaServerModels(
  models: ReadonlyArray<OllamaModel>,
): ReadonlyArray<ServerProviderModel> {
  return models.map((model, index) => ({
    slug: model.name,
    name: model.name,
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

const runHarnessVersion = Effect.fn("OllamaProvider.runHarnessVersion")(function* (
  settings: OllamaSettings,
  environment: NodeJS.ProcessEnv,
) {
  const command = ollamaHarnessCommand(settings);
  const spawnCommand = yield* resolveSpawnCommand(command, ["--version"], { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

export const checkOllamaProviderStatus = Effect.fn("checkOllamaProviderStatus")(function* (
  settings: OllamaSettings,
  environment: NodeJS.ProcessEnv,
  probe: Effect.Effect<OllamaProbeResult>,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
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

  const command = ollamaHarnessCommand(settings);
  const harness = yield* runHarnessVersion(settings, providerProbeEnvironment(environment)).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("ollama", HARNESS_VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(harness) || Option.isNone(harness.success)) {
    const missing = Result.isFailure(harness) && isCommandMissingCause(harness.failure);
    yield* Effect.logWarning("Ollama agent binary check failed", {
      command,
      missing,
      ...(Result.isFailure(harness) ? { cause: harness.failure } : { timedOut: true }),
    });
    return snapshot(settings, checkedAt, {
      installed: !missing,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: missing
        ? `The agent binary (\`${command}\`) is not installed or not on PATH. Marion Code needs OpenCode to run Ollama models.`
        : `Failed to run \`${command} --version\`.`,
    });
  }
  if (harness.success.value.code !== 0 || parseCliVersionResult(harness.success.value) === null) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: `The agent binary (\`${command}\`) is installed but failed to run.`,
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
