import type { ConnectivityNotice } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { failureGroup, failureGroupOf, OutageMonitor } from "./outage-monitor";

function monitor() {
  const notices: ConnectivityNotice[] = [];
  let online = true;
  let now = 1_000_000;
  let ids = 0;
  const outages = new OutageMonitor({
    notify: (notice) => notices.push(notice),
    isOnline: () => online,
    now: () => now,
    newId: () => `outage-${++ids}`,
  });
  return {
    outages,
    notices,
    setOnline: (value: boolean) => {
      online = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("OutageMonitor", () => {
  it("shows one notice per outage and one recovery notice", () => {
    const { outages, notices, setOnline, advance } = monitor();
    setOnline(false);
    for (let read = 0; read < 10; read += 1) {
      outages.check();
      advance(10_000);
    }
    outages.failedWith("network");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "offline", outageId: "outage-1", downForMs: null });
    setOnline(true);
    outages.check();
    expect(notices).toHaveLength(1);
    outages.check();
    expect(notices).toHaveLength(2);
    expect(notices[1]).toMatchObject({ kind: "recovered", outageId: "outage-1" });
    expect(notices[1]?.downForMs).toBeGreaterThan(0);
    outages.check();
    expect(notices).toHaveLength(2);
  });

  it("ignores one offline read", () => {
    const { outages, notices, setOnline } = monitor();
    setOnline(false);
    outages.check();
    setOnline(true);
    outages.check();
    expect(notices).toEqual([]);
  });

  it("shows a wake notice after a long sleep, not after a short one", () => {
    const { outages, notices, advance } = monitor();
    outages.suspended();
    advance(20_000);
    outages.resumed();
    expect(notices).toEqual([]);
    outages.suspended();
    advance(30 * 60_000);
    outages.resumed();
    expect(notices.map((notice) => notice.kind)).toEqual(["woke"]);
    outages.workResumed();
    expect(notices.map((notice) => notice.kind)).toEqual(["woke", "recovered"]);
  });

  it("opens an outage on a network failure only while offline", () => {
    const { outages, notices, setOnline } = monitor();
    outages.failedWith("network");
    expect(notices).toEqual([]);
    outages.failedWith("provider");
    setOnline(false);
    outages.failedWith("runner");
    expect(notices).toEqual([]);
    outages.failedWith("network");
    expect(notices.map((notice) => notice.kind)).toEqual(["offline"]);
  });
});

describe("failureGroup", () => {
  it("puts each failure in one group", () => {
    expect(failureGroup("network")).toBe("network");
    expect(failureGroup("timeout")).toBe("network");
    expect(failureGroup("usage_limit")).toBe("provider");
    expect(failureGroup("rate_limit")).toBe("provider");
    expect(failureGroup("provider_unavailable")).toBe("provider");
    expect(failureGroup("authentication")).toBe("runner");
    expect(failureGroup("not_found")).toBe("runner");
    expect(failureGroup("provider_exited")).toBe("runner");
  });

  it("classifies raw errors with the shared failure classifier", () => {
    expect(failureGroupOf(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toBe("network");
  });
});
