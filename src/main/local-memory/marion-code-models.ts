import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { MarionCodeConnection } from "../marion-code/marion-code-service";
import type { OllamaModelNames } from "./ollama-models";

const LOCAL_MODELS_PATH = "/api/marion-agent/local-models";
const TIMEOUT_MS = 1_500;

export function marionCodeOllamaModels(connection: () => Effect.Effect<MarionCodeConnection | null>): OllamaModelNames {
  return () =>
    connection().pipe(
      Effect.flatMap((server) =>
        server === null
          ? Effect.succeed([])
          : Effect.tryPromise(async (signal) => {
              const response = await fetch(`${server.baseUrl}${LOCAL_MODELS_PATH}`, {
                headers: { authorization: `Bearer ${server.token}` },
                signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
              });
              const body = response.ok ? await response.json() : null;
              return isDynamicRecord(body) && Array.isArray(body.models) ? body.models.filter(isString) : [];
            }),
      ),
      Effect.catch(() => Effect.succeed([])),
    );
}
