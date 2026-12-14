import { DEFAULT_WORKLOAD_SETTINGS, type RamReading, ramCeilingPaused } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";

const reading = (overrides: Partial<RamReading>): RamReading => ({
  usedPercent: 50,
  pressure: "normal",
  localModelsLoaded: false,
  ...overrides,
});

describe("ramCeilingPaused", () => {
  it("lets cloud work run when macOS reports high used memory but no pressure", () => {
    expect(ramCeilingPaused(false, reading({ usedPercent: 92 }), DEFAULT_WORKLOAD_SETTINGS)).toBe(false);
    expect(ramCeilingPaused(false, reading({ usedPercent: 92, pressure: "warning" }), DEFAULT_WORKLOAD_SETTINGS)).toBe(
      false,
    );
  });

  it("pauses on critical pressure and resumes when it ends", () => {
    expect(ramCeilingPaused(false, reading({ pressure: "critical" }), DEFAULT_WORKLOAD_SETTINGS)).toBe(true);
    expect(ramCeilingPaused(true, reading({ pressure: "critical" }), DEFAULT_WORKLOAD_SETTINGS)).toBe(true);
    expect(ramCeilingPaused(true, reading({ pressure: "normal" }), DEFAULT_WORKLOAD_SETTINGS)).toBe(false);
  });

  it("uses the ceiling only while a local model fills memory", () => {
    const loaded = { localModelsLoaded: true };
    expect(ramCeilingPaused(false, reading({ ...loaded, usedPercent: 90 }), DEFAULT_WORKLOAD_SETTINGS)).toBe(true);
    expect(ramCeilingPaused(true, reading({ ...loaded, usedPercent: 80 }), DEFAULT_WORKLOAD_SETTINGS)).toBe(true);
    expect(ramCeilingPaused(true, reading({ ...loaded, usedPercent: 70 }), DEFAULT_WORKLOAD_SETTINGS)).toBe(false);
    expect(ramCeilingPaused(false, reading({ ...loaded, pressure: "warning" }), DEFAULT_WORKLOAD_SETTINGS)).toBe(true);
  });

  it("never pauses when the setting is off", () => {
    const off = { ...DEFAULT_WORKLOAD_SETTINGS, pauseOnPressure: false };
    expect(
      ramCeilingPaused(false, reading({ pressure: "critical", localModelsLoaded: true, usedPercent: 99 }), off),
    ).toBe(false);
    expect(ramCeilingPaused(true, reading({ pressure: "critical" }), off)).toBe(false);
  });
});
