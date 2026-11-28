import { type AgentModelChoice, applyModelDefaultsChange, DEFAULT_MODEL_DEFAULTS } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { decideQuotaFallback, type QuotaFallbackState } from "./quota-fallback";

const codex: AgentModelChoice = { provider: "codex", model: "gpt-6.2-sol" };

function state(limited: readonly string[], resets: Record<string, number> = {}): QuotaFallbackState {
  return {
    ready: (choice) => !limited.includes(choice.provider),
    resetsAt: (choice) => resets[choice.provider] ?? null,
  };
}

describe("decideQuotaFallback", () => {
  it("moves to Gemini at Medium when Codex reports a confirmed usage limit", () => {
    expect(
      decideQuotaFallback({ current: codex, currentLimited: true, defaults: DEFAULT_MODEL_DEFAULTS, state: state([]) }),
    ).toEqual({
      kind: "switch",
      candidate: {
        choice: { provider: "antigravity", model: "gemini-4-neon" },
        provider: "antigravity",
        effort: "medium",
      },
    });
  });

  it("moves to Claude Sonnet 5.5 when Gemini is also at its limit", () => {
    const decision = decideQuotaFallback({
      current: codex,
      currentLimited: true,
      defaults: DEFAULT_MODEL_DEFAULTS,
      state: state(["antigravity"]),
    });
    expect(decision).toMatchObject({
      kind: "switch",
      candidate: { choice: { provider: "claude", model: "claude-sonnet-5-5" }, effort: "medium" },
    });
  });

  it("does not switch after a generic or network error", () => {
    expect(
      decideQuotaFallback({
        current: codex,
        currentLimited: false,
        defaults: DEFAULT_MODEL_DEFAULTS,
        state: state([]),
      }),
    ).toEqual({ kind: "stay" });
  });

  it("does not switch when the owner turned the chain off", () => {
    const defaults = applyModelDefaultsChange(DEFAULT_MODEL_DEFAULTS, { quotaFallback: false });
    expect(decideQuotaFallback({ current: codex, currentLimited: true, defaults, state: state([]) })).toEqual({
      kind: "stay",
    });
  });

  it("names each provider and its reset time when all are exhausted", () => {
    expect(
      decideQuotaFallback({
        current: codex,
        currentLimited: true,
        defaults: DEFAULT_MODEL_DEFAULTS,
        state: state(["codex", "antigravity", "claude"], { codex: 1_900_000_000, claude: 1_900_003_600 }),
      }),
    ).toEqual({
      kind: "exhausted",
      providers: [
        { provider: "codex", model: "gpt-6.2-sol", resetsAt: 1_900_000_000 },
        { provider: "antigravity", model: "gemini-4-neon", resetsAt: null },
        { provider: "claude", model: "claude-sonnet-5-5", resetsAt: 1_900_003_600 },
      ],
    });
  });

  it("starts from the next provider when the agent already runs on Gemini", () => {
    const decision = decideQuotaFallback({
      current: { provider: "antigravity", model: "gemini-4-neon" },
      currentLimited: true,
      defaults: DEFAULT_MODEL_DEFAULTS,
      state: state(["codex"]),
    });
    expect(decision).toMatchObject({ kind: "switch", candidate: { provider: "claude" } });
  });
});
