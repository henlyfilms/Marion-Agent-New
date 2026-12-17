import { ProviderLogo } from "@marion/brand";
import { agentProviderName } from "@marion/contracts/ipc";
import { Button } from "@marion/ui";
import { For, Show } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { useText } from "../../text";
import type { AccountUsageProviderRow } from "../account/account-usage-view";
import { providerSeriesColor } from "./provider-series-color";
import { UsagePaceIcon } from "./UsageLimitsPooled";
import { usageLimitBinding, usageLimitPools } from "./usage-limit-pools";

export function UsageQuotaStrip(props: { rows: readonly AccountUsageProviderRow[]; now: number; onOpen: () => void }) {
  const { t, format } = useText();
  const pills = () =>
    usageLimitPools({ rows: props.rows, accountName: (row) => row.name, credits: () => 0, now: props.now }).flatMap(
      (pool) => {
        const binding = usageLimitBinding(pool);
        return binding ? [{ provider: pool.provider, window: binding }] : [];
      },
    );
  return (
    <Show when={pills().length > 0}>
      <ScrollEdges axis="x" viewClass="usage-quota-strip" label={t("usage.quota.label")}>
        <For each={pills()}>
          {(pill) => (
            <Button
              variant="ghost"
              type="button"
              class="usage-quota-pill"
              style={{
                "--usage-limit-color": providerSeriesColor(pill.provider),
                "--usage-limit-left": `${pill.window.pool.remainingPercent}%`,
                "--usage-limit-pace": `${pill.window.pool.paceRemainingPercent ?? 0}%`,
              }}
              aria-label={t("usage.quota.pill", {
                name: agentProviderName(pill.provider),
                percent: format.percent(pill.window.pool.remainingPercent / 100),
                window: pill.window.label,
              })}
              onClick={() => props.onOpen()}
            >
              <ProviderLogo provider={pill.provider} class="usage-quota-logo" />
              <span class="usage-quota-name">{agentProviderName(pill.provider)}</span>
              <span class="usage-quota-window">{pill.window.label}</span>
              <span class="usage-quota-track" aria-hidden="true">
                <span class="usage-quota-fill" />
                <Show when={pill.window.pool.paceRemainingPercent !== null}>
                  <span class="usage-quota-tick" />
                </Show>
              </span>
              <strong class="usage-quota-percent">{format.percent(pill.window.pool.remainingPercent / 100)}</strong>
              <Show when={pill.window.pool.pace}>{(pace) => <UsagePaceIcon pace={pace()} />}</Show>
            </Button>
          )}
        </For>
      </ScrollEdges>
    </Show>
  );
}
