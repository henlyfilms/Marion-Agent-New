import { describe, expect, it } from "vitest";
import { OWNER_AWAY_SECONDS, ownerAwayAfter, ownerWatches } from "./owner-presence";

describe("owner presence", () => {
  it("counts the owner as away after the idle limit", () => {
    expect(ownerAwayAfter(0)).toBe(false);
    expect(ownerAwayAfter(OWNER_AWAY_SECONDS - 1)).toBe(false);
    expect(ownerAwayAfter(OWNER_AWAY_SECONDS)).toBe(true);
    expect(ownerAwayAfter(OWNER_AWAY_SECONDS * 10)).toBe(true);
  });

  it("says the owner watches only with a focused window and recent input", () => {
    expect(ownerWatches({ focused: true, away: ownerAwayAfter(5) })).toBe(true);
    expect(ownerWatches({ focused: true, away: ownerAwayAfter(OWNER_AWAY_SECONDS) })).toBe(false);
    expect(ownerWatches({ focused: false, away: ownerAwayAfter(5) })).toBe(false);
    expect(ownerWatches({ focused: false, away: ownerAwayAfter(OWNER_AWAY_SECONDS) })).toBe(false);
  });
});
