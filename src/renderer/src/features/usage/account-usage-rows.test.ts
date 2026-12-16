import type { AccountUsage, AccountUsageWindow } from "@marion/contracts/ipc";
import { accountUsageProviderRows } from "@marion/ui/features/account/account-usage-view";
import { describe, expect, it } from "vitest";

const window = (usedPercent: number, windowDurationMins: number): AccountUsageWindow => ({
  usedPercent,
  windowDurationMins,
  resetsAt: null,
});

describe("accountUsageProviderRows", () => {
  it("shows only the Gemini limits of Antigravity, without the group name", () => {
    const gemini = { primary: window(18, 300), secondary: window(95, 10_080) };
    const usage: AccountUsage = {
      limits: [
        {
          id: "antigravity",
          ...gemini,
          groups: [
            { name: "Gemini Models", models: ["gemini"], ...gemini },
            {
              name: "Claude and GPT models",
              models: ["claude and gpt"],
              primary: window(0, 300),
              secondary: window(0, 10_080),
            },
          ],
        },
      ],
    };
    const [row] = accountUsageProviderRows(usage);
    expect(row?.windows.map(({ label, group, remainingPercent }) => [label, group, remainingPercent])).toEqual([
      ["5-hour", undefined, 82],
      ["Weekly", undefined, 5],
    ]);
  });

  it("lists a model limit under Claude and keeps it out of the plan total", () => {
    const usage: AccountUsage = {
      limits: [
        {
          id: "claude",
          primary: window(62, 300),
          secondary: window(69, 10_080),
          modelWindows: [{ name: "Fable", window: window(100, 10_080) }],
        },
      ],
    };
    const [row] = accountUsageProviderRows(usage);
    expect(row?.windows.map(({ label, remainingPercent }) => [label, remainingPercent])).toEqual([
      ["5-hour", 38],
      ["Weekly", 31],
      ["Weekly · Fable", 0],
    ]);
    expect(row?.remainingPercent).toBe(31);
    expect(row?.ringWindows).toHaveLength(2);
  });
});
