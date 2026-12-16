import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { createLatestLoad } from "./latest-load";

interface PendingRead {
  key: string;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

function setup() {
  const known = new Map<string, string>();
  const reads: PendingRead[] = [];
  const loader = createLatestLoad<string, string>({
    run: (key) => new Promise((resolve, reject) => reads.push({ key, resolve, reject })),
    remembered: (key) => known.get(key) ?? null,
    remember: (key, value) => known.set(key, value),
  });
  const read = (index: number): PendingRead => {
    const found = reads[index];
    if (!found) throw new Error(`Read ${index} did not start.`);
    return found;
  };
  const shown = () => {
    flush();
    return { value: loader.state.value, phase: loader.state.phase };
  };
  return { loader, read, reads, shown };
}

describe("latest load", () => {
  it("does not let a background refresh replace a load that is still running", async () => {
    const { loader, read, reads, shown } = setup();
    const opened = loader.load("30d");
    const refreshed = loader.refresh();
    expect(reads).toHaveLength(1);
    read(0).resolve("thirty days");
    await Promise.all([opened, refreshed]);
    expect(shown()).toEqual({ value: "thirty days", phase: "ready" });
  });

  it("keeps the shown value when a background refresh fails", async () => {
    const { loader, read, shown } = setup();
    const opened = loader.load("30d");
    read(0).resolve("thirty days");
    await opened;
    flush();
    const refreshed = loader.refresh();
    read(1).reject(new Error("busy"));
    await refreshed;
    expect(shown()).toEqual({ value: "thirty days", phase: "ready" });
  });

  it("shows only the last range after quick switches, in any answer order", async () => {
    const { loader, read, shown } = setup();
    const loads = ["7d", "30d", "all"].map((range) => loader.load(range));
    read(2).resolve("all time");
    read(0).resolve("seven days");
    read(1).reject(new Error("late"));
    await Promise.all(loads);
    expect(shown()).toEqual({ value: "all time", phase: "ready" });
  });

  it("reports an error while an older value stays, and recovers on retry", async () => {
    const { loader, read, shown } = setup();
    const opened = loader.load("30d");
    read(0).resolve("thirty days");
    await opened;
    const switched = loader.load("7d");
    expect(shown()).toEqual({ value: "thirty days", phase: "loading" });
    read(1).reject(new Error("database is locked"));
    await switched;
    expect(shown()).toEqual({ value: "thirty days", phase: "error" });
    const retried = loader.load("7d");
    read(2).resolve("seven days");
    await retried;
    expect(shown()).toEqual({ value: "seven days", phase: "ready" });
  });

  it("starts empty again for a key that must not show the previous value", async () => {
    const reads: string[] = [];
    const loader = createLatestLoad<string, string>({
      run: async (key) => {
        reads.push(key);
        return `${key} detail`;
      },
      remembered: () => null,
      remember: () => undefined,
      keepPrevious: () => false,
    });
    await loader.load("builder");
    const next = loader.load("launch");
    flush();
    expect(loader.state.value).toBeNull();
    await next;
    flush();
    expect(loader.state.value).toBe("launch detail");
    expect(reads).toEqual(["builder", "launch"]);
  });
});
