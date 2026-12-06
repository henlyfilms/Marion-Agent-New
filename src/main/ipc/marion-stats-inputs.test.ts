import { describe, expect, it } from "vitest";
import { parseMarionStatsWrappedInput } from "./marion-stats-inputs";

describe("parseMarionStatsWrappedInput", () => {
  it("accepts real calendar dates", () => {
    expect(parseMarionStatsWrappedInput({ from: "2024-02-29", to: "2024-03-31", timeZone: "UTC" })).toEqual({
      from: "2024-02-29",
      to: "2024-03-31",
      timeZone: "UTC",
    });
  });

  it.each(["2026-02-30", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-1-01"])(
    "rejects the impossible date %s",
    (from) => {
      expect(() => parseMarionStatsWrappedInput({ from, to: "2026-12-31", timeZone: "UTC" })).toThrow(
        "The stats from date is invalid.",
      );
    },
  );
});
