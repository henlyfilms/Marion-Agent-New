import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage, AgentSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { UsageLimitCheckpoints } from "./usage-limit-checkpoints";
import { UsageLimitGate } from "./usage-limit-gate";

const healthyWindow = {
  id: "codex",
  primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null },
  secondary: null,
};

it.each<{ evidence: string; reading: AccountUsage | null }>([
  { evidence: "missing usage", reading: null },
  {
    evidence: "a healthy window mixed with a failed quota read",
    reading: { limits: [healthyWindow, { id: "model-limit", primary: null, secondary: null, readFailed: true }] },
  },
])("keeps restored work parked with $evidence until quota is confirmed", async ({ reading: firstReading }) => {
  const folder = await mkdtemp(join(tmpdir(), "marion-quota-checkpoint-"));
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const now = Date.UTC(2026, 11, 3, 6);
  vi.setSystemTime(now);

  const agent: AgentSummary = {
    id: "agent",
    name: "Reporter",
    title: "Reporter",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath: folder,
    preview: "",
    updatedAt: null,
    avatarSeed: "agent",
    avatarHue: null,
    avatarUrl: null,
  };
  const resetsAt = now / 1_000 + 60;
  let reading = firstReading;
  const readUsage = vi.fn(() => Effect.succeed(reading));
  const scheduleDrain = vi.fn();
  let resolveRelease: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });

  const gate = () =>
    new UsageLimitGate({
      store: { list: () => [agent] },
      checkpoints: new UsageLimitCheckpoints(join(folder, "checkpoints.json")),
      hooks: {
        emit: () => {},
        emitRuntimeSnapshot: () => {},
        scheduleDrain,
        readUsage,
        held: () => Effect.void,
        released: () => Effect.sync(resolveRelease),
      },
    });

  const original = gate();
  const restored = gate();
  try {
    await Effect.runPromise(original.reached(agent.id, resetsAt));
    await Effect.runPromise(original.dispose());
    await Effect.runPromise(restored.restore((id) => id === agent.id));

    expect(restored.mayDrain(agent.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(89_000);
    expect(readUsage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_001);
    expect(readUsage).toHaveBeenCalledTimes(1);
    expect(restored.mayDrain(agent.id)).toBe(false);
    expect(scheduleDrain).not.toHaveBeenCalled();

    reading = { limits: [healthyWindow, { ...healthyWindow, id: "model-limit" }] };
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await released;

    expect(restored.mayDrain(agent.id)).toBe(true);
    expect(scheduleDrain).toHaveBeenCalledExactlyOnceWith(agent.id);
    expect(await Effect.runPromise(new UsageLimitCheckpoints(join(folder, "checkpoints.json")).load())).toEqual([]);
  } finally {
    await Effect.runPromise(restored.dispose());
    await Effect.runPromise(original.dispose());
    vi.useRealTimers();
    await rm(folder, { recursive: true, force: true });
  }
});

it("waits to return to a provider until the binding quota is verified", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const now = Date.UTC(2026, 11, 3, 6);
  vi.setSystemTime(now);
  const limit = { provider: "antigravity" as const, model: "gemini-4-neon", accountId: null };
  let usage: AccountUsage | null = null;
  const readUsage = vi.fn(() => Effect.succeed(usage));
  const released = vi.fn();
  const gate = new UsageLimitGate({
    store: { list: () => [] },
    checkpoints: new UsageLimitCheckpoints("unused"),
    hooks: {
      emit: () => {},
      emitRuntimeSnapshot: () => {},
      scheduleDrain: () => {},
      readUsage,
      held: () => Effect.void,
      released: (key) => Effect.sync(() => released(key)),
    },
  });
  try {
    expect(gate.returnConfirmed(limit)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    for (const reading of [
      { limits: [] },
      { limits: [healthyWindow, { id: "failed", readFailed: true as const, primary: null, secondary: null }] },
      {
        limits: [
          { ...healthyWindow, groups: [{ name: "Neon", models: ["gemini neon"], primary: null, secondary: null }] },
        ],
      },
    ]) {
      expect(gate.returnConfirmed(limit)).toBe(false);
      expect(gate.isLimited(limit)).toBe(false);
      expect(released).not.toHaveBeenCalled();
      usage = reading;
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);
    }
    expect(gate.returnConfirmed(limit)).toBe(false);
    expect(released).not.toHaveBeenCalled();

    const reset = (Date.now() + 60 * 60_000) / 1_000;
    usage = {
      limits: [{ ...healthyWindow, primary: { ...healthyWindow.primary, usedPercent: 100, resetsAt: reset } }],
    };
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);
    const readsAtLimit = readUsage.mock.calls.length;
    expect(readsAtLimit).toBe(5);
    expect(gate.isLimited(limit)).toBe(true);
    usage = { limits: [healthyWindow] };
    await vi.advanceTimersByTimeAsync(reset * 1_000 - Date.now() + 29_999);
    expect(readUsage).toHaveBeenCalledTimes(readsAtLimit);
    await vi.advanceTimersByTimeAsync(2);
    expect(gate.returnConfirmed(limit)).toBe(true);
    expect(released).toHaveBeenCalledExactlyOnceWith(limit);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(released).toHaveBeenCalledTimes(1);
  } finally {
    await Effect.runPromise(gate.dispose());
    vi.useRealTimers();
  }
});
