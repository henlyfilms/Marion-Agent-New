import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { Effect, Option, Schema } from "effect";
import { isLoopback, ollamaCloudModel } from "../agent/local-model-load";
import { readLimitedBody } from "../limited-body";
import { noteOllamaModel } from "../ollama-activity";
import type { Embedder, EmbeddingPurpose, Embeddings } from "./embedder";

const DISCOVERY_TIMEOUT_MS = 1_500;
const DISCOVERY_TTL_MS = 10 * 60_000;
const SHOWN_MODEL_LIMIT = 24;
const BODY_LIMIT = 16 * 1024 * 1024;
const KEEP_ALIVE = "30s";
const EMBED_TIMEOUT_MS: Record<EmbeddingPurpose, number> = { background: 60_000, query: 5_000 };

export interface EmbeddingModelChoice {
  readonly name: string;
  readonly key: string;
}

export interface OllamaEmbedderOptions {
  readonly origin: string;
  readonly mayEmbed: (modelName: string, purpose: EmbeddingPurpose) => Effect.Effect<boolean>;
  readonly now?: () => number;
}

class OllamaEmbeddingFailed extends Schema.TaggedError<OllamaEmbeddingFailed>()("OllamaEmbeddingFailed", {
  status: Schema.Number,
}) {}

function postJson(url: string, body: unknown, timeoutMs: number): Effect.Effect<unknown, OllamaEmbeddingFailed> {
  return Effect.tryPromise({
    try: (signal) =>
      fetch(url, {
        method: body === null ? "GET" : "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: body === null ? null : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      }),
    catch: () => new OllamaEmbeddingFailed({ status: 0 }),
  }).pipe(
    Effect.flatMap((response) =>
      readLimitedBody(response, BODY_LIMIT, () => new OllamaEmbeddingFailed({ status: response.status })).pipe(
        Effect.flatMap((bytes) =>
          response.ok
            ? Effect.try({
                try: (): unknown => JSON.parse(bytes.toString("utf8")),
                catch: () => new OllamaEmbeddingFailed({ status: response.status }),
              })
            : Effect.fail(new OllamaEmbeddingFailed({ status: response.status })),
        ),
      ),
    ),
  );
}

interface ListedModel {
  readonly name: string;
  readonly digest: string;
}

function listedModels(value: unknown): ListedModel[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.models)) return [];
  return value.models.flatMap((entry) => {
    if (!isDynamicRecord(entry)) return [];
    const name = isString(entry.name) ? entry.name : isString(entry.model) ? entry.model : "";
    return name && !ollamaCloudModel(name) ? [{ name, digest: isString(entry.digest) ? entry.digest : "" }] : [];
  });
}

function capabilities(value: unknown): readonly string[] | null {
  if (!isDynamicRecord(value) || !Array.isArray(value.capabilities)) return null;
  return value.capabilities.filter(isString);
}

function embeddingsOf(value: unknown, count: number): number[][] | null {
  if (!isDynamicRecord(value) || !Array.isArray(value.embeddings) || value.embeddings.length !== count) return null;
  const vectors: number[][] = [];
  for (const entry of value.embeddings) {
    if (!Array.isArray(entry) || entry.length === 0 || !entry.every(isNumber)) return null;
    if (vectors.length > 0 && entry.length !== vectors[0]?.length) return null;
    vectors.push(entry);
  }
  return vectors;
}

const chooseOllamaEmbeddingModel = Effect.fn("OllamaEmbedder.choose")(function* (origin: string) {
  const listed = listedModels(
    yield* postJson(`${origin}/api/tags`, null, DISCOVERY_TIMEOUT_MS).pipe(Effect.orElseSucceed(() => null)),
  )
    .slice(0, SHOWN_MODEL_LIMIT)
    .sort((left, right) => left.name.localeCompare(right.name));
  const found = yield* Effect.forEach(
    listed,
    (model) =>
      postJson(`${origin}/api/show`, { model: model.name }, DISCOVERY_TIMEOUT_MS).pipe(
        Effect.map((shown) => ({ model, abilities: capabilities(shown) })),
        Effect.orElseSucceed(() => ({ model, abilities: null })),
      ),
    { concurrency: 4 },
  );
  const embedding = found.filter(({ abilities }) => abilities?.includes("embedding") === true);
  const chosen =
    embedding.find(({ abilities }) => abilities?.includes("completion") !== true) ?? embedding[0] ?? undefined;
  if (!chosen) return null;
  const digest = chosen.model.digest.replace(/^sha256:/u, "").slice(0, 12);
  const choice: EmbeddingModelChoice = {
    name: chosen.model.name,
    key: digest ? `${chosen.model.name}@${digest}` : chosen.model.name,
  };
  return choice;
});

export class OllamaEmbedder implements Embedder {
  readonly #options: OllamaEmbedderOptions;
  #choice: EmbeddingModelChoice | null = null;
  #checkedAt = Number.NEGATIVE_INFINITY;

  constructor(options: OllamaEmbedderOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  readonly #model = Effect.fn("OllamaEmbedder.model")(function* (this: OllamaEmbedder) {
    if (this.#now() - this.#checkedAt < DISCOVERY_TTL_MS) return this.#choice;
    this.#choice = yield* chooseOllamaEmbeddingModel(this.#options.origin);
    this.#checkedAt = this.#now();
    return this.#choice;
  }).bind(this);

  readonly embed = Effect.fn("OllamaEmbedder.embed")(function* (
    this: OllamaEmbedder,
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Effect.fn.Return<Embeddings | null> {
    if (texts.length === 0 || !isLoopback(this.#options.origin)) return null;
    const model = yield* this.#model();
    if (!model || !(yield* this.#options.mayEmbed(model.name, purpose))) return null;
    noteOllamaModel(model.name);
    const answer = yield* postJson(
      `${this.#options.origin}/api/embed`,
      { model: model.name, input: texts, keep_alive: KEEP_ALIVE, truncate: true },
      EMBED_TIMEOUT_MS[purpose],
    ).pipe(
      Effect.map(Option.some),
      Effect.catch((failure) =>
        Effect.sync(() => {
          if (failure.status === 404 || failure.status === 400) this.#checkedAt = Number.NEGATIVE_INFINITY;
          return Option.none<unknown>();
        }),
      ),
    );
    if (Option.isNone(answer)) return null;
    const vectors = embeddingsOf(answer.value, texts.length);
    return vectors ? { model: model.key, vectors } : null;
  }).bind(this);
}
