// @vitest-environment node
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { OllamaEmbedder } from "./ollama-embedder";

const calls: { url: string; body: string }[] = [];

function serve(models: readonly string[]) {
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string | null }) => {
    calls.push({ url, body: init?.body ?? "" });
    if (url.endsWith("/api/tags")) return Response.json({ models: models.map((name) => ({ name, digest: name })) });
    if (url.endsWith("/api/show")) return Response.json({ capabilities: ["embedding"] });
    return Response.json({ embeddings: [[1, 0]] });
  });
}

function embed(origin: string) {
  const embedder = new OllamaEmbedder({ origin, mayEmbed: () => Effect.succeed(true) });
  return Effect.runPromise(embedder.embed(["a private memory"], "background"));
}

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});

it("sends nothing to an Ollama server on another computer", async () => {
  serve(["embed-small"]);
  expect(await embed("http://192.168.1.20:11434")).toBeNull();
  expect(calls).toEqual([]);
});

it("never uses an Ollama cloud model", async () => {
  serve(["embed-large:cloud", "embed-huge-cloud"]);
  expect(await embed("http://127.0.0.1:11434")).toBeNull();
  expect(calls.filter(({ url }) => !url.endsWith("/api/tags"))).toEqual([]);
});

it("uses an embedding model that runs on this Mac", async () => {
  serve(["embed-large:cloud", "embed-small"]);
  expect(await embed("http://127.0.0.1:11434")).toEqual({ model: "embed-small@embed-small", vectors: [[1, 0]] });
  expect(calls.at(-1)?.body).toContain('"model":"embed-small"');
});
