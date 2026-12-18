import { assert, describe, it } from "@effect/vitest";

import { chooseContextWindow, isServerOnThisComputer, promptLimit } from "./contextWindow.ts";

const GIB = 1024 ** 3;
const details = {
  capabilities: ["completion", "tools"],
  modelInfo: {
    "general.architecture": "qwen3",
    "qwen3.context_length": 131_072,
    "qwen3.block_count": 36,
    "qwen3.attention.head_count": 32,
    "qwen3.attention.head_count_kv": 8,
    "qwen3.attention.key_length": 128,
  },
  parameters: "",
  remote: false,
};
const choose = (changes: Partial<Parameters<typeof chooseContextWindow>[0]> = {}) =>
  chooseContextWindow({
    details,
    configured: undefined,
    environmentValue: undefined,
    modelSizeBytes: 5 * GIB,
    totalMemoryBytes: 64 * GIB,
    serverOnThisComputer: true,
    ...changes,
  });

describe("the context window", () => {
  it("follows the memory of this computer", () => {
    assert.equal(choose(), 65_536);
    assert.equal(choose({ totalMemoryBytes: 24 * GIB }), 32_768);
    assert.equal(choose({ totalMemoryBytes: 8 * GIB }), 8_192);
    assert.equal(choose({ serverOnThisComputer: false }), 16_384);
  });

  it("uses the setting before the environment and the model file", () => {
    const withFile = { ...details, parameters: "temperature 0.6\nnum_ctx 24000\n" };
    assert.equal(choose({ details: withFile }), 24_000);
    assert.equal(choose({ details: withFile, environmentValue: "20000" }), 20_000);
    assert.equal(
      choose({ details: withFile, environmentValue: "20000", configured: 12_000 }),
      12_000,
    );
    assert.equal(choose({ environmentValue: "many" }), 65_536);
  });

  it("is never larger than the limit of the model", () => {
    assert.equal(choose({ configured: 500_000 }), 131_072);
  });

  it("keeps room for the reply", () => {
    assert.equal(promptLimit(8_192, undefined), 8_192 - 1_638);
    assert.equal(promptLimit(65_536, 20_000), 20_000);
  });

  it("knows a server on this computer", () => {
    assert.isTrue(isServerOnThisComputer("http://127.0.0.1:11434"));
    assert.isTrue(isServerOnThisComputer("http://[::1]:11434"));
    assert.isFalse(isServerOnThisComputer("http://gpu-box:11434"));
  });
});
