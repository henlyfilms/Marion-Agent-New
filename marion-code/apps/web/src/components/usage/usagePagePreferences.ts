import { UsageProviderKind } from "@marion-code/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "marion-code:usage-page-preferences:v1";
const UsagePagePreferencesSchema = Schema.Struct({
  metric: Schema.Literals(["cost", "tokens", "limits"]),
  windowDays: Schema.Literals([1, 7, 30, 90, 365]),
  chartMetric: Schema.optional(Schema.Literals(["cost", "tokens"])),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
});
export type UsagePagePreferences = Omit<typeof UsagePagePreferencesSchema.Type, "metric"> & {
  readonly metric: "cost" | "tokens";
};

const DEFAULT_PREFERENCES: UsagePagePreferences = { metric: "cost", windowDays: 30 };

export function readUsagePagePreferences(): UsagePagePreferences {
  try {
    const saved = getLocalStorageItem(STORAGE_KEY, UsagePagePreferencesSchema);
    if (!saved) return DEFAULT_PREFERENCES;
    return {
      ...saved,
      metric: saved.metric === "limits" ? (saved.chartMetric ?? "cost") : saved.metric,
    };
  } catch (error) {
    console.error("Could not read Usage page preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveUsagePagePreferences(preferences: UsagePagePreferences): void {
  try {
    setLocalStorageItem(STORAGE_KEY, preferences, UsagePagePreferencesSchema);
  } catch (error) {
    console.error("Could not save Usage page preferences.", error);
  }
}
