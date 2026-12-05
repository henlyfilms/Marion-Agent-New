import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type { CustomProviderHeader, CustomProviderModel } from "@marion/contracts/ipc";
import { CUSTOM_PROVIDER_LIMITS } from "@marion/contracts/ipc";
import { Effect, Schema } from "effect";
import { readLimitedBody } from "./limited-body";

export const OLLAMA_DISCOVERY_TIMEOUT_MS = 1_500;

const MODEL_LIST_BODY_LIMIT = 1024 * 1024;

export interface OllamaTarget {
  readonly id: string;
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly headers: readonly CustomProviderHeader[];
}

export class OllamaUnreachable extends Schema.TaggedError<OllamaUnreachable>()("OllamaUnreachable", {
  url: Schema.String,
}) {}

export class OllamaRejected extends Schema.TaggedError<OllamaRejected>()("OllamaRejected", {
  status: Schema.Number,
  detail: Schema.String,
}) {}

export type OllamaRequestFailure = OllamaUnreachable | OllamaRejected;

export function ollamaRootUrl(baseUrl: string): string {
  const url = URL.parse(baseUrl);
  if (!url) return baseUrl.replace(/\/+$/u, "");
  const path = url.pathname.replace(/\/+$/u, "").replace(/\/(?:v1|api)$/u, "");
  return `${url.origin}${path}`;
}

export function ollamaHeaders(target: OllamaTarget, json: boolean): Headers {
  const headers = new Headers({ Accept: json ? "application/json" : "application/x-ndjson" });
  if (json) headers.set("Content-Type", "application/json");
  for (const header of target.headers) headers.set(header.name, header.value);
  if (target.apiKey) headers.set("Authorization", `Bearer ${target.apiKey}`);
  return headers;
}

const OllamaErrorBody = Schema.Struct({ error: Schema.String });

export function ollamaErrorDetail(text: string): string {
  try {
    const decoded = Schema.decodeUnknownOption(OllamaErrorBody)(JSON.parse(text));
    if (decoded._tag === "Some") return decoded.value.error;
  } catch {
    return text.trim().slice(0, 300);
  }
  return text.trim().slice(0, 300);
}

const OllamaTags = Schema.Struct({
  models: Schema.Array(Schema.Struct({ name: Schema.optional(Schema.String), model: Schema.optional(Schema.String) })),
});

const OpenAiModels = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) });

const readJson = Effect.fn("OllamaHttp.readJson")(function* (target: OllamaTarget, path: string, timeoutMs: number) {
  const root = ollamaRootUrl(target.baseUrl);
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.gen(function* () {
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(`${root}${path}`, {
              method: "GET",
              headers: ollamaHeaders(target, true),
              redirect: "manual",
              signal: controller.signal,
            }),
          catch: () => new OllamaUnreachable({ url: root }),
        });
        const body = yield* readLimitedBody(
          response,
          MODEL_LIST_BODY_LIMIT,
          () => new OllamaUnreachable({ url: root }),
        );
        const text = body.toString("utf8");
        if (!response.ok)
          return yield* new OllamaRejected({ status: response.status, detail: ollamaErrorDetail(text) });
        return yield* Effect.try({
          try: (): unknown => JSON.parse(text),
          catch: () => new OllamaRejected({ status: response.status, detail: "invalid JSON" }),
        });
      }).pipe(
        Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.fail(new OllamaUnreachable({ url: root })) }),
      ),
    (controller) => Effect.sync(() => controller.abort()),
  );
});

function listedModels(ids: readonly string[]): CustomProviderModel[] {
  const seen = new Set<string>();
  const models: CustomProviderModel[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || id.length > INPUT_LIMITS.identifier || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: id });
    if (models.length >= CUSTOM_PROVIDER_LIMITS.discoveredModels) break;
  }
  return models;
}

export const listOllamaModels = Effect.fn("OllamaHttp.listModels")(function* (
  target: OllamaTarget,
  timeoutMs: number = OLLAMA_DISCOVERY_TIMEOUT_MS,
) {
  const tags = yield* readJson(target, "/api/tags", timeoutMs).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(OllamaTags)(value).pipe(
        Effect.mapError(() => new OllamaRejected({ status: 200, detail: "invalid model list" })),
      ),
    ),
    Effect.map((value) => listedModels(value.models.flatMap((model) => model.name ?? model.model ?? []))),
    Effect.result,
  );
  if (tags._tag === "Success") return tags.success;
  if (tags.failure._tag === "OllamaUnreachable") return yield* tags.failure;
  const openAi = yield* readJson(target, "/v1/models", timeoutMs).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(OpenAiModels)(value).pipe(
        Effect.mapError(() => new OllamaRejected({ status: 200, detail: "invalid model list" })),
      ),
    ),
  );
  return listedModels(openAi.data.map((model) => model.id));
});

export interface OllamaDiscovery {
  readonly models: readonly CustomProviderModel[];
  readonly online: boolean;
  readonly checkedAt: number;
}

const discoveries = new Map<string, OllamaDiscovery>();

function discoveryKey(target: Pick<OllamaTarget, "id" | "baseUrl">): string {
  return `${target.id}\u0000${ollamaRootUrl(target.baseUrl)}`;
}

export function cachedOllamaDiscovery(target: Pick<OllamaTarget, "id" | "baseUrl">): OllamaDiscovery | undefined {
  return discoveries.get(discoveryKey(target));
}

export const discoverOllamaModels = Effect.fn("OllamaHttp.discover")(function* (
  target: OllamaTarget,
  timeoutMs: number = OLLAMA_DISCOVERY_TIMEOUT_MS,
) {
  const key = discoveryKey(target);
  const result = yield* Effect.result(listOllamaModels(target, timeoutMs));
  const previous = discoveries.get(key);
  const next: OllamaDiscovery =
    result._tag === "Success"
      ? { models: result.success, online: true, checkedAt: Date.now() }
      : { models: previous?.models ?? [], online: false, checkedAt: Date.now() };
  discoveries.set(key, next);
  return next;
});

export function forgetOllamaDiscoveries(): void {
  discoveries.clear();
}
