import type { BillingOverview, BillingPlan } from "@marion/contracts/ipc";
import { Badge, Button } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { BillingSection, BillingStateNote } from "./BillingNotes";
import { BILLING_PROVIDER_MARKS, billingDate, billingServiceLabels } from "./billing-format";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageCost } from "./usage-format";

function BillingPlanRow(props: {
  plan: BillingPlan;
  today: string;
  refreshing: boolean;
  onEdit: () => void;
  onRefresh: () => void;
  onSignIn: (() => void) | undefined;
}) {
  const text = useText();
  const { t } = text;
  const service = () => t(billingServiceLabels[props.plan.provider]);
  const dateLine = () => {
    const next = props.plan.nextDate;
    if (next === null) return t("billing.plans.noDate");
    const date = billingDate(next, text);
    const past = next < props.today;
    if (props.plan.renews) return t(past ? "billing.plans.renewalDue" : "billing.plans.renews", { date });
    return t(past ? "billing.plans.ended" : "billing.plans.ends", { date });
  };
  const source = () => {
    switch (props.plan.dateSource) {
      case "receipt":
        return t("billing.source.receipt");
      case "provider":
        return t("billing.source.provider", { service: service() });
      case "user":
        return t("billing.source.user");
      case "life":
        return t("billing.source.life");
      case null:
        return null;
    }
  };
  const oldDate = () => {
    const day = props.plan.dateReadOn;
    return day !== null && day < props.today ? day : null;
  };
  return (
    <li class="billing-row">
      <UsageProviderMark provider={BILLING_PROVIDER_MARKS[props.plan.provider]} />
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{service()}</strong>
          <span>{props.plan.name ?? t("billing.plans.unknown")}</span>
        </p>
        <Show when={props.plan.lastPaidUsd !== null && props.plan.lastPaidDate !== null}>
          <p class="billing-row-line">
            {t("billing.plans.paid", {
              amount: usageCost(props.plan.lastPaidUsd, text),
              date: billingDate(props.plan.lastPaidDate ?? props.today, text),
            })}
          </p>
        </Show>
        <p class="billing-row-line" data-warning={props.plan.renews || props.plan.nextDate === null ? undefined : ""}>
          <span>{dateLine()}</span>
          <Show when={source()}>{(label) => <Badge variant="outline">{label()}</Badge>}</Show>
          <Show when={oldDate()}>
            {(day) => <span>{t("billing.state.readOn", { date: billingDate(day(), text) })}</span>}
          </Show>
        </p>
        <Show when={props.plan.periodValueUsd !== null && props.plan.periodValueSince !== null}>
          <p class="billing-row-line">
            {t(props.plan.periodValuePartial ? "billing.plans.valueAtLeast" : "billing.plans.value", {
              value: usageCost(props.plan.periodValueUsd, text),
              date: billingDate(props.plan.periodValueSince ?? props.today, text),
            })}
          </p>
        </Show>
        <BillingStateNote
          state={props.plan.state}
          service={service()}
          refreshing={props.refreshing}
          onRefresh={props.onRefresh}
          onSignIn={props.onSignIn}
        />
      </div>
      <span class="billing-row-side">
        <Show when={props.plan.priceUsd !== null}>
          <span class="billing-row-amount">
            {t(props.plan.interval === "year" ? "billing.plans.priceYear" : "billing.plans.priceMonth", {
              price: usageCost(props.plan.priceUsd, text),
            })}
          </span>
        </Show>
        <Button
          variant={props.plan.name === null ? "outline" : "ghost"}
          size="sm"
          type="button"
          aria-label={t("billing.plans.editOf", { service: service() })}
          onClick={() => props.onEdit()}
        >
          {t("common.edit")}
        </Button>
      </span>
    </li>
  );
}

export function BillingPlans(props: {
  overview: BillingOverview;
  refreshing: boolean;
  onEdit: (plan: BillingPlan) => void;
  onRefresh: () => void;
  onSignIn: (() => void) | undefined;
}) {
  const { t } = useText();
  return (
    <BillingSection title={t("billing.plans.title")}>
      <ul class="billing-rows">
        <For each={props.overview.plans} keyed={(plan) => plan.provider}>
          {(plan) => (
            <BillingPlanRow
              plan={plan()}
              today={props.overview.today}
              refreshing={props.refreshing}
              onEdit={() => props.onEdit(plan())}
              onRefresh={props.onRefresh}
              onSignIn={props.onSignIn}
            />
          )}
        </For>
      </ul>
    </BillingSection>
  );
}
