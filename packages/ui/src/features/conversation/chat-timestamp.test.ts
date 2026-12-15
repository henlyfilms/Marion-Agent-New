import { createFormat, translateFor } from "@marion/i18n";
import { describe, expect, it } from "vitest";
import { dayMarkerLabel } from "./chat-day-markers";
import { formatChatTimestamp } from "./chat-timestamp";

const format = createFormat("en", "en-US");
const t = translateFor("en");
const now = new Date(2026, 11, 15, 14, 0);

describe("chat times follow one rule per age", () => {
  it("shows only the time for today", () => {
    expect(formatChatTimestamp(new Date(2026, 11, 15, 6, 14), format, t, now)).toBe("6:14 AM");
  });

  it("names yesterday", () => {
    expect(formatChatTimestamp(new Date(2026, 11, 14, 7, 12), format, t, now)).toBe("Yesterday 7:12 AM");
  });

  it("shows the weekday and date without the year in this year", () => {
    expect(formatChatTimestamp(new Date(2026, 11, 13, 9, 14), format, t, now)).toBe("Sun, Dec 13 9:14 AM");
  });

  it("adds the year for an earlier year", () => {
    expect(formatChatTimestamp(new Date(2025, 11, 13, 9, 14), format, t, now)).toBe("Dec 13, 2025 9:14 AM");
  });

  it("gives day markers the same text as the rows, with Today for today", () => {
    const options = { now, t, format };
    const older = new Date(2026, 11, 13, 9, 12);
    expect(dayMarkerLabel(undefined, older.toISOString(), options)).toBe(formatChatTimestamp(older, format, t, now));
    const yesterday = new Date(2026, 11, 14, 7, 12);
    expect(dayMarkerLabel(older.toISOString(), yesterday.toISOString(), options)).toBe("Yesterday 7:12 AM");
    const today = new Date(2026, 11, 15, 6, 12);
    expect(dayMarkerLabel(yesterday.toISOString(), today.toISOString(), options)).toBe("Today 6:12 AM");
    expect(dayMarkerLabel(today.toISOString(), new Date(2026, 11, 15, 6, 40).toISOString(), options)).toBeNull();
  });
});
