import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@marion-code/provider-acp/server/AcpSessionRuntime";

import { OLLAMA_HARNESS_BINARY, type OllamaSettings } from "../settings.ts";
import { openCodeModelId } from "./ollamaApi.ts";

const OPENCODE_ACP_ARGS = ["acp"] as const;
export const OPENCODE_CONFIG_CONTENT_ENV = "OPENCODE_CONFIG_CONTENT";
const OPENCODE_OLLAMA_PROVIDER_ID = "ollama";

export interface OpenCodeOllamaConfigInput {
  readonly baseUrl: string;
  readonly modelNames: ReadonlyArray<string>;
  readonly defaultModelName: string;
}

export function buildOpenCodeOllamaConfig(input: OpenCodeOllamaConfigInput): string {
  const models: Record<string, { readonly name: string; readonly tool_call: true }> = {};
  for (const name of input.modelNames) {
    models[name] = { name, tool_call: true };
  }
  const defaultModel = openCodeModelId(input.defaultModelName);
  return JSON.stringify({
    provider: {
      [OPENCODE_OLLAMA_PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Ollama",
        options: { baseURL: `${input.baseUrl}/v1` },
        models,
      },
    },
    model: defaultModel,
    small_model: defaultModel,
    enabled_providers: [OPENCODE_OLLAMA_PROVIDER_ID],
    permission: {
      edit: "ask",
      bash: "ask",
      webfetch: "ask",
      external_directory: "ask",
    },
  });
}

export function ollamaHarnessCommand(settings: Pick<OllamaSettings, "binaryPath">): string {
  return settings.binaryPath || OLLAMA_HARNESS_BINARY;
}

export interface OllamaAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly settings: Pick<OllamaSettings, "binaryPath">;
  readonly environment: NodeJS.ProcessEnv;
}

export const makeOllamaAcpRuntime = Effect.fn("OllamaHarness.makeOllamaAcpRuntime")(function* (
  input: OllamaAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  const { settings, environment, ...runtimeOptions } = input;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      spawn: {
        command: ollamaHarnessCommand(settings),
        args: [...OPENCODE_ACP_ARGS],
        cwd: input.cwd,
        env: environment,
      },
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});
