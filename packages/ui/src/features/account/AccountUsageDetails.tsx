import { ProviderLogo } from "@marion/brand";
import { usagePaceRemainingPercent } from "@marion/team-client/plan-limits";
import { Button, Gauge, RefreshCw } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { createScrollFades } from "../../components/createScrollFades";
import { useText } from "../../text";
import {
  type AccountUsageProviderRow,
  type AccountUsageWindowRow,
  accountUsageRowKey,
  accountUsageRowLabel,
  formatUsageResetIn,
} from "./account-usage-view";

const RESET_CLOCK_MS = 30_000;

export function formatUsageRefreshedAt(
  timestamp: number | null | undefined,
  now: number,
  text: Pick<ReturnType<typeof useText>, "t" | "format">,
): string | null {
  if (timestamp == null || !Number.isFinite(timestamp)) return null;
  if (Math.abs(now - timestamp) < 60_000) return text.t("usage.refreshedJustNow");
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
  return text.t("usage.refreshedAt", { time });
}

export function AccountUsageDetails(props: {
  rows: AccountUsageProviderRow[];
  loading: boolean;
  error: string | null;
  refreshActive: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  title: JSX.Element;
  lastRefreshedAt?: number | null | undefined;
}) {
  const text = useText();
  const { t } = text;
  const empty = () => !props.loading && props.rows.length === 0;
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), RESET_CLOCK_MS);
  onCleanup(() => window.clearInterval(clock));
  const refreshedLabel = () => formatUsageRefreshedAt(props.lastRefreshedAt, now(), text);
  const fades = createScrollFades();
  onCleanup(() => fades.stop());
  createEffect(
    () => props.rows.length,
    () => fades.remeasure(),
  );
  return (
    <>
      <header class="account-usage-popover-header">
        <div class="account-usage-popover-heading">
          <Gauge aria-hidden="true" />
          {props.title}
        </div>
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          class="account-usage-refresh"
          aria-label={
            props.refreshActive
              ? t("account.usage.refreshing")
              : props.error
                ? t("common.tryAgain")
                : t("account.usage.refresh")
          }
          title={t("account.usage.refreshTitle")}
          onClick={props.onRefresh}
          disabled={props.refreshDisabled}
        >
          <RefreshCw class={props.refreshActive ? "icon-spinning" : ""} aria-hidden="true" />
        </Button>
      </header>
      <Show when={props.loading && props.rows.length === 0}>
        <p class="account-usage-empty" role="status">
          {t("account.usage.loading")}
        </p>
      </Show>
      <Show when={empty()}>
        <p class="account-usage-empty" role="status">
          {t("account.usage.empty")}
        </p>
      </Show>
      <Show when={props.rows.length > 0}>
        <ul
          class={["account-usage-providers", fades.classes()]}
          aria-label={t("account.usage.providers")}
          ref={(element) => fades.bind(element)}
          onScroll={fades.measure}
        >
          <For each={props.rows} keyed={accountUsageRowKey}>
            {(row) => (
              <li class="account-usage-provider" aria-label={accountUsageRowLabel(row(), text, props.loading)}>
                <ProviderLogo provider={row().provider} class="account-usage-provider-logo" />
                <Show
                  when={row().windows.length > 0}
                  fallback={
                    <>
                      <span class="account-usage-provider-copy">
                        <strong class="account-usage-provider-name">{row().name}</strong>
                        <span class="account-usage-provider-meta">
                          {!row().reportsUsage
                            ? t("account.usage.providerNotReported")
                            : props.loading
                              ? t("account.usage.window.limit")
                              : row().readFailed
                                ? t("account.usage.readFailed")
                                : t("account.usage.notReported")}
                        </span>
                      </span>
                      <strong class="account-usage-provider-remaining">
                        {!row().reportsUsage
                          ? t("account.usage.value.notReported")
                          : props.loading
                            ? t("account.usage.value.loading")
                            : t("account.usage.value.unavailable")}
                      </strong>
                    </>
                  }
                >
                  <strong class="account-usage-provider-name">{row().name}</strong>
                  <AccountUsageWindowList windows={row().windows} now={now()} />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.error}>{(message) => <p class="account-usage-popover-error">{message()}</p>}</Show>
      <Show when={refreshedLabel()}>{(label) => <p class="account-usage-empty">{label()}</p>}</Show>
    </>
  );
}

export function AccountUsageWindowList(props: { windows: readonly AccountUsageWindowRow[]; now: number }) {
  const text = useText();
  const { t } = text;
  return (
    <span class="account-usage-windows">
      <For each={props.windows}>
        {(usageWindow, index) => (
          <>
            <Show
              when={
                usageWindow.group && props.windows[index() - 1]?.group?.name !== usageWindow.group.name
                  ? usageWindow.group.name
                  : undefined
              }
            >
              {(groupName) => <span class="account-usage-window-group">{groupName()}</span>}
            </Show>
            <span class="account-usage-window" data-usage-tone={usageWindow.tone}>
              <span class="account-usage-window-label" title={usageWindow.label}>
                {usageWindow.group?.window ?? usageWindow.label}
              </span>
              <span class="account-usage-window-bar" aria-hidden="true">
                <span class="account-usage-window-fill" style={{ "inline-size": `${usageWindow.remainingPercent}%` }} />
                <Show when={usagePaceRemainingPercent(usageWindow.durationMins, usageWindow.resetsAt, props.now)}>
                  {(pace) => <span class="account-usage-window-pace" style={{ "inset-inline-start": `${pace()}%` }} />}
                </Show>
              </span>
              <strong class="account-usage-window-remaining">
                {t("account.usage.window.remaining", {
                  percent: text.format.percent(usageWindow.remainingPercent / 100),
                })}
              </strong>
              <span
                class="account-usage-window-reset"
                title={
                  usageWindow.resetsAtLabel
                    ? t("account.usage.resetsAt", { time: usageWindow.resetsAtLabel })
                    : undefined
                }
              >
                <Show when={formatUsageResetIn(usageWindow.resetsAt, props.now, text)}>
                  {(when) => t("account.usage.resetsIn", { when: when() })}
                </Show>
              </span>
            </span>
          </>
        )}
      </For>
    </span>
  );
}
