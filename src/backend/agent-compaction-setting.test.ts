import { agentCompactionTokens, isAgentCompaction, resolveAgentCompaction } from "@marion/contracts/ipc";
import { expect, it } from "vitest";

it.each([
  ["reporter", 200_000, 130_000],
  ["reporter", 1_000_000, 180_000],
  ["builder", 200_000, 150_000],
  ["builder", 1_000_000, 400_000],
] as const)("limits a %s on a window of %i tokens to %i tokens", (roleMode, window, tokens) => {
  expect(agentCompactionTokens(resolveAgentCompaction({ roleMode }), window)).toBe(tokens);
});

it("keeps a custom threshold below the window of the model", () => {
  const compaction = { mode: "custom", tokens: 600_000 } as const;
  expect(agentCompactionTokens(resolveAgentCompaction({ roleMode: "reporter", compaction }), 1_000_000)).toBe(600_000);
  expect(agentCompactionTokens(compaction, 200_000)).toBe(180_000);
});

it("refuses a threshold that is not usable", () => {
  expect(isAgentCompaction({ mode: "builder" })).toBe(true);
  expect(isAgentCompaction({ mode: "custom", tokens: 250_000 })).toBe(true);
  expect(isAgentCompaction({ mode: "custom", tokens: 1_000 })).toBe(false);
  expect(isAgentCompaction({ mode: "custom" })).toBe(false);
  expect(isAgentCompaction({ mode: "builder", tokens: 250_000 })).toBe(false);
});
