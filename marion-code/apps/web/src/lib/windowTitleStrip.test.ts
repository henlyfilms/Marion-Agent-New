import { describe, expect, it } from "vitest";
import { freeTitleStripGaps } from "./windowTitleStrip";

describe("freeTitleStripGaps", () => {
  it("offers the whole strip when it holds no control", () => {
    expect(freeTitleStripGaps(1200, [])).toEqual([{ left: 0, width: 1200 }]);
  });

  it("never reaches a control or the space around it", () => {
    const controls = [
      { left: 1150, right: 1178 },
      { left: 76, right: 104 },
      { left: 90.4, right: 230.6 },
      { left: 1080, right: 1108 },
    ];
    expect(freeTitleStripGaps(1200, controls)).toEqual([
      { left: 0, width: 68 },
      { left: 239, width: 833 },
      { left: 1116, width: 26 },
    ]);
  });

  it("leaves out gaps that are too narrow to grab", () => {
    const controls = [
      { left: 0, right: 16 },
      { left: 40, right: 64 },
    ];
    expect(freeTitleStripGaps(64, controls)).toEqual([]);
  });
});
