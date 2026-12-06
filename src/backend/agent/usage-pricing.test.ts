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
