import { customProviderHarnessOf, DEFAULT_MODEL_SERVERS } from "@marion/contracts/ipc";
import { cachedOllamaDiscovery, ollamaRootUrl } from "./ollama-http";
import type { CustomProviderConfig, CustomProviderSource } from "./opencode-config";

const AUTOMATIC_OLLAMA_ID = "ollama";

function sameServer(left: string, right: string): boolean {
  const host = (baseUrl: string) => ollamaRootUrl(baseUrl).replace("//localhost", "//127.0.0.1");
  return host(left) === host(right);
}

export function withAutomaticOllama(source: CustomProviderSource, address: () => string): CustomProviderSource {
  return () => {
    const saved = source();
    const baseUrl = `${address()}/v1`;
    const chosen = saved.some(
      (endpoint) =>
        endpoint.id === AUTOMATIC_OLLAMA_ID ||
        customProviderHarnessOf(endpoint) === "ollama" ||
        sameServer(endpoint.baseUrl, baseUrl),
    );
    if (chosen) return saved;
    const target = { id: AUTOMATIC_OLLAMA_ID, baseUrl };
    const automatic: CustomProviderConfig = {
      ...target,
      name: DEFAULT_MODEL_SERVERS.ollama.name,
      apiKey: null,
      headers: [],
      harness: "ollama",
      automatic: true,
      models: cachedOllamaDiscovery(target)?.models ?? [],
    };
    return [...saved, automatic];
  };
}
