import type {
  BillingLifeState,
  BillingOverview,
  BillingPlan,
  BillingPlanChange,
  BillingWarning,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Info, TriangleAlert } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { For, Match, Show, Switch } from "solid-js";
import { type TextValue, useText } from "../../text";
import { type BillingLinks, billingDate, billingServiceLabels, MARION_LIFE_URL } from "./billing-format";
import { usageCost } from "./usage-format";

function BillingFigure(props: { label: string; value: string; children?: JSX.Element }) {
  return (
    <div class="usage-hero-figure billing-total">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
      {props.children}
    </div>
  );
}

function billingPaidKnown(overview: BillingOverview): boolean {
  return overview.totals.allUsd !== null;
}

function nextPayments(overview: BillingOverview): { day: string; plans: BillingPlan[] } | null {
  const plans = overview.plans.filter(
    (plan) => plan.renews && plan.nextDate !== null && plan.nextDate >= overview.today && plan.priceUsd !== 0,
  );
  const day = plans.flatMap((plan) => plan.nextDate ?? []).sort()[0];
  return day === undefined ? null : { day, plans: plans.filter((plan) => plan.nextDate === day) };
}

function BillingNext(props: { overview: BillingOverview }) {
  const text = useText();
  const { t } = text;
  const none = () =>
    t(
      props.overview.plans.some((plan) => plan.renews && plan.nextDate === null)
        ? "billing.total.nextUnknown"
        : "billing.total.none",
    );
  return (
    <Show
      when={nextPayments(props.overview)}
      fallback={<BillingFigure label={t("billing.total.next")} value={none()} />}
    >
      {(next) => (
        <BillingFigure label={t("billing.total.next")} value={billingDate(next().day, text)}>
          <For each={next().plans} keyed={(plan) => plan.provider}>
            {(plan) => (
              <small>
                <span>{t(billingServiceLabels[plan().provider])}</span>
                <Show when={plan().priceUsd}>{(price) => <span>{usageCost(price(), text)}</span>}</Show>
              </small>
            )}
          </For>
        </BillingFigure>
      )}
    </Show>
  );
}

function BillingPlanValue(props: { overview: BillingOverview; refreshing: boolean }) {
  const text = useText();
  const { t } = text;
  const unknown = (): AppTextKey => {
    if (props.refreshing && props.overview.valueState === "unread") return "billing.reading";
    return props.overview.valueState === "not-allowed" ? "billing.value.notAllowed" : "billing.value.unknown";
  };
  return (
    <p class="usage-hero-quiet">
      <Show when={props.overview.monthPlanValueUsd !== null} fallback={t(unknown())}>
        <span>
          {t(props.overview.monthValuePartial ? "billing.value.monthAtLeast" : "billing.value.month", {
            value: usageCost(props.overview.monthPlanValueUsd, text),
          })}
          <Show when={props.overview.valueMissing.length > 0}>
            {" "}
            {t("billing.value.missing", {
              services: text.format.list(
                props.overview.valueMissing.map((provider) => t(billingServiceLabels[provider])),
              ),
            })}
          </Show>
        </span>
      </Show>
    </p>
  );
}

const LIFE_START = {
  "not-set-up": "billing.life.notSetUp",
  "needs-update": "billing.life.needsUpdate",
  ready: "billing.life.empty",
  refused: "billing.life.refused",
  failed: "billing.life.failed",
  unread: "billing.state.unread",
} as const satisfies Record<BillingLifeState, AppTextKey>;

export function BillingLifeButton(props: {
  overview: BillingOverview;
  links: BillingLinks;
  variant?: "outline" | undefined;
}) {
  const { t } = useText();
  const action = (): { label: AppTextKey; run: () => void } | null => {
    const { state } = props.overview.life;
    const settings = props.links.openLifeSettings;
    if (state === "not-set-up" || state === "refused")
      return settings
        ? { label: state === "refused" ? "billing.life.fix" : "billing.life.connect", run: settings }
        : null;
    return { label: "billing.life.open", run: () => props.links.openUrl(MARION_LIFE_URL) };
  };
  return (
    <Show when={action()}>
      {(open) => (
        <Button variant={props.variant} size="sm" type="button" onClick={() => open().run()}>
          {t(open().label)}
        </Button>
      )}
    </Show>
  );
}

export function BillingTotals(props: { overview: BillingOverview; refreshing: boolean; links: BillingLinks }) {
  const text = useText();
  const { t } = text;
  const totals = () => props.overview.totals;
  const paid = (amount: number | null) => (amount === null ? t("usage.noValue") : usageCost(amount, text));
  const receiptsNote = (): AppTextKey | null => {
    if (props.overview.receipts.state === "refused") return "billing.receipts.refused";
    if (props.overview.receipts.inboxOnly) return "billing.receipts.inboxOnly";
    return props.overview.receipts.missed ? "billing.receipts.missed" : null;
  };
  const lifeNote = (): AppTextKey | null => {
    const { state } = props.overview.life;
    if (billingPaidKnown(props.overview) || (state === "unread" && props.refreshing)) return null;
    return LIFE_START[state];
  };
  return (
    <section class="usage-hero" aria-label={t("billing.total.label")}>
      <div class="usage-hero-figures billing-totals">
        <BillingFigure label={t("billing.total.month")} value={paid(totals().monthUsd)} />
        <BillingFigure label={t("billing.total.year")} value={paid(totals().yearUsd)} />
        <BillingFigure label={t("billing.total.all")} value={paid(totals().allUsd)}>
          <Show when={totals().since}>
            {(since) => <small>{t("billing.total.since", { date: billingDate(since(), text) })}</small>}
          </Show>
        </BillingFigure>
        <BillingFigure
          label={t("billing.total.credits")}
          value={totals().creditLeftUsd === null ? t("usage.noValue") : usageCost(totals().creditLeftUsd, text)}
        >
          <Show when={totals().creditMissing.length > 0}>
            <small>
              {t("billing.total.creditMissing", {
                services: text.format.list(totals().creditMissing.map((provider) => t(billingServiceLabels[provider]))),
              })}
            </small>
          </Show>
        </BillingFigure>
        <BillingNext overview={props.overview} />
      </div>
      <Show when={receiptsNote()}>
        {(note) => (
          <p class="billing-start">
            <span>{t(note())}</span>
            <Show when={props.links.openGmail}>
              {(open) => (
                <Button size="sm" type="button" onClick={() => open()()}>
                  {t(props.overview.receipts.state === "refused" ? "billing.receipts.fix" : "billing.receipts.open")}
                </Button>
              )}
            </Show>
          </p>
        )}
      </Show>
      <Show when={lifeNote()}>
        {(note) => (
          <p class="billing-start">
            <span>{t(note())}</span>
            <BillingLifeButton overview={props.overview} links={props.links} />
          </p>
        )}
      </Show>
      <BillingPlanValue overview={props.overview} refreshing={props.refreshing} />
    </section>
  );
}

function changeText(change: BillingPlanChange, text: Pick<TextValue, "t" | "format">): string {
  const { t } = text;
  const service = t(billingServiceLabels[change.provider]);
  const date = billingDate(change.date, text);
  const { from, to } = change;
  const own = (plan: string) => (change.provider === "google" ? plan.replace(/^AI /u, "") : plan);
  switch (change.change) {
    case "started":
      return to === null
        ? t("billing.warning.started", { service, date })
        : t("billing.warning.startedPlan", { service, plan: own(to), date });
    case "cancelled":
      return from === null
        ? t("billing.warning.cancelled", { service, date })
        : t("billing.warning.cancelledPlan", { service, plan: own(from), date });
    case "plan":
      if (to === null) return t("billing.warning.plan", { service, date });
      return from === null
        ? t("billing.warning.planTo", { service, to, date })
        : t("billing.warning.planFromTo", { service, from, to, date });
    case "price":
      if (to === null) return t("billing.warning.price", { service, date });
      return from === null
        ? t("billing.warning.priceTo", { service, to, date })
        : t("billing.warning.priceFromTo", { service, from, to, date });
  }
}

function warningText(warning: BillingWarning, text: Pick<TextValue, "t" | "format">): string {
  const { t } = text;
  const service = t(billingServiceLabels[warning.provider]);
  switch (warning.kind) {
    case "low-credit":
      return t("billing.warning.lowCredit", { service, amount: usageCost(warning.leftUsd, text) });
    case "renews-soon":
      return warning.amountUsd === null
        ? t("billing.warning.renews", { service, date: billingDate(warning.date, text) })
        : t("billing.warning.renewsFor", {
            service,
            date: billingDate(warning.date, text),
            amount: usageCost(warning.amountUsd, text),
          });
    case "ends-soon":
      return t("billing.warning.ends", { service, date: billingDate(warning.date, text) });
    case "no-receipt":
      return t("billing.warning.noReceipt", { service, date: billingDate(warning.date, text) });
    case "price-check": {
      const { plan, date } = warning;
      const amount = usageCost(warning.priceUsd, text);
      return date === null
        ? t("billing.warning.priceCheck", { service, plan, amount })
        : t("billing.warning.priceCheckSince", { service, plan, amount, date: billingDate(date, text) });
    }
    case "not-counted":
      return warning.amountUsd === null
        ? t("billing.warning.notCounted", { name: warning.name })
        : t("billing.warning.notCountedAmount", {
            name: warning.name,
            amount: usageCost(warning.amountUsd, text),
          });
    case "changed":
      return changeText(warning, text);
  }
}

function missingName(
  warning: Extract<BillingWarning, { kind: "price-check" | "not-counted" }>,
  { t }: Pick<TextValue, "t">,
): string {
  return warning.kind === "not-counted" ? warning.name : `${t(billingServiceLabels[warning.provider])} ${warning.plan}`;
}

export function BillingWarnings(props: { warnings: BillingWarning[]; onAdd: (warning: BillingWarning) => void }) {
  const text = useText();
  const { t } = text;
  return (
    <Show when={props.warnings.length > 0}>
      <section aria-label={t("billing.warning.title")}>
        <ul class="billing-warnings">
          <For each={props.warnings}>
            {(warning) => (
              <li>
                <Switch fallback={<TriangleAlert aria-hidden="true" />}>
                  <Match when={warning.kind === "changed" || warning.kind === "renews-soon"}>
                    <Info aria-hidden="true" />
                  </Match>
                </Switch>
                <span>{warningText(warning, text)}</span>
                <Show when={warning.kind === "price-check" || warning.kind === "not-counted" ? warning : undefined}>
                  {(missing) => (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      aria-label={t("billing.warning.addOf", { name: missingName(missing(), text) })}
                      onClick={() => props.onAdd(missing())}
                    >
                      {t("billing.payments.add")}
                    </Button>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}
