import { beforeEach, describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { removeLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

const key = "marion-code:usage-page-preferences:v1";

describe("Usage page preferences", () => {
  beforeEach(() => removeLocalStorageItem(key));

  it("opens a new chart on cost and preserves a later metric and period", () => {
    expect(readUsagePagePreferences()).toEqual({ metric: "cost", windowDays: 30 });
    saveUsagePagePreferences({ metric: "tokens", chartMetric: "tokens", windowDays: 365 });
    expect(readUsagePagePreferences()).toEqual({
      metric: "tokens",
      chartMetric: "tokens",
      windowDays: 365,
    });
  });

  it("recovers the chart choice from old Limits sessions", () => {
    const old = { metric: "limits", windowDays: 7, hiddenProviders: ["codex"] };
    setLocalStorageItem(key, old, Schema.Unknown);
    expect(readUsagePagePreferences()).toEqual({ ...old, metric: "cost" });
    setLocalStorageItem(key, { ...old, chartMetric: "tokens" }, Schema.Unknown);
    expect(readUsagePagePreferences()).toEqual({ ...old, metric: "tokens", chartMetric: "tokens" });
  });
});
