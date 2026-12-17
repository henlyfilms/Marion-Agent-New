import { agentProviderName, isAgentProvider } from "@marion/contracts/ipc";
import { OTHER_PROVIDERS_KEY } from "@marion/contracts/provider-visibility";
import {
  USAGE_PANEL_VIEWS,
  type UsagePanelPeriod,
  type UsagePanelView,
  usagePanelPeriodDays,
} from "@marion/contracts/usage-panel";
import type { AppTextKey } from "@marion/i18n";
import { currentText, type TextValue } from "../../text";

type UsageText = Pick<TextValue, "t" | "format">;

export const usageMetrics = ["cost", "tokens"] as const;
export type UsageMetric = (typeof usageMetrics)[number];
export const usageMetricLabels = {
  cost: "usage.metric.cost",
  tokens: "usage.metric.tokens",
} as const satisfies Record<UsageMetric, AppTextKey>;
export const usagePeriods = ["24h", "7d", "30d", "90d", "1y"] as const satisfies readonly UsagePanelPeriod[];
export type UsagePeriod = (typeof usagePeriods)[number];
export const usagePeriodLabels = {
  "24h": "usage.period.hours24",
  "7d": "usage.period.days7",
  "30d": "usage.period.days30",
  "90d": "usage.period.days90",
  "1y": "usage.period.year",
} as const satisfies Record<UsagePeriod, AppTextKey>;
export const usageViews = USAGE_PANEL_VIEWS;
export type UsageView = UsagePanelView;
export const usageViewLabels = {
  overview: "usage.view.overview",
  limits: "usage.view.limits",
} as const satisfies Record<UsageView, AppTextKey>;
export function usageRequestDays(period: UsagePeriod): number {
  return period === "24h" ? 2 : usagePanelPeriodDays(period);
}
export interface UsageAgentLabel {
  name: string;
  provider: string;
}
export function usageNumber(value: number | null, text: UsageText = currentText()): string {
  return value === null ? text.t("usage.unavailable") : text.format.number(value);
}
export function usageCompact(value: number | null, text: UsageText = currentText()): string {
  return value === null
    ? text.t("usage.unavailable")
    : text.format.number(value, { notation: "compact", maximumFractionDigits: 2 });
}
export function usageCost(value: number | null, text: UsageText = currentText()): string {
  if (value !== null && value > 0 && value < 1e-12)
    return `<${text.format.currencyUsd(1e-12, { minimumFractionDigits: 2, maximumFractionDigits: 12 })}`;
  return value === null
    ? text.t("usage.noCostEstimate")
    : text.format.currencyUsd(value, {
        minimumFractionDigits: 2,
        maximumFractionDigits: value > 0 && value < 0.01 ? Math.min(12, -Math.floor(Math.log10(value)) + 1) : 2,
      });
}
export function usageAxisCost(value: number, top: number, text: UsageText = currentText()): string {
  if (Math.abs(value) >= 1000) return text.format.currencyUsd(value, { notation: "compact", maximumFractionDigits: 1 });
  const step = Math.abs(top) / 4;
  const digits = step > 0 && step < 1 ? Math.min(12, Math.max(2, Math.ceil(-Math.log10(step)) + 1)) : 2;
  return text.format.currencyUsd(value, { minimumFractionDigits: 2, maximumFractionDigits: digits });
}
export function usageExactCost(value: number | null, text: UsageText = currentText()): string {
  return value === null
    ? text.t("usage.noCostEstimate")
    : text.t("usage.exactCost", { amount: text.format.number(value, { maximumFractionDigits: 12 }) });
}
export function usageProviderName(provider: string): string {
  if (provider === OTHER_PROVIDERS_KEY) return currentText().t("usage.provider.hiddenOrOff");
  return isAgentProvider(provider) ? agentProviderName(provider) : provider;
}
export type UsageBucket = "day" | "week" | "month";
export function usageBucket(days: number): UsageBucket {
  if (days <= 45) return "day";
  return days <= 120 ? "week" : "month";
}
