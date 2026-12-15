import {
  type ModelSelection,
  ProviderDriverKind,
  type ProviderInstanceId,
  ProviderSetupError,
} from "@marion-code/contracts";
import { extractOpenCodeElicitationForm } from "@marion-code/provider-acp-registry/server/opencodeAcp";
import type * as AcpSessionRuntime from "@marion-code/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@marion-code/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@marion-code/provider-acp/server/nativeLogging";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@marion-code/provider-core/server/adapterDriver";
import { makeProviderFailure } from "@marion-code/provider-core/server/failure";
import type * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@marion-code/provider-core/server/instanceEnvironment";
import type * as McpProviderSessions from "@marion-code/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@marion-code/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@marion-code/provider-core/server/ProviderHost";
import * as HostProcess from "@marion-code/shared/HostProcess";
import { readCustomModelEntries } from "@marion-code/shared/model";
import { resolveSelfInvocation, type SelfInvocation } from "@marion-code/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as MutableRef from "effect/MutableRef";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import { OllamaSettings } from "../settings.ts";
import {
  OLLAMA_DEFAULT_MODEL_SLUG,
  ollamaInvalidAnswerMessage,
  ollamaModelName,
  ollamaNoModelsMessage,
  ollamaNotRunningMessage,
  openCodeModelId,
  probeOllama,
  resolveOllamaBaseUrl,
  type OllamaProbeResult,
} from "./ollamaApi.ts";
import {
  buildOpenCodeOllamaConfig,
  makeOllamaAcpRuntime,
  ollamaHarnessCommand,
  OPENCODE_CONFIG_CONTENT_ENV,
} from "./openCodeHarness.ts";

export const OLLAMA_PROVIDER = ProviderDriverKind.make("ollama");
const DEFAULT_OLLAMA_SETTINGS = Schema.decodeSync(OllamaSettings)({});
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const OllamaProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
  },
};

export interface OllamaAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: OllamaSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly probe: Effect.Effect<OllamaProbeResult>;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
}

export interface OllamaLaunchPlan {
  readonly baseUrl: string;
  readonly modelNames: ReadonlyArray<string>;
  readonly defaultModelName: string;
}

export function planOllamaLaunch(
  probe: OllamaProbeResult,
  customModelNames: ReadonlyArray<string>,
):
  | { readonly _tag: "ready"; readonly plan: OllamaLaunchPlan }
  | { readonly _tag: "blocked"; readonly detail: string } {
  if (probe.status === "unreachable") {
    return { _tag: "blocked", detail: ollamaNotRunningMessage(probe.baseUrl) };
  }
  if (probe.status === "invalid") {
    return { _tag: "blocked", detail: ollamaInvalidAnswerMessage(probe.baseUrl) };
  }
  const modelNames = [
    ...new Set([...probe.models.map((model) => model.name), ...customModelNames]),
  ];
  const defaultModelName = modelNames[0];
  if (defaultModelName === undefined) {
    return { _tag: "blocked", detail: ollamaNoModelsMessage(probe.modelsWithoutTools) };
  }
  return { _tag: "ready", plan: { baseUrl: probe.baseUrl, modelNames, defaultModelName } };
}

function ollamaPromptFailure(cause: unknown) {
  return makeProviderFailure({
    cause,
    ...(isAcpRequestError(cause) ? { message: cause.errorMessage, code: String(cause.code) } : {}),
    class: "provider_error",
  });
}

function makeOllamaAcpAdapterFlavor(options: OllamaAdapterV2Options): AcpAdapterV2Flavor {
  const customModelNames = readCustomModelEntries(options.settings.customModels).map((entry) =>
    ollamaModelName(entry.slug),
  );
  const defaultModelName = MutableRef.make<string | undefined>(undefined);
  const command = ollamaHarnessCommand(options.settings);
  const makeRuntime = (
    input: AcpAdapterV2RuntimeInput,
  ): Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
  > =>
    Effect.gen(function* () {
      const { runtimePolicy: _runtimePolicy, processEnvironment, ...runtimeInput } = input;
      const launch = planOllamaLaunch(yield* options.probe, customModelNames);
      if (launch._tag === "blocked") {
        yield* Effect.logWarning("Ollama session start refused", {
          instanceId: options.instanceId,
          detail: launch.detail,
        });
        return yield* new EffectAcpErrors.AcpSpawnError({
          command,
          cause: new ProviderSetupError({
            instanceId: options.instanceId,
            operation: "OllamaAdapterV2.makeRuntime",
            detail: launch.detail,
          }),
        });
      }
      MutableRef.set(defaultModelName, launch.plan.defaultModelName);
      return yield* makeOllamaAcpRuntime({
        ...runtimeInput,
        settings: options.settings,
        environment: {
          ...options.environment,
          ...processEnvironment,
          [OPENCODE_CONFIG_CONTENT_ENV]: buildOpenCodeOllamaConfig(launch.plan),
        },
      });
    });
  return {
    driver: OLLAMA_PROVIDER,
    runtimeHarness: "Ollama",
    capabilities: OllamaProviderCapabilitiesV2,
    customModels: customModelNames.map(openCodeModelId),
    compactViaAdvertisedCommand: true,
    extractElicitationForm: extractOpenCodeElicitationForm,
    makeRuntime,
    promptFailure: ollamaPromptFailure,
    resolveModelId: (selection: ModelSelection) => {
      const requested = ollamaModelName(selection.model);
      if (requested.length > 0 && requested !== OLLAMA_DEFAULT_MODEL_SLUG) {
        return openCodeModelId(requested);
      }
      const fallback = MutableRef.get(defaultModelName);
      return fallback === undefined ? undefined : openCodeModelId(fallback);
    },
  };
}

export const makeOllamaAdapterV2 = Effect.fn("makeOllamaAdapterV2")(function* (
  options: OllamaAdapterV2Options,
) {
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeOllamaAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
});

export type OllamaAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const OllamaAdapterV2Driver: ProviderAdapterDriver<
  OllamaSettings,
  OllamaAdapterV2DriverEnv
> = {
  driverKind: OLLAMA_PROVIDER,
  configSchema: OllamaSettings,
  defaultConfig: (): OllamaSettings => DEFAULT_OLLAMA_SETTINGS,
  create: Effect.fn("OllamaAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<OllamaSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const httpClient = yield* HttpClient.HttpClient;
      const environment = yield* mergeProviderInstanceEnvironment(
        input.environment,
        hostEnvironment,
      );
      const baseUrl = resolveOllamaBaseUrl(input.config, environment);
      return yield* makeOllamaAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment,
        selfInvocation,
        probe: probeOllama(baseUrl).pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: OLLAMA_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: OLLAMA_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Ollama ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
};
