import { describe, expect, it } from "vitest";
import { freeTitleStripGaps } from "./windowTitleStrip";

describe("freeTitleStripGaps", () => {
  it("offers the whole strip when it holds no control", () => {
    expect(freeTitleStripGaps(1200, () => false)).toEqual([{ left: 0, width: 1200 }]);
  });

  it("never reaches a control or the space around it", () => {
    const controls = [
      [76, 104],
      [118, 230],
      [1080, 1108],
      [1150, 1178],
    ] as const;
    const gaps = freeTitleStripGaps(1200, (x) =>
      controls.some(([left, right]) => x >= left && x < right),
    );
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) {
      for (const [left, right] of controls) {
        expect(gap.left + gap.width <= left || gap.left >= right).toBe(true);
      }
    }
  });

  it("leaves out gaps that are too narrow to grab", () => {
    expect(freeTitleStripGaps(64, (x) => x < 16 || x >= 40)).toEqual([]);
  });
});
