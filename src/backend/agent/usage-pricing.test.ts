import { createOverrideRateTable, parseRateTable } from "@marion/contracts/usage-pricing";
import { describe, expect, it } from "vitest";
import { estimateUsageCost } from "./usage-pricing";

const MILLION = { uncachedInput: 1_000_000, cachedInput: 1_000_000, cacheCreation: 0, output: 1_000_000 };
const SHORT = { uncachedInput: 50_000, cachedInput: 40_000, cacheCreation: 0, output: 1_000_000 };

describe("Claude Builder pricing", () => {
  it.each([
    ["claude-opus-5-5", MILLION, 4 + 0.2 + 20],
    ["claude-opus-5-5[1m]", MILLION, 4 + 0.2 + 20],
    ["claude-sonnet-5-5", MILLION, 2 + 0.1 + 10],
    ["claude-haiku-5-5", SHORT, 0.05 * 0.1 + 0.04 * 0.01 + 0.5],
    ["claude-fable-5-2", MILLION, 8 + 0.2 + 40],
  ])("prices %s", (model, tokens, expected) => {
    expect(estimateUsageCost("claude", model, tokens, null).cost).toBeCloseTo(expected, 9);
  });
});

const CATALOG = parseRateTable({
  "openrouter/anthropic/claude-sonnet-4.5": { input_cost_per_token: 3e-6, output_cost_per_token: 15e-6 },
  "deepseek/deepseek-chat": {
    input_cost_per_token: 0.27e-6,
    output_cost_per_token: 1.1e-6,
    cache_read_input_token_cost: 0.07e-6,
  },
  "moonshot/kimi-k2": { input_cost_per_token: 0.6e-6, output_cost_per_token: 2.5e-6 },
  "mistral/devstral-medium": { input_cost_per_token: 0.4e-6, output_cost_per_token: 2e-6 },
  "inception/mercury-coder": { input_cost_per_token: 0.25e-6, output_cost_per_token: 1e-6 },
  "gemini/gemini-4-tiered": {
    input_cost_per_token: 1e-6,
    output_cost_per_token: 4e-6,
    input_cost_per_token_above_200k_tokens: 2e-6,
    output_cost_per_token_above_200k_tokens: 8e-6,
  },
});

function sources(overrides: Parameters<typeof createOverrideRateTable>[0] = {}, aliases: Record<string, string> = {}) {
  return {
    rates: CATALOG,
    overrides: createOverrideRateTable(overrides),
    aliases: new Map(Object.entries(aliases)),
    ratesFetchedAt: null,
  };
}

const PLAIN = { uncachedInput: 1_000_000, cachedInput: 0, cacheCreation: 0, output: 1_000_000 };

describe("shared catalog pricing", () => {
  it.each([
    ["openrouter", "anthropic/claude-sonnet-4.5", 3 + 15],
    ["deepseek", "deepseek-chat", 0.27 + 1.1],
    ["kimi", "kimi-k2", 0.6 + 2.5],
    ["mistral", "devstral-medium", 0.4 + 2],
    ["inception", "mercury-coder", 0.25 + 1],
    ["opencode", "opencode-go/kimi-k2", 0.6 + 2.5],
    ["pi", "moonshot/kimi-k2", 0.6 + 2.5],
    ["muse", "lab/deepseek-chat", 0.27 + 1.1],
  ])("prices %s %s from the Marion Code catalog", (provider, model, expected) => {
    const estimate = estimateUsageCost(provider, model, PLAIN, null, null, "2026-12-10", sources());
    expect(estimate.cost).toBeCloseTo(expected, 9);
    expect(estimate.estimated).toBe(false);
  });

  it("puts the owner's price ahead of the catalog and the curated list", () => {
    const owner = sources({ "deepseek-chat": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 } });
    expect(estimateUsageCost("deepseek", "deepseek-chat", PLAIN, null, null, "2026-12-10", owner).cost).toBeCloseTo(
      3,
      9,
    );
    const opus = sources({ "claude-opus-5-5": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 1 } });
    expect(
      estimateUsageCost("claude", "claude-opus-5-5[1m]", MILLION, null, null, "2026-12-10", opus).cost,
    ).toBeCloseTo(3, 9);
  });

  it("follows the owner's model aliases to a listed price", () => {
    const aliased = sources({}, { "lab/fast": "deepseek-chat" });
    expect(estimateUsageCost("opencode", "lab/fast", PLAIN, null, null, "2026-12-10", aliased).cost).toBeCloseTo(
      1.37,
      9,
    );
  });

  it("keeps a model with no known price unpriced, never zero", () => {
    const estimate = estimateUsageCost("ollama", "lab-model:7b", PLAIN, null, null, "2026-12-10", sources());
    expect(estimate.cost).toBeNull();
    expect(estimate.basis).toBeNull();
  });

  it("defaults a missing cache write rate to 1.25 times the input rate and marks it estimated", () => {
    const writes = { uncachedInput: 0, cachedInput: 0, cacheCreation: 100_000, output: 0 };
    const estimate = estimateUsageCost("grok", "grok-4.6", writes, null);
    expect(estimate.cost).toBeCloseTo(0.1 * 2 * 1.25, 9);
    expect(estimate.estimated).toBe(true);
    expect(JSON.parse(estimate.basis ?? "{}").estimated).toEqual(["cacheWriteDefault"]);
  });

  it("estimates the context tier when the request size is unknown", () => {
    const large = { uncachedInput: 600_000, cachedInput: 0, cacheCreation: 0, output: 0 };
    const unknown = estimateUsageCost("antigravity", "gemini-4-tiered", large, null, null, "2026-12-10", sources());
    expect(unknown.cost).toBeCloseTo(0.6, 9);
    expect(unknown.estimated).toBe(true);
    const single = estimateUsageCost("antigravity", "gemini-4-tiered", large, 600_000, null, "2026-12-10", sources());
    expect(single.cost).toBeCloseTo(1.2, 9);
    expect(single.estimated).toBe(false);
    const codex = estimateUsageCost("codex", "gpt-6.2-sol", { ...large, uncachedInput: 300_000 }, null);
    expect(codex.cost).toBeCloseTo(0.6, 9);
    expect(JSON.parse(codex.basis ?? "{}")).toMatchObject({ context: "short", estimated: ["contextTier"] });
  });

  it("prices the known part of incomplete token counts and marks it estimated", () => {
    const partial = { uncachedInput: null, cachedInput: 1_000_000, cacheCreation: 0, output: 1_000_000 };
    const estimate = estimateUsageCost("claude", "claude-sonnet-5-5", partial, null);
    expect(estimate.cost).toBeCloseTo(0.1 + 10, 9);
    expect(estimate.estimated).toBe(true);
  });
});

describe("one hour cache writes", () => {
  it("prices one hour cache writes at twice the input rate", () => {
    const writes = { uncachedInput: 0, cachedInput: 0, cacheCreation: 1_000_000, output: 0 };
    const fiveMinutes = estimateUsageCost("claude", "claude-opus-5-5", writes, 0, null, "2026-12-10", undefined, 0);
    const unsplit = estimateUsageCost("claude", "claude-opus-5-5", writes, 0);
    expect(unsplit.cost).toBeCloseTo(8, 9);
    const oneHour = estimateUsageCost("claude", "claude-opus-5-5", writes, 0, null, "2026-12-10", undefined, 400_000);
    expect(fiveMinutes.cost).not.toBeNull();
    expect((oneHour.cost ?? 0) - (fiveMinutes.cost ?? 0)).toBeCloseTo(400_000 * (2 - 1.25) * 4e-6, 9);
    expect(JSON.parse(oneHour.basis ?? "{}")).toMatchObject({
      cacheWrite1h: 8,
      cacheWrite: 5,
      cacheWrite1hTokens: 400_000,
    });
  });

  it("uses twice the input rate for a catalog model with no one hour price", () => {
    const catalog = {
      ...sources(),
      rates: parseRateTable({
        "anthropic/lab-model": {
          input_cost_per_token: 1e-6,
          output_cost_per_token: 2e-6,
          cache_creation_input_token_cost: 1.25e-6,
        },
      }),
    };
    const writes = { uncachedInput: 0, cachedInput: 0, cacheCreation: 1_000_000, output: 0 };
    const estimate = estimateUsageCost("claude", "lab-model", writes, 0, null, "2026-12-10", catalog, 1_000_000);
    expect(estimate.cost).toBeCloseTo(2, 9);
  });

  it("uses the owner's cache write price for one hour writes", () => {
    const writes = { uncachedInput: 0, cachedInput: 0, cacheCreation: 1_000_000, output: 0 };
    const price = (cacheWrite: number | undefined) =>
      estimateUsageCost(
        "claude",
        "claude-opus-5-5",
        writes,
        0,
        null,
        "2026-12-10",
        sources({
          "claude-opus-5-5": {
            inputCostPerMillionTokens: 3,
            outputCostPerMillionTokens: 9,
            ...(cacheWrite === undefined ? {} : { cacheWriteCostPerMillionTokens: cacheWrite }),
          },
        }),
        1_000_000,
      ).cost;
    expect(price(7)).toBeCloseTo(7, 9);
    expect(price(undefined)).toBeCloseTo(6, 9);
  });
});
