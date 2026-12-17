// @vitest-environment node

import { EventEmitter } from "node:events";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exitAfterSignals } from "./process-tree";

function fakeChild(): { child: EventEmitter & { pid: number }; exit: () => void } {
  const child = Object.assign(new EventEmitter(), { pid: 1 });
  return { child, exit: () => void child.emit("exit", 0, null) };
}

describe("the end of a process", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("goes on as soon as the process exits, with no forced stop", async () => {
    const { child, exit } = fakeChild();
    const force = vi.fn();
    const done = Effect.runPromise(exitAfterSignals(child, { end: () => setTimeout(exit, 100), force }));
    await vi.advanceTimersByTimeAsync(100);
    await done;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(force).not.toHaveBeenCalled();
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("does not wait forever for a process that a forced stop cannot end", async () => {
    const { child } = fakeChild();
    const end = vi.fn();
    const force = vi.fn();
    const finished = vi.fn();
    const done = Effect.runPromise(exitAfterSignals(child, { end, force })).then(finished);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(end).toHaveBeenCalledOnce();
    expect(force).toHaveBeenCalledOnce();
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(finished).toHaveBeenCalledOnce();
    expect(child.listenerCount("exit")).toBe(0);
  });
});
