import { computeEdgeAutoScrollSpeed, computeSidebarFlipDeltas } from "@marion/ui/features/sidebar/sidebar-drag-flip";
import { describe, expect, it } from "vitest";

describe("sidebar smooth drag & FLIP helpers", () => {
  it("computes FLIP deltas and ignores sub-pixel jitter", () => {
    const before = new Map<string, number>([
      ["a", 100],
      ["b", 164],
      ["c", 228],
    ]);
    const after = new Map<string, number>([
      ["a", 164],
      ["b", 100],
      ["c", 228.2],
    ]);
    const deltas = computeSidebarFlipDeltas(before, after);
    expect(deltas.get("a")).toBe(-64);
    expect(deltas.get("b")).toBe(64);
    expect(deltas.has("c")).toBe(false);
  });

  it("computes smooth quadratic edge auto-scroll speeds inside top and bottom edge zones", () => {
    const bounds = { top: 100, bottom: 500, height: 400 };
    expect(computeEdgeAutoScrollSpeed(300, bounds)).toBe(0);
    expect(computeEdgeAutoScrollSpeed(148, bounds)).toBe(0);
    expect(computeEdgeAutoScrollSpeed(100, bounds)).toBe(-12);
    expect(computeEdgeAutoScrollSpeed(124, bounds)).toBeLessThan(0);
    expect(computeEdgeAutoScrollSpeed(124, bounds)).toBeGreaterThan(-12);
    expect(computeEdgeAutoScrollSpeed(500, bounds)).toBe(12);
    expect(computeEdgeAutoScrollSpeed(476, bounds)).toBeGreaterThan(0);
    expect(computeEdgeAutoScrollSpeed(476, bounds)).toBeLessThan(12);
  });
});
