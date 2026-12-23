import type {
  BillingApiCredit,
  BillingApiProvider,
  BillingKeyProvider,
  BillingOverview,
  BillingReportState,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { BillingReadDate, BillingRetryButton, BillingSection } from "./BillingNotes";
import { BILLING_PROVIDER_MARKS, billingDate, billingServiceLabels } from "./billing-format";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageCost } from "./usage-format";

const REPORT_NOTES = {
  "no-report": "billing.credits.noReport",
  "no-key": "billing.credits.noKey",
  "no-data": "billing.credits.noData",
  refused: "billing.credits.refused",
  failed: "billing.credits.failed",
  unread: "billing.state.unread",
} as const satisfies Record<Exclude<BillingReportState, "ready">, AppTextKey>;

export interface BillingKeyTarget {
  provider: BillingKeyProvider;
  saved: boolean;
}

function keyProvider(provider: BillingApiProvider): BillingKeyProvider | null {
  return provider === "gemini-api" ? null : provider;
}

function BillingCreditRow(props: {
  credit: BillingApiCredit;
  today: string;
  refreshing: boolean;
  onBalance: () => void;
  onKey: (target: BillingKeyTarget) => void;
  onRefresh: () => void;
}) {
  const text = useText();
  const { t } = text;
  const service = () => t(billingServiceLabels[props.credit.provider]);
  const note = (): AppTextKey | null => {
    const report = props.credit.report;
    return report === "ready" || (report === "unread" && props.refreshing) ? null : REPORT_NOTES[report];
  };
  const leftFrom = () => {
    if (props.credit.leftSource === null || props.credit.leftReadOn === null) return null;
    if (props.credit.leftSource === "calculated")
      return props.credit.leftReadOn >= props.today
        ? t("billing.credits.calculated")
        : t("billing.credits.calculatedOn", { date: billingDate(props.credit.leftReadOn, text) });
    return t(props.credit.leftFollowsUse ? "billing.credits.typedLessUse" : "billing.credits.typed", {
      date: billingDate(props.credit.leftReadOn, text),
    });
  };
  const bought = () => {
    const { boughtUsd, paidUsd } = props.credit;
    if (boughtUsd !== null) return t("billing.credits.bought", { amount: usageCost(boughtUsd, text) });
    return paidUsd === null
      ? t("billing.credits.boughtUnknown")
      : t("billing.credits.paid", { amount: usageCost(paidUsd, text) });
  };
  const saved = () => props.credit.report !== "no-key";
  return (
    <li class="billing-row">
      <UsageProviderMark provider={BILLING_PROVIDER_MARKS[props.credit.provider]} />
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{service()}</strong>
        </p>
        <p class="billing-row-line">
          {t("billing.credits.boughtUsed", {
            bought: bought(),
            used:
              props.credit.usedUsd === null
                ? t("billing.credits.usedUnknown")
                : t("billing.credits.used", { amount: usageCost(props.credit.usedUsd, text) }),
          })}
        </p>
        <Show when={props.credit.localMonthUsd}>
          {(use) => (
            <p class="billing-row-line">
              {t(props.credit.localMonthPartial ? "billing.credits.localAtLeast" : "billing.credits.local", {
                amount: usageCost(use(), text),
              })}
            </p>
          )}
        </Show>
        <Show when={leftFrom()}>{(line) => <p class="billing-row-line">{line()}</p>}</Show>
        <BillingReadDate readAt={props.credit.readAt} today={props.today} />
        <Show when={note()}>
          {(key) => (
            <p class="billing-row-line">
              <span>{t(key())}</span>
              <Show when={props.credit.report === "failed"}>
                <BillingRetryButton service={service()} refreshing={props.refreshing} onRefresh={props.onRefresh} />
              </Show>
            </p>
          )}
        </Show>
      </div>
      <span class="billing-row-side">
        <span class="billing-row-amount billing-credit-left">
          <Show when={props.credit.leftUsd !== null} fallback={t("billing.credits.leftUnknown")}>
            <strong>{t("billing.credits.left", { amount: usageCost(props.credit.leftUsd, text) })}</strong>
          </Show>
        </span>
        <span class="billing-row-actions billing-credit-actions">
          <Show when={keyProvider(props.credit.provider)}>
            {(provider) => (
              <Button
                variant={saved() ? "ghost" : "outline"}
                size="sm"
                type="button"
                aria-label={t(saved() ? "billing.credits.changeKeyOf" : "billing.credits.connectOf", {
                  service: service(),
                })}
                onClick={() => props.onKey({ provider: provider(), saved: saved() })}
              >
                {t(saved() ? "billing.credits.changeKey" : "billing.credits.connect")}
              </Button>
            )}
          </Show>
          <Button
            variant="outline"
            size="sm"
            type="button"
            aria-label={t("billing.credits.setBalanceOf", { service: service() })}
            onClick={() => props.onBalance()}
          >
            {t("billing.credits.setBalance")}
          </Button>
        </span>
      </span>
    </li>
  );
}

export function BillingCredits(props: {
  overview: BillingOverview;
  refreshing: boolean;
  onBalance: (credit: BillingApiCredit) => void;
  onKey: (target: BillingKeyTarget) => void;
  onRefresh: () => void;
}) {
  const { t } = useText();
  return (
    <BillingSection title={t("billing.credits.title")}>
      <ul class="billing-rows">
        <For each={props.overview.credits} keyed={(credit) => credit.provider}>
          {(credit) => (
            <BillingCreditRow
              credit={credit()}
              today={props.overview.today}
              refreshing={props.refreshing}
              onBalance={() => props.onBalance(credit())}
              onKey={props.onKey}
              onRefresh={props.onRefresh}
            />
          )}
        </For>
      </ul>
    </BillingSection>
  );
}
