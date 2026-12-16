import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentWorkWatch, KeepAwake } from "./keep-awake";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function watchedMac() {
  let working = false;
  const log: string[] = [];
  const watch = new AgentWorkWatch({
    working: () => working,
    changed: () => keepAwake.sync(),
    checkMs: 30_000,
    runtimeCheckMs: 1_000,
  });
  const keepAwake = new KeepAwake({
    enabled: () => false,
    agentsWorking: () => watch.working,
    onBatteryToo: () => false,
    onBattery: () => false,
    start: () => {
      log.push("awake");
      return 1;
    },
    stop: () => {
      log.push("may sleep");
    },
    log: () => undefined,
  });
  watch.start();
  return {
    log,
    watch,
    setWorking: (next: boolean) => {
      working = next;
    },
  };
}

it("holds the Mac awake at once when a mission changes, with no wait for a turn or a check", () => {
  const mac = watchedMac();
  mac.setWorking(true);
  mac.watch.observe("missions-changed");
  expect(mac.log).toEqual(["awake"]);
  mac.watch.observe("turn-started");
  mac.watch.observe("turn-completed");
  mac.watch.observe("missions-changed");
  vi.advanceTimersByTime(10 * 60_000);
  expect(mac.log).toEqual(["awake"]);
  mac.setWorking(false);
  mac.watch.observe("missions-changed");
  expect(mac.log).toEqual(["awake", "may sleep"]);
  mac.watch.dispose();
});

it("stops its checks on dispose", () => {
  const mac = watchedMac();
  mac.watch.observe("runtime-snapshot");
  mac.watch.dispose();
  mac.setWorking(true);
  vi.advanceTimersByTime(10 * 60_000);
  expect(mac.log).toEqual([]);
});
