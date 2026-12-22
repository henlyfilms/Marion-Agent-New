import {
  type ModelSelection,
  ProviderDriverKind,
  type ProviderInstanceId,
  ProviderSetupError,
} from "@marion-code/contracts";
import * as AcpSessionRuntime from "@marion-code/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@marion-code/provider-acp/server/adapter";
import {
  acpPermissionDisposition,
  type AcpPermissionDisposition,
  unknownRecord,
} from "@marion-code/provider-acp/server/clientPolicy";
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
import type * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@marion-code/provider-core/server/ProviderHost";
import * as HostProcess from "@marion-code/shared/HostProcess";
import { readCustomModelEntries } from "@marion-code/shared/model";
import { resolveSelfInvocation, type SelfInvocation } from "@marion-code/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import { ollamaContextWindow, OllamaSettings } from "../settings.ts";
import {
  OLLAMA_AGENT_ACCESS_OPTION,
  OLLAMA_AGENT_FULL_ACCESS,
  OLLAMA_AGENT_STEER_METHOD,
  OLLAMA_AGENT_WORKSPACE_ACCESS,
} from "./agent/agentConfig.ts";
import { ollamaAgentTransport } from "./agent/agentTransport.ts";
import {
  OLLAMA_DEFAULT_MODEL_SLUG,
  ollamaInvalidAnswerMessage,
  ollamaModelName,
  ollamaNoModelsMessage,
  ollamaNotRunningMessage,
  probeOllama,
  resolveOllamaBaseUrl,
  type OllamaProbeResult,
} from "./ollamaApi.ts";

export const OLLAMA_PROVIDER = ProviderDriverKind.make("ollama");
const DEFAULT_OLLAMA_SETTINGS = Schema.decodeSync(OllamaSettings)({});
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const INVALID_REQUEST = -32600;
const OLLAMA_AGENT_NAME = "ollama-agent";
const HOST_MCP_SERVER = "marion-code";
const SESSION_FOLDER = "ollama-sessions";

const OllamaProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
  },
  turns: {
    ...AcpProviderCapabilitiesV2.turns,
    supportsActiveSteering: true,
    activeSteeringInterruptsTools: false,
    activeSteeringAcceptsAttachments: false,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
  },
};

export interface OllamaAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: OllamaSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly sessionDirectory: string;
  readonly totalMemoryBytes: number;
  readonly probe: Effect.Effect<OllamaProbeResult>;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
}

export interface OllamaLaunchPlan {
  readonly baseUrl: string;
  readonly models: ReadonlyArray<{ readonly name: string; readonly sizeBytes?: number }>;
  readonly defaultModel: string;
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
  const sizes = new Map(probe.models.map((model) => [model.name, model.sizeBytes]));
  const models = [...new Set([...sizes.keys(), ...customModelNames])].map((name) => {
    const sizeBytes = sizes.get(name);
    return { name, ...(sizeBytes === undefined ? {} : { sizeBytes }) };
  });
  const defaultModel = models[0]?.name;
  if (defaultModel === undefined) {
    return { _tag: "blocked", detail: ollamaNoModelsMessage(probe.modelsWithoutTools) };
  }
  return { _tag: "ready", plan: { baseUrl: probe.baseUrl, models, defaultModel } };
}

const hasOwnAccessRules = (policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy): boolean =>
  policy.approvalPolicy !== undefined || policy.sandboxPolicy !== undefined;

export const ollamaFileAccess = (policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy): string =>
  policy.runtimeMode === "full-access" && !hasOwnAccessRules(policy)
    ? OLLAMA_AGENT_FULL_ACCESS
    : OLLAMA_AGENT_WORKSPACE_ACCESS;

const isHostToolCall = (request: EffectAcpSchema.RequestPermissionRequest): boolean =>
  unknownRecord(request.toolCall._meta)?.is_mcp_tool_call === true &&
  unknownRecord(request.toolCall.rawInput)?.server === HOST_MCP_SERVER;

export function ollamaPermissionDisposition(
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  const asksForSomeActions =
    !hasOwnAccessRules(policy) &&
    (policy.runtimeMode === "auto" || policy.runtimeMode === "auto-accept-edits");
  if (!asksForSomeActions) return acpPermissionDisposition(policy, request);
  return isHostToolCall(request)
    ? "allow"
    : acpPermissionDisposition({ ...policy, runtimeMode: "auto-accept-edits" }, request);
}

const sendSteer = (
  runtime: AcpSessionRuntime.AcpSessionRuntime["Service"],
  sessionId: string,
  text: string,
) => runtime.request(OLLAMA_AGENT_STEER_METHOD, { sessionId, text }).pipe(Effect.as(undefined));

const isDeclinedSteer = (error: EffectAcpErrors.AcpError): boolean =>
  isAcpRequestError(error) && error.code === INVALID_REQUEST;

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
  const contextWindow = ollamaContextWindow(options.settings);
  const makeRuntime = (
    input: AcpAdapterV2RuntimeInput,
  ): Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
  > =>
    Effect.gen(function* () {
      const { runtimePolicy, processEnvironment, ...runtimeInput } = input;
      const launch = planOllamaLaunch(yield* options.probe, customModelNames);
      if (launch._tag === "blocked") {
        yield* Effect.logWarning("Ollama session start refused", {
          instanceId: options.instanceId,
          detail: launch.detail,
        });
        return yield* new EffectAcpErrors.AcpSpawnError({
          command: OLLAMA_AGENT_NAME,
          cause: new ProviderSetupError({
            instanceId: options.instanceId,
            operation: "OllamaAdapterV2.makeRuntime",
            detail: launch.detail,
          }),
        });
      }
      const transport = yield* ollamaAgentTransport({
        ...launch.plan,
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(runtimePolicy.compactionWindowTokens === undefined
          ? {}
          : { compactionWindow: runtimePolicy.compactionWindowTokens }),
        totalMemoryBytes: options.totalMemoryBytes,
        sessionDirectory: options.sessionDirectory,
        environment: { ...options.environment, ...processEnvironment },
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, options.fileSystem),
        Effect.provideService(Path.Path, options.path),
      );
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          resumeMethod: "resume",
          spawn: { command: OLLAMA_AGENT_NAME, args: [], cwd: input.cwd, env: {}, shell: false },
        }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, transport))),
      );
      return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
    });
  return {
    driver: OLLAMA_PROVIDER,
    runtimeHarness: "Ollama",
    capabilities: OllamaProviderCapabilitiesV2,
    customModels: customModelNames,
    compactViaAdvertisedCommand: true,
    preferResumeSession: true,
    mcpOverHttp: true,
    deferMcpTools: "proxy",
    steering: { send: sendSteer, isDeclined: isDeclinedSteer },
    permissionDisposition: ollamaPermissionDisposition,
    sessionConfigForPolicy: (policy) => [
      { id: OLLAMA_AGENT_ACCESS_OPTION, value: ollamaFileAccess(policy) },
    ],
    makeRuntime,
    promptFailure: ollamaPromptFailure,
    resolveModelId: (selection: ModelSelection) => {
      const requested = ollamaModelName(selection.model);
      return requested.length > 0 && requested !== OLLAMA_DEFAULT_MODEL_SLUG ? requested : "";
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
      const host = yield* ProviderHost.ProviderHost;
      const path = yield* Path.Path;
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
        fileSystem: yield* FileSystem.FileSystem,
        path,
        sessionDirectory: path.join(host.paths.stateDir, SESSION_FOLDER),
        totalMemoryBytes: yield* HostProcess.TotalMemoryBytes,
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
              detail: "Failed to create Ollama adapter.",
              cause,
            }),
        ),
      ),
  ),
};
