import { ProviderLogo } from "@marion/brand";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { Gauge } from "../../index";
import { useText } from "../../text";
import { formatUsageRefreshedAt } from "../account/AccountUsageDetails";
import {
  type AccountUsageProviderRow,
  type AccountUsageWindowRow,
  accountUsageRowKey,
  accountUsageRowLabel,
  formatUsageResetIn,
} from "../account/account-usage-view";
import { UsageRefreshButton } from "./UsageRefreshButton";
import "./plan-limits-breakdown.css";

const RESET_CLOCK_MS = 30_000;

export interface PlanLimitsBreakdownProps {
  rows: readonly AccountUsageProviderRow[];
  loading?: boolean | undefined;
  error?: string | null | undefined;
  lastRefreshedAt?: number | null | undefined;
  onRefresh?: (() => void) | undefined;
}

export function planLimitUsedPercent(remainingPercent: number): number {
  if (!Number.isFinite(remainingPercent)) return 0;
  return Math.max(0, Math.min(100, Math.round((100 - remainingPercent) * 10) / 10));
}

export function visiblePlanLimitRows(rows: readonly AccountUsageProviderRow[]): AccountUsageProviderRow[] {
  return rows.filter((row) => row.reportsUsage && (row.windows.length > 0 || row.readFailed));
}

function WindowMeter(props: { window: AccountUsageWindowRow; now: number }) {
  const text = useText();
  const { t, format } = text;
  const remaining = () => Math.max(0, Math.min(100, props.window.remainingPercent));
  const used = () => planLimitUsedPercent(remaining());
  const leftLabel = () => format.percent(remaining() / 100, { maximumFractionDigits: 0 });
  const usedLabel = () => format.percent(used() / 100, { maximumFractionDigits: 0 });
  const resetText = () => {
    const relative = formatUsageResetIn(props.window.resetsAt, props.now, text);
    if (relative) return t("usage.planLimits.resetsIn", { when: relative });
    if (props.window.resetsAtLabel) return t("usage.planLimits.resetsIn", { when: props.window.resetsAtLabel });
    return null;
  };
  const footText = () => {
    const parts = [props.window.group?.name, resetText()].filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join(" · ") : null;
  };
  return (
    <div class="plan-limits-window" data-tone={props.window.tone}>
      <div class="plan-limits-window-head">
        <span class="plan-limits-window-label">{props.window.group?.window ?? props.window.label}</span>
        <span class="plan-limits-window-values">
          <strong>{t("usage.planLimits.used", { percent: usedLabel() })}</strong>
        </span>
      </div>
      <div
        class="plan-limits-bar"
        role="progressbar"
        aria-label={props.window.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used())}
        aria-valuetext={t("usage.planLimits.used", { percent: usedLabel() })}
      >
        <span class="plan-limits-bar-fill" style={{ "--plan-limits-used": String(used() / 100) }} />
      </div>
      <div class="plan-limits-window-foot">
        <span class="plan-limits-window-reset">{footText()}</span>
        <span class="plan-limits-window-left">{t("usage.planLimits.left", { percent: leftLabel() })}</span>
      </div>
    </div>
  );
}

export function PlanLimitsBreakdown(props: PlanLimitsBreakdownProps) {
  const text = useText();
  const { t, format } = text;
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), RESET_CLOCK_MS);
  onCleanup(() => window.clearInterval(clock));
  const visibleRows = () => visiblePlanLimitRows(props.rows);
  const refreshedLabel = () => formatUsageRefreshedAt(props.lastRefreshedAt, now(), text);
  return (
    <section class="plan-limits-breakdown" aria-label={t("usage.planLimits.title")}>
      <div class="plan-limits-header">
        <div class="plan-limits-heading">
          <Gauge aria-hidden="true" />
          <div>
            <h3>{t("usage.planLimits.title")}</h3>
            <p class="plan-limits-subtitle">{refreshedLabel() ?? t("usage.planLimits.subtitle")}</p>
          </div>
        </div>
        <Show when={props.onRefresh}>
          {(onRefresh) => (
            <UsageRefreshButton
              labelShown
              label={t("usage.panel.refresh")}
              busy={props.loading === true}
              onClick={() => onRefresh()()}
            />
          )}
        </Show>
      </div>
      <Show when={props.error}>{(message) => <p class="plan-limits-error">{message()}</p>}</Show>
      <Show
        when={visibleRows().length > 0}
        fallback={
          <p class="plan-limits-empty" role="status">
            {props.loading ? t("account.usage.loading") : t("usage.planLimits.noData")}
          </p>
        }
      >
        <div class="plan-limits-grid" data-count={visibleRows().length}>
          <For each={visibleRows()} keyed={accountUsageRowKey}>
            {(row) => (
              <article class="plan-limits-card" data-tone={row().tone} aria-label={accountUsageRowLabel(row(), text)}>
                <header class="plan-limits-card-head">
                  <div class="plan-limits-card-provider">
                    <ProviderLogo provider={row().provider} class="plan-limits-provider-logo" />
                    <strong>{row().name}</strong>
                  </div>
                  <Show when={row().remainingPercent !== null}>
                    <span class="plan-limits-card-summary" data-tone={row().tone}>
                      {t("usage.planLimits.left", {
                        percent: format.percent(Math.max(0, Math.min(100, row().remainingPercent ?? 0)) / 100, {
                          maximumFractionDigits: 0,
                        }),
                      })}
                    </span>
                  </Show>
                </header>
                <Show
                  when={row().windows.length > 0}
                  fallback={<p class="plan-limits-card-empty">{t("usage.planLimits.unavailable")}</p>}
                >
                  <div class="plan-limits-windows">
                    <For each={row().windows} keyed={(window) => window.label}>
                      {(window) => <WindowMeter window={window()} now={now()} />}
                    </For>
                  </div>
                </Show>
              </article>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}
