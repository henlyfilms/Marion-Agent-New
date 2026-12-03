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
