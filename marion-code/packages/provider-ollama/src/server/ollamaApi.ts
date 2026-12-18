import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { OLLAMA_DEFAULT_BASE_URL, type OllamaSettings } from "../settings.ts";

const OLLAMA_DEFAULT_PORT = "11434";
const OLLAMA_PROBE_TIMEOUT = Duration.seconds(4);
const OLLAMA_TOOLS_CAPABILITY = "tools";

const OllamaTagsResponse = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.optional(Schema.NullOr(Schema.Number)),
      capabilities: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      details: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            parameter_size: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        ),
      ),
    }),
  ),
});

const OllamaVersionResponse = Schema.Struct({ version: Schema.String });

export interface OllamaModel {
  readonly name: string;
  readonly parameterSize: string | undefined;
  readonly sizeBytes: number | undefined;
}

export type OllamaProbeResult =
  | { readonly status: "unreachable"; readonly baseUrl: string }
  | { readonly status: "invalid"; readonly baseUrl: string }
  | {
      readonly status: "ready";
      readonly baseUrl: string;
      readonly version: string | null;
      readonly models: ReadonlyArray<OllamaModel>;
      readonly modelsWithoutTools: ReadonlyArray<string>;
    };

export function resolveOllamaBaseUrl(
  settings: Pick<OllamaSettings, "baseUrl">,
  environment: NodeJS.ProcessEnv,
): string {
  const configured = settings.baseUrl.trim();
  const fromEnvironment = environment.OLLAMA_HOST?.trim() ?? "";
  const raw = configured.length > 0 ? configured : fromEnvironment;
  if (raw.length === 0) return OLLAMA_DEFAULT_BASE_URL;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(withScheme)) return OLLAMA_DEFAULT_BASE_URL;
  const url = new URL(withScheme);
  const host = url.hostname === "0.0.0.0" ? "127.0.0.1" : url.hostname;
  const explicitPort = /^https?:\/\/(?:\[[^\]]+\]|[^/:]+):\d+/i.test(withScheme);
  const port = url.port.length > 0 ? url.port : explicitPort ? "" : OLLAMA_DEFAULT_PORT;
  const authority = port.length > 0 ? `${host}:${port}` : host;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${authority}${path}`;
}

const requestJson = Effect.fn("OllamaApi.requestJson")(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson),
  );
  return yield* HttpClientResponse.filterStatusOk(response);
});

export const probeOllama = Effect.fn("OllamaApi.probeOllama")(function* (
  baseUrl: string,
): Effect.fn.Return<OllamaProbeResult, never, HttpClient.HttpClient> {
  const tags = yield* requestJson(`${baseUrl}/api/tags`).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(OllamaTagsResponse)),
    Effect.timeoutOption(OLLAMA_PROBE_TIMEOUT),
    Effect.result,
  );
  if (Result.isFailure(tags)) {
    const failure = tags.failure;
    const unreachable =
      failure._tag === "HttpClientError" && failure.reason._tag === "TransportError";
    yield* Effect.logWarning("Ollama model list request failed", {
      baseUrl,
      unreachable,
      cause: failure,
    });
    return { status: unreachable ? "unreachable" : "invalid", baseUrl };
  }
  if (Option.isNone(tags.success)) {
    yield* Effect.logWarning("Ollama model list request timed out", { baseUrl });
    return { status: "unreachable", baseUrl };
  }
  const version = yield* requestJson(`${baseUrl}/api/version`).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(OllamaVersionResponse)),
    Effect.timeoutOption(OLLAMA_PROBE_TIMEOUT),
    Effect.map(Option.match({ onNone: () => null, onSome: (body) => body.version })),
    Effect.catch((cause) =>
      Effect.logWarning("Ollama version request failed", { baseUrl, cause }).pipe(Effect.as(null)),
    ),
  );
  const models: Array<OllamaModel> = [];
  const modelsWithoutTools: Array<string> = [];
  const seen = new Set<string>();
  for (const entry of tags.success.value.models) {
    const name = entry.name.trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    if (entry.capabilities != null && !entry.capabilities.includes(OLLAMA_TOOLS_CAPABILITY)) {
      modelsWithoutTools.push(name);
      continue;
    }
    const parameterSize = entry.details?.parameter_size?.trim();
    models.push({
      name,
      parameterSize:
        parameterSize === undefined || parameterSize.length === 0 ? undefined : parameterSize,
      sizeBytes: entry.size ?? undefined,
    });
  }
  return { status: "ready", baseUrl, version, models, modelsWithoutTools };
});

export const OLLAMA_DEFAULT_MODEL_SLUG = "default";
const OLLAMA_PROVIDER_PREFIX = "ollama/";

export function ollamaModelName(slug: string): string {
  const trimmed = slug.trim();
  return trimmed.startsWith(OLLAMA_PROVIDER_PREFIX)
    ? trimmed.slice(OLLAMA_PROVIDER_PREFIX.length)
    : trimmed;
}

export function ollamaNotRunningMessage(baseUrl: string): string {
  return `Ollama is not running at ${baseUrl}. Start Ollama, then try again.`;
}

export function ollamaInvalidAnswerMessage(baseUrl: string): string {
  return `The server at ${baseUrl} did not answer as Ollama. Check the Ollama address in the provider settings.`;
}

export function ollamaNoModelsMessage(modelsWithoutTools: ReadonlyArray<string>): string {
  return modelsWithoutTools.length > 0
    ? "No installed Ollama model can use tools. Install a model with tool support, for example with `ollama pull qwen3`, then try again."
    : "No Ollama model is installed. Install a model, for example with `ollama pull qwen3`, then try again.";
}
