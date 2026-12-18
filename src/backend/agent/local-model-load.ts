import {
  customProviderHarnessOf,
  customProviderOfModel,
  type MemoryWorkload,
  savedCustomModelId,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Schema } from "effect";
import { readLimitedBody } from "../limited-body";
import { ollamaRootUrl } from "../ollama-http";
import type { CustomProviderConfig } from "../opencode-config";
import { getArray, getString } from "../protocol";

const PS_BODY_LIMIT = 256 * 1024;
const PS_TIMEOUT_MS = 1_500;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export type LocalModelResidency = "cold" | "resident" | "unknown";

export interface LocalModelTarget {
  readonly root: string;
  readonly model: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
  readonly apiKey: string | null;
}

class ResidencyUnknown extends Schema.TaggedError<ResidencyUnknown>()("ResidencyUnknown", {}) {}

export function ollamaApiRoot(baseUrl: string): string | null {
  const url = URL.parse(baseUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return path.endsWith("/v1") ? `${url.origin}${path.slice(0, -"/v1".length)}` : null;
}

export function isLoopback(root: string): boolean {
  const url = URL.parse(root);
  return url !== null && LOOPBACK_HOSTS.has(url.hostname);
}

export function localModelTarget(
  modelId: string | null | undefined,
  providers: readonly CustomProviderConfig[],
): LocalModelTarget | null {
  if (!modelId) return null;
  const endpoint = customProviderOfModel(modelId, providers);
  if (!endpoint) return null;
  const root =
    customProviderHarnessOf(endpoint) === "ollama" ? ollamaRootUrl(endpoint.baseUrl) : ollamaApiRoot(endpoint.baseUrl);
  if (root === null || !isLoopback(root)) return null;
  const model = endpoint.models.find(
    (entry) => savedCustomModelId(endpoint.id, endpoint.harness, entry.id) === modelId,
  );
  if (!model) return null;
  return { root, model: model.id, headers: endpoint.headers, apiKey: endpoint.apiKey };
}

const OLLAMA_CLOUD_MODEL = /[:-]cloud$/iu;

export function ollamaCloudModel(model: string): boolean {
  return OLLAMA_CLOUD_MODEL.test(model);
}

export function modelWorkload(
  modelId: string | null | undefined,
  providers: readonly CustomProviderConfig[],
): MemoryWorkload {
  const endpoint = customProviderOfModel(modelId, providers);
  if (!modelId || !endpoint || !isLoopback(endpoint.baseUrl)) return "cloud";
  return customProviderHarnessOf(endpoint) === "ollama" && ollamaCloudModel(modelId) ? "cloud" : "local";
}

function ollamaModelName(name: string): string {
  const lower = name.trim().toLowerCase();
  const slash = lower.lastIndexOf("/");
  return lower.indexOf(":", slash + 1) === -1 ? `${lower}:latest` : lower;
}

export function namesSameOllamaModel(left: string, right: string): boolean {
  return ollamaModelName(left) === ollamaModelName(right);
}

function residencyFromPs(body: DynamicRecord, model: string): LocalModelResidency {
  if (!Array.isArray(body.models)) return "unknown";
  const loaded = getArray(body, "models").flatMap((entry) =>
    [getString(entry, "name"), getString(entry, "model")].filter((name): name is string => name !== null),
  );
  return loaded.some((name) => namesSameOllamaModel(name, model)) ? "resident" : "cold";
}

export const probeLocalModelResidency = Effect.fn("LocalModelLoad.probe")(function* (target: LocalModelTarget) {
  const headers = new Headers({ Accept: "application/json" });
  for (const header of target.headers) headers.set(header.name, header.value);
  if (target.apiKey) headers.set("Authorization", `Bearer ${target.apiKey}`);
  const unknown = () => new ResidencyUnknown();
  return yield* Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(`${target.root}/api/ps`, { headers, redirect: "manual", signal }),
      catch: unknown,
    });
    if (!response.ok) {
      yield* Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());
      return yield* unknown();
    }
    const text = yield* readLimitedBody(response, PS_BODY_LIMIT, unknown);
    const body = yield* Effect.try({ try: (): unknown => JSON.parse(text.toString("utf8")), catch: unknown });
    return isDynamicRecord(body) ? residencyFromPs(body, target.model) : "unknown";
  }).pipe(
    Effect.timeoutOrElse({ duration: PS_TIMEOUT_MS, orElse: () => Effect.fail(new ResidencyUnknown()) }),
    Effect.catch(() => Effect.succeed<LocalModelResidency>("unknown")),
  );
});

interface ModelLoadTurn {
  readonly agentId: string;
  readonly threadId: string;
  state: "probing" | "loading";
}

export type ModelLoadEmit = (event: {
  type: "turn-model-loading";
  agentId: string;
  threadId: string;
  turnId: string;
  loading: boolean;
}) => void;

export class ModelLoadSignals {
  readonly #turns = new Map<string, ModelLoadTurn>();
  readonly #emit: ModelLoadEmit;

  constructor(emit: ModelLoadEmit) {
    this.#emit = emit;
  }

  begin(turnId: string, agentId: string, threadId: string): void {
    this.#turns.set(turnId, { agentId, threadId, state: "probing" });
  }

  probed(turnId: string, residency: LocalModelResidency): void {
    const turn = this.#turns.get(turnId);
    if (turn?.state !== "probing") return;
    if (residency !== "cold") {
      this.#turns.delete(turnId);
      return;
    }
    turn.state = "loading";
    this.#emit({ type: "turn-model-loading", agentId: turn.agentId, threadId: turn.threadId, turnId, loading: true });
  }

  output(turnId: string): void {
    this.#settle(turnId);
  }

  end(turnId: string): void {
    this.#settle(turnId);
  }

  loading(turnId: string): boolean {
    return this.#turns.get(turnId)?.state === "loading";
  }

  #settle(turnId: string): void {
    const turn = this.#turns.get(turnId);
    if (!turn) return;
    this.#turns.delete(turnId);
    if (turn.state === "loading")
      this.#emit({
        type: "turn-model-loading",
        agentId: turn.agentId,
        threadId: turn.threadId,
        turnId,
        loading: false,
      });
  }
}
