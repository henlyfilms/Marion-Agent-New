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
        hasWaitingWork: () => true,
        runsTurn: () => false,
      },
    });

  const original = gate();
  const restored = gate();
  try {
    await Effect.runPromise(original.reached(agent.id, resetsAt));
    await Effect.runPromise(original.dispose());
    await Effect.runPromise(restored.restore());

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

function returnGate(read: () => AccountUsage | null) {
  const readUsage = vi.fn(() => Effect.sync(read));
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
      hasWaitingWork: () => false,
      runsTurn: () => false,
    },
  });
  return { gate, readUsage, released };
}

const returnLimit = { provider: "antigravity" as const, model: "gemini-4-neon", accountId: null };

it.each<{ evidence: string; reading: AccountUsage | null }>([
  { evidence: "missing usage", reading: null },
  { evidence: "an empty usage read", reading: { limits: [] } },
  {
    evidence: "a failed quota read",
    reading: { limits: [healthyWindow, { id: "failed", readFailed: true as const, primary: null, secondary: null }] },
  },
  {
    evidence: "a model group without windows",
    reading: {
      limits: [
        { ...healthyWindow, groups: [{ name: "Neon", models: ["gemini neon"], primary: null, secondary: null }] },
      ],
    },
  },
])("returns to the own model after a restart when two reads in a row give $evidence", async ({ reading }) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(Date.UTC(2026, 11, 3, 6));
  const { gate, readUsage, released } = returnGate(() => reading);
  try {
    expect(gate.returnConfirmed(returnLimit)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.returnPending(returnLimit)).toBe(false);
    expect(gate.returnConfirmed(returnLimit)).toBe(false);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);
    expect(readUsage).toHaveBeenCalledTimes(2);
    expect(released).toHaveBeenCalledExactlyOnceWith(returnLimit);
    expect(gate.returnConfirmed(returnLimit)).toBe(true);
    expect(gate.isLimited(returnLimit)).toBe(false);
  } finally {
    await Effect.runPromise(gate.dispose());
    vi.useRealTimers();
  }
});

it("keeps the bot on its backup until a spent quota resets", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const now = Date.UTC(2026, 11, 3, 6);
  vi.setSystemTime(now);
  const reset = (now + 60 * 60_000) / 1_000;
  let usage: AccountUsage | null = {
    limits: [{ ...healthyWindow, primary: { ...healthyWindow.primary, usedPercent: 100, resetsAt: reset } }],
  };
  const { gate, readUsage, released } = returnGate(() => usage);
  try {
    expect(gate.returnConfirmed(returnLimit)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.isLimited(returnLimit)).toBe(true);
    usage = { limits: [healthyWindow] };
    await vi.advanceTimersByTimeAsync(reset * 1_000 - Date.now() + 29_999);
    expect(readUsage).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(gate.returnConfirmed(returnLimit)).toBe(true);
    expect(released).toHaveBeenCalledExactlyOnceWith(returnLimit);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(released).toHaveBeenCalledTimes(1);
  } finally {
    await Effect.runPromise(gate.dispose());
    vi.useRealTimers();
  }
});

function bot(id: string): AgentSummary {
  return {
    id,
    name: id,
    title: id,
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath: tmpdir(),
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

async function probeGate(waiting: () => readonly string[], running: () => readonly string[]) {
  const folder = await mkdtemp(join(tmpdir(), "marion-quota-probe-"));
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(Date.UTC(2026, 11, 3, 6));
  const readUsage = vi.fn((): Effect.Effect<AccountUsage | null> => Effect.succeed(null));
  const scheduleDrain = vi.fn();
  const released = vi.fn();
  const checkpoints = new UsageLimitCheckpoints(join(folder, "checkpoints.json"));
  const newGate = () =>
    new UsageLimitGate({
      store: { list: () => [bot("idle"), bot("first"), bot("second")] },
      checkpoints,
      hooks: {
        emit: () => undefined,
        emitRuntimeSnapshot: () => undefined,
        scheduleDrain,
        readUsage,
        held: () => Effect.void,
        released: (limit) => Effect.sync(() => released(limit)),
        hasWaitingWork: (id) => waiting().includes(id),
        runsTurn: (id) => running().includes(id),
      },
    });
  const gates: UsageLimitGate[] = [];
  return {
    readUsage,
    scheduleDrain,
    released,
    checkpoints,
    open: () => {
      const gate = newGate();
      gates.push(gate);
      return gate;
    },
    close: async () => {
      for (const gate of gates) await Effect.runPromise(gate.dispose());
      vi.useRealTimers();
      await rm(folder, { recursive: true, force: true });
    },
  };
}

const QUARTER = 15 * 60_000;

it("lets one waiting bot try the provider after three reads without a verified reset", async () => {
  const host = await probeGate(
    () => ["first", "second"],
    () => [],
  );
  try {
    const gate = host.open();
    await Effect.runPromise(gate.reached("first", Date.now() / 1_000 + 60));
    expect(host.readUsage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(90_001);
    expect(host.readUsage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(QUARTER + 1);
    expect(host.readUsage).toHaveBeenCalledTimes(2);
    expect(gate.mayTry("first")).toBe(false);
    await vi.advanceTimersByTimeAsync(QUARTER + 1);
    expect(host.readUsage).toHaveBeenCalledTimes(3);
    expect(host.scheduleDrain).toHaveBeenCalledExactlyOnceWith("first");
    expect(gate.mayTry("first")).toBe(true);
    expect(gate.mayTry("second")).toBe(false);
    expect(gate.waitsForProbe("second")).toBe(true);
    expect(gate.mayDrain("second")).toBe(false);
    await Effect.runPromise(gate.completed("first"));
    expect(gate.mayDrain("second")).toBe(true);
    expect(host.scheduleDrain).toHaveBeenCalledWith("second");
    await vi.advanceTimersByTimeAsync(4 * QUARTER);
    expect(host.readUsage).toHaveBeenCalledTimes(3);
  } finally {
    await host.close();
  }
});

it("waits for the new reset when the probe turn reaches the limit again", async () => {
  const running: string[] = [];
  const host = await probeGate(
    () => ["first", "second"],
    () => running,
  );
  try {
    const gate = host.open();
    await Effect.runPromise(gate.reached("first", Date.now() / 1_000 + 60));
    await vi.advanceTimersByTimeAsync(90_000 + 2 * QUARTER + 10);
    expect(gate.mayTry("first")).toBe(true);
    running.push("first");
    gate.tryStarted("first");
    await vi.advanceTimersByTimeAsync(2 * QUARTER);
    expect(host.scheduleDrain).toHaveBeenCalledTimes(1);
    expect(gate.waitsForProbe("second")).toBe(true);
    running.length = 0;
    const reset = Math.ceil(Date.now() / 1_000) + 3_600;
    await Effect.runPromise(gate.reached("first", reset));
    expect(gate.resetsAt({ provider: "codex", accountId: null, model: "gpt-6.2-sol" })).toBe(reset);
    expect(gate.mayTry("first")).toBe(false);
    const reads = host.readUsage.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(host.readUsage).toHaveBeenCalledTimes(reads);
    expect(host.scheduleDrain).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it("restores a limit that still runs when no bot has waiting work, and drops an expired one", async () => {
  const host = await probeGate(
    () => [],
    () => [],
  );
  try {
    const first = host.open();
    await Effect.runPromise(first.reached("first", Date.now() / 1_000 + 3_600));
    await Effect.runPromise(first.dispose());
    const restored = host.open();
    await Effect.runPromise(restored.restore());
    expect(restored.mayDrain("first")).toBe(false);
    await Effect.runPromise(restored.dispose());
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    const later = host.open();
    await Effect.runPromise(later.restore());
    expect(later.mayDrain("first")).toBe(true);
  } finally {
    await host.close();
  }
});

it("releases a limit after three reads without a verified reset when no work waits for it", async () => {
  const host = await probeGate(
    () => [],
    () => [],
  );
  try {
    const gate = host.open();
    await Effect.runPromise(gate.reached("first", Date.now() / 1_000 + 60));
    await vi.advanceTimersByTimeAsync(90_000 + QUARTER + 10);
    expect(gate.mayDrain("first")).toBe(false);
    expect(host.released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(QUARTER + 10);
    await vi.waitFor(() => expect(host.released).toHaveBeenCalledTimes(1));
    expect(gate.mayDrain("first")).toBe(true);
  } finally {
    await host.close();
  }
});

it("restores a limit without a reset time only when work waits for it", async () => {
  const waiting: string[] = [];
  const host = await probeGate(
    () => waiting,
    () => [],
  );
  try {
    const first = host.open();
    await Effect.runPromise(first.reached("first", null));
    await Effect.runPromise(first.dispose());
    const idle = host.open();
    await Effect.runPromise(idle.restore());
    expect(idle.mayDrain("first")).toBe(true);
    await Effect.runPromise(idle.dispose());
    waiting.push("first");
    const busy = host.open();
    await Effect.runPromise(busy.restore());
    expect(busy.mayDrain("first")).toBe(false);
  } finally {
    await host.close();
  }
});

it("checks a restored limit once when a moved bot wants to go back, and releases it when the quota is back", async () => {
  const host = await probeGate(
    () => [],
    () => [],
  );
  const limit = { provider: "codex" as const, accountId: null, model: "gpt-6.2-sol" };
  try {
    const first = host.open();
    await Effect.runPromise(first.reached("first", Date.now() / 1_000 + 3_600));
    await Effect.runPromise(first.dispose());
    host.readUsage.mockReturnValue(Effect.succeed({ limits: [healthyWindow] }));
    const restored = host.open();
    await Effect.runPromise(restored.restore());
    expect(host.readUsage).not.toHaveBeenCalled();
    expect(restored.returnPending(limit)).toBe(true);
    expect(restored.returnPending(limit)).toBe(true);
    await vi.waitFor(() => expect(host.released).toHaveBeenCalledExactlyOnceWith(limit));
    expect(host.readUsage).toHaveBeenCalledTimes(1);
    expect(restored.returnPending(limit)).toBe(false);
    expect(restored.returnConfirmed(limit)).toBe(true);
    expect(restored.mayDrain("first")).toBe(true);
  } finally {
    await host.close();
  }
});
