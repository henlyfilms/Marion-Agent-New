import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";

const logger = createMarionLogger("ollama-server");

const OLLAMA_DEFAULT_ADDRESS = "http://127.0.0.1:11434";
const OLLAMA_DEFAULT_PORT = "11434";
const OLLAMA_PROBE_TIMEOUT_MS = 4_000;

export interface OllamaServerCheck {
  address: string;
  reachable: boolean;
}

export function ollamaServerAddress(environment: Readonly<Record<string, string | undefined>>): string {
  const raw = environment.OLLAMA_HOST?.trim() ?? "";
  if (raw.length === 0) return OLLAMA_DEFAULT_ADDRESS;
  const withScheme = /^https?:\/\//iu.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(withScheme)) return OLLAMA_DEFAULT_ADDRESS;
  const url = new URL(withScheme);
  const host = url.hostname === "0.0.0.0" ? "127.0.0.1" : url.hostname;
  const explicitPort = /^https?:\/\/(?:\[[^\]]+\]|[^/:]+):\d+/iu.test(withScheme);
  const port = url.port.length > 0 ? url.port : explicitPort ? "" : OLLAMA_DEFAULT_PORT;
  const authority = port.length > 0 ? `${host}:${port}` : host;
  return `${url.protocol}//${authority}${url.pathname.replace(/\/+$/u, "")}`;
}

export function checkOllamaServer(
  address: string,
  timeoutMs = OLLAMA_PROBE_TIMEOUT_MS,
): Effect.Effect<OllamaServerCheck> {
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${address}/api/tags`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.arrayBuffer();
      return response.ok;
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        logger.warn("The Ollama server did not answer.", { address, error: toLogValue(error) });
        return false;
      }),
    ),
    Effect.map((reachable) => ({ address, reachable })),
  );
}
