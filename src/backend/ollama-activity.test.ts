import { describe, expect, it } from "vitest";
import { noteOllamaModel, ollamaModelsUsedHere } from "./ollama-activity";

const MINUTE = 60_000;

describe("ollamaModelsUsedHere", () => {
  it("tells a model of this app from a model that another app loaded", () => {
    noteOllamaModel("qwen3.8:27b-mlx", 0);
    const usedHere = ollamaModelsUsedHere(["qwen3.8:27b-mlx", "qwen3.5:9b"], MINUTE);
    expect(usedHere("qwen3.8:27b-mlx")).toBe(true);
    expect(usedHere("qwen3.5:9b")).toBe(false);
  });

  it("keeps a model that still loads and forgets it after it is gone", () => {
    noteOllamaModel("muse", 0);
    expect(ollamaModelsUsedHere([], 2 * MINUTE)("muse:latest")).toBe(true);
    expect(ollamaModelsUsedHere(["muse:latest"], 30 * MINUTE)("muse:latest")).toBe(true);
    expect(ollamaModelsUsedHere([], 31 * MINUTE)("muse:latest")).toBe(false);
  });
});
