import { DEFAULT_MODEL_SERVERS, LOCAL_MEMORY_LIMITS, type LocalModelMemory } from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { Effect, Option } from "effect";
import { ollamaModelsUsedHere } from "../../backend/ollama-activity";

const OLLAMA_PS_TIMEOUT_MS = 1_500;
const OLLAMA_PS_BODY_LIMIT = 512 * 1024;

const DEFAULT_OLLAMA_ORIGIN = new URL(DEFAULT_MODEL_SERVERS.ollama.baseUrl).origin;

export type OllamaModelsReader = () => Effect.Effect<LocalModelMemory[] | null>;

function bytes(value: unknown): number {
  return isNumber(value) && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

function parseOllamaModels(body: unknown): LocalModelMemory[] | null {
  if (!isDynamicRecord(body)) return null;
  if (body.models === null || body.models === undefined) return [];
  if (!Array.isArray(body.models)) return null;
  const models = body.models
    .slice(0, LOCAL_MEMORY_LIMITS.models)
    .flatMap((entry): Omit<LocalModelMemory, "usedHere">[] => {
      if (!isDynamicRecord(entry)) return [];
      const name = isString(entry.name) && entry.name ? entry.name : isString(entry.model) ? entry.model : "";
      if (!name) return [];
      const expiresAt =
        isString(entry.expires_at) && !Number.isNaN(Date.parse(entry.expires_at)) ? entry.expires_at : null;
      return [
        {
          name: name.slice(0, LOCAL_MEMORY_LIMITS.modelName),
          sizeBytes: bytes(entry.size),
          gpuBytes: bytes(entry.size_vram),
          expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(),
        },
      ];
    });
  const usedHere = ollamaModelsUsedHere(models.map(({ name }) => name));
  return models.map((model) => ({ ...model, usedHere: usedHere(model.name) }));
}

export function ollamaModelsReader(
  origin: string = DEFAULT_OLLAMA_ORIGIN,
  timeoutMs: number = OLLAMA_PS_TIMEOUT_MS,
): OllamaModelsReader {
  const url = `${origin}/api/ps`;
  return () =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        headers: { accept: "application/json" },
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (text.length > OLLAMA_PS_BODY_LIMIT) return null;
      return parseOllamaModels(JSON.parse(text));
    }).pipe(
      Effect.timeoutOption(timeoutMs + 250),
      Effect.map((result) => (Option.isSome(result) ? result.value : null)),
      Effect.catch(() => Effect.succeed(null)),
    );
}
