import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UsageReadGate, usageRetryPolicy } from "./usage-read-gate";

const MINUTE = 60_000;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: 1_000 * MINUTE }));
afterEach(() => vi.useRealTimers());

async function reads(gate: UsageReadGate, result: "ok" | "failed", freshSince?: number): Promise<boolean> {
  let asked = false;
  const read = Effect.suspend(() => {
    asked = true;
    return result === "ok" ? Effect.succeed("new") : Effect.fail("failed");
  });
  await Effect.runPromiseExit(gate.run({ read, kept: () => "kept", freshSince }));
  return asked;
}

it("reads Gemini again after one minute and at most five minutes after more failures", async () => {
  const gate = new UsageReadGate(usageRetryPolicy("antigravity"));
  expect(await reads(gate, "failed")).toBe(true);
  expect(await reads(gate, "failed")).toBe(false);
  vi.advanceTimersByTime(MINUTE);
  for (let failure = 0; failure < 6; failure += 1) {
    expect(await reads(gate, "failed")).toBe(true);
    vi.advanceTimersByTime(5 * MINUTE);
  }
  expect(await reads(gate, "ok")).toBe(true);
  expect(await reads(gate, "ok")).toBe(false);
});

it("lets the owner refresh Gemini after a failure, but not a provider that can refuse more requests", async () => {
  const asksAgain = async (provider: "antigravity" | "claude") => {
    const gate = new UsageReadGate(usageRetryPolicy(provider));
    await reads(gate, "failed");
    vi.advanceTimersByTime(15_000);
    return reads(gate, "ok", Date.now());
  };
  expect(await asksAgain("antigravity")).toBe(true);
  expect(await asksAgain("claude")).toBe(false);
});
