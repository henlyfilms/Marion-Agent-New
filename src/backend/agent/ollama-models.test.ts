import { localModelName, localModelNames } from "@marion/brand/local-model-name";
import { modelFamilyName, resolveModelFamilyLogo } from "@marion/brand/model-family";
import {
  composedCustomModelId,
  customModelKey,
  customProviderHarnessOf,
  customProviderOfModel,
  implicitCustomProviderHarness,
  isAgentModel,
  isOllamaEndpoint,
  mergeDiscoveredModels,
} from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { ollamaRootUrl } from "../ollama-http";
import { ollamaRouteChanges, routesToOllama } from "./ollama-route";

const NAMESPACED = "huihui_ai/Qwen3.8-abliterated:27b";
const HF_MODEL = "hf.co/owner/repo:quant";

describe("localModelName", () => {
  it.each([
    ["qwen3.5:9b", "Qwen3.5 9B"],
    ["qwen3.8:27b-mlx", "Qwen3.8 27B MLX"],
    ["orcarouter/Qwen4-35B-A3B-abliterated:latest", "Qwen4 35B A3B Abliterated"],
    ["hf.co/AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF:Q4_K_M", "Muse Glimmer 1.5 30B Uncensored"],
    ["qwen2.5-coder:7b-instruct-q4_K_M", "Qwen2.5 Coder 7B Instruct"],
    ["gpt-oss:20b", "GPT OSS 20B"],
    ["deepseek-r1:8b", "DeepSeek R1 8B"],
    ["latest", "latest"],
  ])("shows %s as %s", (raw, label) => {
    expect(localModelName(raw)).toBe(label);
  });

  it("keeps two versions of one model apart", () => {
    expect(localModelNames(["muse:8b-q4_0", "muse:8b-q8_0", "phi:3b"])).toEqual([
      "Muse 8B (muse:8b-q4_0)",
      "Muse 8B (muse:8b-q8_0)",
      "Phi 3B",
    ]);
  });
});

describe("resolveModelFamilyLogo", () => {
  it.each([
    [`ollama/${NAMESPACED}`, "qwen"],
    ["qwen3.8:27b-mlx", "qwen"],
    ["ollama/qwq:32b", "qwen"],
    ["orcarouter/Qwen4-35B-A3B-abliterated:latest", "qwen"],
    ["hf.co/AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF:Q4_K_M", "muse"],
    ["hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M", "llama"],
    ["llama3.2:1b", "llama"],
    ["codellama:7b-instruct", "llama"],
    ["gemma3:27b-it-qat", "gemma"],
    ["registry.ollama.ai/library/phi4-mini:latest", "phi"],
    ["mistral-small3.2:24b", "mistral"],
    ["deepseek-r1:14b", "deepseek"],
  ])("maps %s to %s", (modelId, family) => {
    expect(resolveModelFamilyLogo(modelId, "ollama")).toBe(family);
  });

  it("falls back to the Ollama mark only on the Ollama route", () => {
    expect(resolveModelFamilyLogo(`ollama/${HF_MODEL}`, "ollama")).toBe("ollama");
    expect(resolveModelFamilyLogo(HF_MODEL, "opencode")).toBeNull();
    expect(resolveModelFamilyLogo("", "ollama")).toBe("ollama");
  });

  it("does not match a family name inside an unrelated word", () => {
    expect(resolveModelFamilyLogo("graphite:7b")).toBeNull();
    expect(modelFamilyName("Qwen3.8-abliterated:27b")).toBe("qwen3.8");
    expect(modelFamilyName("qwen3.8-27b-mlx-uncensored")).toBe("qwen3.8");
  });
});

describe("Ollama model IDs", () => {
  it.each([NAMESPACED, HF_MODEL, "qwen3.8:27b-mlx"])("keeps %s exact through every helper", (modelId) => {
    const listed = composedCustomModelId("ollama", modelId);
    expect(listed).toBe(`ollama/${modelId}`);
    expect(isAgentModel(listed)).toBe(true);
    expect(customModelKey("ollama", modelId)).toBe(modelId);
    expect(customProviderOfModel(listed, [{ id: "ollama-oc" }, { id: "ollama" }])?.id).toBe("ollama");
  });

  it("detects Ollama endpoints by id, name or port", () => {
    expect(isOllamaEndpoint({ id: "local", name: "My Ollama", baseUrl: "http://127.0.0.1:8080/v1" })).toBe(true);
    expect(isOllamaEndpoint({ id: "lab", name: "Lab", baseUrl: "http://10.0.0.4:11434/v1" })).toBe(true);
    expect(isOllamaEndpoint({ id: "vllm", name: "vLLM", baseUrl: "http://127.0.0.1:8000/v1" })).toBe(false);
    expect(implicitCustomProviderHarness({ id: "vllm", name: "vLLM", baseUrl: "http://127.0.0.1:8000/v1" })).toBe(
      "opencode",
    );
    expect(
      customProviderHarnessOf({
        id: "ollama",
        name: "Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        harness: "opencode",
      }),
    ).toBe("opencode");
    expect(customProviderHarnessOf({ id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" })).toBe(
      "ollama",
    );
  });

  it("finds the Ollama root behind the OpenAI path", () => {
    expect(ollamaRootUrl("http://127.0.0.1:11434/v1/")).toBe("http://127.0.0.1:11434");
    expect(ollamaRootUrl("http://box:11434/proxy/api")).toBe("http://box:11434/proxy");
  });
});

describe("mergeDiscoveredModels", () => {
  it("keeps saved models first, adds live ones and honours hides", () => {
    const saved = [{ id: "qwen3.5:9b", name: "Qwen 3.5" }];
    const discovered = [
      { id: "qwen3.5:9b", name: "qwen3.5:9b" },
      { id: NAMESPACED, name: NAMESPACED },
      { id: "llama3.2:1b", name: "llama3.2:1b" },
    ];
    expect(mergeDiscoveredModels(saved, discovered, ["llama3.2:1b"])).toEqual([
      { id: "qwen3.5:9b", name: "Qwen 3.5" },
      { id: NAMESPACED, name: NAMESPACED },
    ]);
    expect(mergeDiscoveredModels(saved, [], [])).toEqual(saved);
  });
});

describe("ollamaRouteChanges", () => {
  const harnessOf = (endpointId: string) =>
    endpointId === "ollama" ? "ollama" : endpointId === "ollama-oc" ? "opencode" : null;

  it("moves legacy OpenCode Ollama profiles and keeps the exact model", () => {
    expect(routesToOllama({ provider: "opencode", model: `ollama/${NAMESPACED}` }, harnessOf)).toBe(true);
    expect(routesToOllama({ provider: "opencode", model: `ollama-oc/${NAMESPACED}` }, harnessOf)).toBe(false);
    expect(
      ollamaRouteChanges(
        [
          { id: "a", provider: "opencode", model: `ollama/${NAMESPACED}` },
          { id: "b", provider: "opencode", model: "opencode/big-pickle" },
          { id: "c", provider: "ollama", model: `ollama/${HF_MODEL}` },
        ],
        harnessOf,
      ),
    ).toEqual([{ agentId: "a", provider: "ollama", model: `ollama/${NAMESPACED}` }]);
  });

  it("moves only the backup models that use the direct route", () => {
    expect(
      ollamaRouteChanges(
        [
          {
            id: "a",
            provider: "claude",
            model: "claude-opus-5-5",
            backupModels: {
              automatic: false,
              order: [
                { provider: "opencode", model: `ollama/${HF_MODEL}` },
                { provider: "opencode", model: `ollama-oc/${HF_MODEL}` },
              ],
            },
          },
        ],
        harnessOf,
      ),
    ).toEqual([
      {
        agentId: "a",
        backupModels: {
          automatic: false,
          order: [
            { provider: "ollama", model: `ollama/${HF_MODEL}` },
            { provider: "opencode", model: `ollama-oc/${HF_MODEL}` },
          ],
        },
      },
    ]);
  });
});
