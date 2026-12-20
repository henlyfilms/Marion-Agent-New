import { ProviderLogo } from "@marion/brand";
import { type AgentProviderId, agentProviderName, type ProviderUsageResetOutcome } from "@marion/contracts/ipc";
import type { UsagePanelPace } from "@marion/contracts/usage-panel";
import { Button, Gauge, Popover, Ticket, TrendingDown, TrendingUp } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import type { AccountUsageProviderRow } from "../account/account-usage-view";
import { formatUsageReset, formatUsageResetIn } from "../account/account-usage-view";
import { ProviderUsageResetDialog, providerUsageResetNotice } from "../account/ProviderUsageResetDialog";
import { providerSeriesColor } from "./provider-series-color";
import {
  type UsageLimitAccount,
  type UsageLimitColumn,
  type UsageLimitPoolWindow,
  type UsageLimitProviderPool,
  type UsageLimitSegment,
  usageLimitPools,
} from "./usage-limit-pools";

const PACE_TEXT = {
  ahead: "usage.pace.ahead",
  on: "usage.pace.on",
  under: "usage.pace.under",
} as const;

export function UsagePaceIcon(props: { pace: UsagePanelPace }) {
  const { t } = useText();
  const icon = (): JSX.Element => {
    if (props.pace === "ahead") return <TrendingUp aria-hidden="true" />;
    if (props.pace === "under") return <TrendingDown aria-hidden="true" />;
    return <Gauge aria-hidden="true" />;
  };
  return (
    <span class="usage-pace" data-pace={props.pace} title={t(PACE_TEXT[props.pace])}>
      {icon()}
      <span class="sr-only">{t(PACE_TEXT[props.pace])}</span>
    </span>
  );
}

export interface UsageLimitsActions {
  credits: (provider: AgentProviderId, accountId: string | null) => number;
  reset: (provider: AgentProviderId, accountId: string | null) => Promise<ProviderUsageResetOutcome>;
}

function SegmentDetails(props: { segment: UsageLimitSegment; now: number; onReset: (() => void) | null }) {
  const text = useText();
  const { t, format } = text;
  const window = () => props.segment.window;
  const resetsIn = () => formatUsageResetIn(window().resetsAt, props.now, text);
  return (
    <div class="usage-limit-details">
      <strong>{props.segment.account.name}</strong>
      <dl>
        <div>
          <dt>{t("usage.limits.leftLabel")}</dt>
          <dd>{format.percent(props.segment.remainingPercent / 100)}</dd>
        </div>
        <Show when={formatUsageReset(window().resetsAt, text)}>
          {(at) => (
            <div>
              <dt>{t("usage.limits.resets")}</dt>
              <dd>
                {at()}
                <Show when={resetsIn()}>{(left) => <> · {left()}</>}</Show>
              </dd>
            </div>
          )}
        </Show>
        <Show when={props.segment.paceRemainingPercent !== null}>
          <div>
            <dt>{t("usage.limits.evenPace")}</dt>
            <dd>
              {t("usage.limits.evenPaceValue", {
                percent: format.percent((props.segment.paceRemainingPercent ?? 0) / 100),
              })}
            </dd>
          </div>
        </Show>
      </dl>
      <Show when={props.onReset}>
        {(reset) => (
          <div class="usage-limit-credit">
            <span>
              <Ticket aria-hidden="true" />
              {t("usage.limits.credits", { count: props.segment.account.credits })}
            </span>
            <Button variant="outline" size="xs" type="button" onClick={() => reset()()}>
              {t("usage.limits.useCredit")}
            </Button>
          </div>
        )}
      </Show>
    </div>
  );
}

function PoolSegment(props: {
  segment: UsageLimitSegment;
  index: number;
  named: boolean;
  color: string;
  now: number;
  onReset: ((account: UsageLimitAccount) => void) | null;
}) {
  const text = useText();
  const { t, format } = text;
  const [open, setOpen] = createSignal(false);
  const refillIn = () => formatUsageResetIn(props.segment.window.resetsAt, props.now, text);
  const credits = () => props.segment.account.credits;
  const canReset = () => props.onReset !== null && credits() > 0 && props.segment.remainingPercent < 100;
  return (
    <Popover.Root open={open()} onOpenChange={setOpen} placement="top" gutter={6}>
      <Popover.Trigger
        class="usage-limit-segment"
        style={{
          "grid-column": String(props.index),
          "--usage-limit-color": props.color,
          "--usage-limit-left": `${props.segment.remainingPercent}%`,
          "--usage-limit-pace": `${props.segment.paceRemainingPercent ?? 0}%`,
        }}
        aria-label={[
          t("usage.limits.segment", {
            name: props.segment.account.name,
            percent: format.percent(props.segment.remainingPercent / 100),
          }),
          refillIn(),
          credits() > 0 ? t("usage.limits.credits", { count: credits() }) : null,
        ]
          .filter(Boolean)
          .join(", ")}
      >
        <span class="usage-limit-fill" aria-hidden="true" />
        <Show when={props.segment.refills}>
          <span class="usage-limit-hatch" aria-hidden="true" />
        </Show>
        <Show when={props.segment.paceRemainingPercent !== null}>
          <span class="usage-limit-tick" aria-hidden="true" />
        </Show>
        <span class="usage-limit-label" aria-hidden="true">
          <Show when={props.named} fallback={<span class="usage-limit-index">{props.index}</span>}>
            <span class="usage-limit-name">{props.segment.account.name}</span>
            <strong>{format.percent(props.segment.remainingPercent / 100)}</strong>
          </Show>
          <Show when={refillIn() || credits() > 0}>
            <span class="usage-limit-meta">
              {refillIn() ?? ""}
              <Show when={credits() > 0}>
                <span class="usage-limit-ticket">
                  <Ticket aria-hidden="true" />
                  {format.number(credits())}
                </span>
              </Show>
            </span>
          </Show>
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="ui-popover-menu-surface usage-limit-popover">
          <Popover.Title class="sr-only">{props.segment.account.name}</Popover.Title>
          <SegmentDetails
            segment={props.segment}
            now={props.now}
            onReset={
              canReset()
                ? () => {
                    setOpen(false);
                    props.onReset?.(props.segment.account);
                  }
                : null
            }
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function limitSegment(column: UsageLimitColumn): UsageLimitSegment | null {
  return column.window === null ? null : column;
}

function PoolWindowCard(props: {
  window: UsageLimitPoolWindow;
  color: string;
  now: number;
  onReset: ((account: UsageLimitAccount) => void) | null;
}) {
  const text = useText();
  const { t, format } = text;
  const named = () => props.window.columns.length > 1;
  return (
    <div class="usage-limit-card">
      <div class="usage-limit-summary">
        <span class="usage-limit-window">{props.window.label}</span>
        <span class="usage-limit-headline">
          <strong>{format.percent(props.window.pool.remainingPercent / 100)}</strong>
          <span>{t("usage.limits.left")}</span>
          <Show when={props.window.pool.pace}>{(pace) => <UsagePaceIcon pace={pace()} />}</Show>
        </span>
        <Show when={named() ? props.window.nextRefill : null}>
          {(refill) => (
            <span class="usage-limit-refill">
              {t("usage.limits.refill", {
                percent: format.percent(refill().percent / 100),
                when: formatUsageResetIn(refill().atMs / 1_000, props.now, text) ?? "",
              })}
            </span>
          )}
        </Show>
      </div>
      <div class="usage-limit-bar" style={{ "--usage-limit-columns": String(props.window.columns.length) }}>
        <For each={props.window.columns}>
          {(column, index) => (
            <Show
              when={limitSegment(column)}
              fallback={
                <span class="usage-limit-segment usage-limit-missing" style={{ "grid-column": String(index() + 1) }} />
              }
            >
              {(segment) => (
                <PoolSegment
                  segment={segment()}
                  index={index() + 1}
                  named={named()}
                  color={props.color}
                  now={props.now}
                  onReset={props.onReset}
                />
              )}
            </Show>
          )}
        </For>
      </div>
    </div>
  );
}

export function UsageLimitsPooled(props: {
  rows: readonly AccountUsageProviderRow[];
  accountName: (row: AccountUsageProviderRow) => string;
  actions: UsageLimitsActions | null;
  now: number;
  loading: boolean;
}) {
  const { t } = useText();
  const [resetting, setResetting] = createSignal<UsageLimitAccount | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const pools = (): UsageLimitProviderPool[] =>
    usageLimitPools({
      rows: props.rows,
      accountName: props.accountName,
      credits: (provider, accountId) => props.actions?.credits(provider, accountId) ?? 0,
      now: props.now,
    });
  const onReset = () => (props.actions ? (account: UsageLimitAccount) => setResetting(account) : null);
  return (
    <div class="usage-limits">
      <Show when={pools().length > 0} fallback={<p class="usage-limits-empty">{t("usage.limits.empty")}</p>}>
        <For each={pools()}>
          {(pool) => (
            <section class="usage-limit-pool" aria-label={agentProviderName(pool.provider)}>
              <h3>
                <ProviderLogo provider={pool.provider} class="usage-limit-logo" />
                {agentProviderName(pool.provider)}
              </h3>
              <Show
                when={pool.windows.length > 0}
                fallback={<p class="usage-limits-empty">{t("usage.limits.readFailed")}</p>}
              >
                <For each={pool.windows}>
                  {(window) => (
                    <PoolWindowCard
                      window={window}
                      color={providerSeriesColor(pool.provider)}
                      now={props.now}
                      onReset={onReset()}
                    />
                  )}
                </For>
              </Show>
            </section>
          )}
        </For>
        <p class="usage-limits-note">{t("usage.limits.paceLine")}</p>
      </Show>
      <Show when={notice()}>
        {(message) => (
          <p class="usage-limits-notice" role="status">
            {message()}
          </p>
        )}
      </Show>
      <ProviderUsageResetDialog
        name={resetting()?.name ?? null}
        creditsLeft={resetting()?.credits ?? 0}
        onCancel={() => setResetting(null)}
        onConfirm={() => {
          const account = resetting();
          const actions = props.actions;
          if (!account || !actions) return undefined;
          return actions
            .reset(account.provider, account.accountId)
            .then((outcome) => {
              setNotice(providerUsageResetNotice(outcome, account.name, t));
            })
            .catch(() => {
              setNotice(t("provider.account.resetUsageFailed", { name: account.name }));
            })
            .finally(() => setResetting(null));
        }}
      />
    </div>
  );
}
