import { DEFAULT_WORKLOAD_SETTINGS, heldWork, holdsWorkload, type RamReading } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";

const reading = (overrides: Partial<RamReading>): RamReading => ({
  usedPercent: 50,
  pressure: "normal",
  localModelsLoaded: false,
  ...overrides,
});

const held = (before: Parameters<typeof heldWork>[0], overrides: Partial<RamReading>) =>
  heldWork(before, reading(overrides), DEFAULT_WORKLOAD_SETTINGS);

describe("heldWork", () => {
  it("lets cloud work run at the ceiling, with or without a loaded local model", () => {
    for (const localModelsLoaded of [false, true]) {
      const work = held(null, { usedPercent: 92, localModelsLoaded });
      expect(work).toBe("local");
      expect(holdsWorkload(work, "cloud")).toBe(false);
      expect(holdsWorkload(work, "local")).toBe(true);
    }
    expect(held(null, { pressure: "warning" })).toBe(null);
  });

  it("holds all work on critical pressure and resumes when it ends", () => {
    const work = held(null, { pressure: "critical" });
    expect(work).toBe("all");
    expect(holdsWorkload(work, "cloud")).toBe(true);
    expect(holdsWorkload(work, "local")).toBe(true);
    expect(held("all", { pressure: "critical" })).toBe("all");
    expect(held("all", { pressure: "normal" })).toBe(null);
  });

  it("keeps local work held until a loaded model leaves enough memory", () => {
    const loaded = { localModelsLoaded: true };
    expect(held(null, { ...loaded, usedPercent: 80 })).toBe(null);
    expect(held("local", { ...loaded, usedPercent: 80 })).toBe("local");
    expect(held("local", { ...loaded, usedPercent: 70 })).toBe(null);
    expect(held("local", { usedPercent: 80 })).toBe(null);
    expect(held(null, { ...loaded, pressure: "warning" })).toBe("local");
  });

  it("never holds work when the setting is off", () => {
    const off = { ...DEFAULT_WORKLOAD_SETTINGS, pauseOnPressure: false };
    const full = reading({ pressure: "critical", localModelsLoaded: true, usedPercent: 99 });
    expect(heldWork(null, full, off)).toBe(null);
    expect(heldWork("all", full, off)).toBe(null);
  });
});
