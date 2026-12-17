import type { LocalMemorySnapshot } from "@marion/contracts/ipc";
import type { Effect } from "effect";

export type EmbeddingPurpose = "background" | "query";

export interface Embeddings {
  readonly model: string;
  readonly vectors: readonly (readonly number[])[];
}

export interface Embedder {
  embed(texts: readonly string[], purpose: EmbeddingPurpose): Effect.Effect<Embeddings | null>;
}

export interface EmbeddingGateInput {
  readonly snapshot: LocalMemorySnapshot;
  readonly modelLoaded: boolean;
  readonly localChatBusy: boolean;
}

export type EmbeddingGateRefusal = "no-server" | "guard-holds" | "memory-high" | "chat-model-busy";

export function embeddingRefusal(input: EmbeddingGateInput): EmbeddingGateRefusal | null {
  const { snapshot } = input;
  if (snapshot.modelServer !== "running") return "no-server";
  if (snapshot.pausedWork !== null) return "guard-holds";
  if (snapshot.pressure === "warning" || snapshot.pressure === "critical") return "memory-high";
  if (snapshot.usedPercent !== null && snapshot.usedPercent >= snapshot.ceilingPercent) return "memory-high";
  if (!input.modelLoaded && input.localChatBusy) return "chat-model-busy";
  return null;
}
