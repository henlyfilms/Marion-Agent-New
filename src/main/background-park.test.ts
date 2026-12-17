import { describe, expect, it } from "vitest";
import {
  BACKGROUND_PARK_DELAY_ENV,
  BACKGROUND_PARK_DELAY_MS,
  BackgroundPark,
  type BackgroundParkTimer,
  backgroundParkDelay,
} from "./background-park";

function fakePark(options: { background?: boolean; visible?: number; busy?: string[][] } = {}) {
  const steps: string[] = [];
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const state = { background: options.background ?? true, visible: options.visible ?? 0 };
  const busy = [...(options.busy ?? [])];
  const timer: BackgroundParkTimer = (run, ms) => {
    const entry = { run, ms, cleared: false };
    timers.push(entry);
    return () => {
      entry.cleared = true;
    };
  };
  const park = new BackgroundPark({
    delayMs: 300_000,
    retryMs: 30_000,
    timer,
    host: {
      runsInBackground: () => state.background,
      visibleWindows: () => state.visible,
      enterBackground: () => {
        steps.push("background");
      },
      pageBusy: async () => busy.shift() ?? [],
      park: async () => {
        steps.push("park");
      },
      log: () => undefined,
    },
  });
  const fire = async () => {
    const next = timers.find((entry) => !entry.cleared);
    if (!next) throw new Error("No timer waits.");
    next.cleared = true;
    next.run();
    await new Promise((done) => setImmediate(done));
  };
  return { park, steps, timers, state, fire };
}

describe("background park", () => {
  it("does nothing when the background mode is off", () => {
    const { park, steps, timers } = fakePark({ background: false });
    park.windowHidden();
    expect(steps).toEqual([]);
    expect(timers).toEqual([]);
  });

  it("waits while another window is visible", () => {
    const { park, steps, timers } = fakePark({ visible: 1 });
    park.windowHidden();
    expect(steps).toEqual([]);
    expect(timers).toEqual([]);
  });

  it("goes to the background at once and frees the page only after the wait", async () => {
    const { park, steps, timers, fire } = fakePark();
    park.windowHidden();
    expect(steps).toEqual(["background"]);
    expect(timers.map((entry) => entry.ms)).toEqual([300_000]);
    park.windowHidden();
    expect(timers).toHaveLength(1);
    await fire();
    expect(steps).toEqual(["background", "background", "park"]);
  });

  it("keeps the page when the window opens again before the wait ends", async () => {
    const { park, steps, timers } = fakePark();
    park.windowHidden();
    park.windowShown();
    expect(timers[0]?.cleared).toBe(true);
    expect(park.waiting).toBe(false);
    timers[0]?.run();
    await new Promise((done) => setImmediate(done));
    expect(steps).toEqual(["background"]);
  });

  it("does not free a busy page and checks again later", async () => {
    const { park, steps, timers, fire } = fakePark({ busy: [["microphone"], ["upload"]] });
    park.windowHidden();
    await fire();
    expect(steps).toEqual(["background"]);
    expect(timers.map((entry) => entry.ms)).toEqual([300_000, 30_000]);
    await fire();
    expect(timers.map((entry) => entry.ms)).toEqual([300_000, 30_000, 30_000]);
    await fire();
    expect(steps).toEqual(["background", "park"]);
  });

  it("stops when the mode goes off or a window shows during the wait", async () => {
    const off = fakePark();
    off.park.windowHidden();
    off.state.background = false;
    await off.fire();
    expect(off.steps).toEqual(["background"]);
    const shown = fakePark();
    shown.park.windowHidden();
    shown.state.visible = 1;
    await shown.fire();
    expect(shown.steps).toEqual(["background"]);
  });

  it("takes a shorter wait only in a development build", () => {
    expect(backgroundParkDelay({ [BACKGROUND_PARK_DELAY_ENV]: "2000" }, false)).toBe(2_000);
    expect(backgroundParkDelay({ [BACKGROUND_PARK_DELAY_ENV]: "2000" }, true)).toBe(BACKGROUND_PARK_DELAY_MS);
    expect(backgroundParkDelay({ [BACKGROUND_PARK_DELAY_ENV]: "x" }, false)).toBe(BACKGROUND_PARK_DELAY_MS);
  });
});
