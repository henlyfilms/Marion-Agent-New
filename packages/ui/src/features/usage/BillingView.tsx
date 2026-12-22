import type {
  BillingAddPaymentsInput,
  BillingOverview,
  BillingPayment,
  BillingPaymentInput,
  BillingPlan,
  BillingPlanInput,
  BillingReadState,
  BillingService,
  BillingSum,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Badge, Button, ClipboardPaste, ConfirmDialog, IconButton, Pencil, Plus, Trash2 } from "@marion/ui";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import { type TextValue, useText } from "../../text";
import {
  BillingPasteDialog,
  BillingPaymentDialog,
  type BillingPaymentDraft,
  BillingPlanDialog,
  billingDate,
  billingPaymentDraft,
  billingServiceLabels,
  ownBillingPayment,
} from "./BillingDialogs";
import { UsageProviderMark } from "./UsageProviderMark";
import { usageCost } from "./usage-format";

const FIRST_PAYMENTS = 12;
const PLAN_MARKS = { claude: "claude", chatgpt: "codex", google: "antigravity" } as const;

const STATE_NOTES = {
  unread: "billing.state.unread",
  "signed-out": "billing.state.signedOut",
  failed: "billing.state.failed",
  "not-set-up": "billing.state.notSetUp",
} as const satisfies Record<Exclude<BillingReadState, "ready">, AppTextKey>;

const PAYMENT_STATES = {
  confirmed: "billing.payments.confirmed",
  estimated: "billing.payments.estimated",
  unknown: "billing.payments.unknown",
} as const satisfies Record<BillingPayment["state"], AppTextKey>;

export interface BillingActions {
  savePlan: (input: BillingPlanInput) => Promise<void>;
  addPayments: (input: BillingAddPaymentsInput) => Promise<void>;
  editPayment: (input: BillingPaymentInput & { id: string; service: BillingService }) => Promise<void>;
  removePayment: (id: string) => Promise<void>;
}

function stateNote(state: BillingReadState, refreshing: boolean, text: Pick<TextValue, "t">): string | null {
  if (state === "ready" || (state === "unread" && refreshing)) return null;
  return text.t(STATE_NOTES[state]);
}

function currentDay(known: string): string {
  const day = localDay(new Date());
  return day > known ? day : known;
}

function localDay(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

function oldReadDate(readAt: string | null, today: string): string | null {
  const day = readAt === null ? today : localDay(new Date(readAt));
  return day < today ? day : null;
}

function BillingTotal(props: { label: string; sum: BillingSum }) {
  const text = useText();
  const { t } = text;
  return (
    <div class="usage-hero-figure billing-total">
      <span>{props.label}</span>
      <strong>{usageCost(props.sum.confirmedUsd + props.sum.estimatedUsd, text)}</strong>
      <small>
        <Show when={props.sum.confirmedUsd !== 0}>
          <span>{t("billing.total.confirmed", { amount: usageCost(props.sum.confirmedUsd, text) })}</span>
        </Show>
        <Show when={props.sum.estimatedUsd > 0}>
          <span>{t("billing.total.estimated", { amount: usageCost(props.sum.estimatedUsd, text) })}</span>
        </Show>
        <Show when={props.sum.unknownPayments > 0}>
          <span>{t("billing.total.unknown", { count: props.sum.unknownPayments })}</span>
        </Show>
      </small>
    </div>
  );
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
  return (
    <div class="usage-hero-figure billing-total">
      <span>{t("billing.total.next")}</span>
      <Show when={nextPayments(props.overview)} fallback={<strong>{t("billing.total.none")}</strong>}>
        {(next) => (
          <>
            <strong>{billingDate(next().day, text)}</strong>
            <For each={next().plans} keyed={(plan) => plan.provider}>
              {(plan) => (
                <small>
                  <span>{t(billingServiceLabels[plan().provider])}</span>
                  <Show when={plan().priceUsd}>{(price) => <span>{usageCost(price(), text)}</span>}</Show>
                  <Show when={plan().dateSource === "estimated"}>
                    <span>{t("billing.source.estimated")}</span>
                  </Show>
                </small>
              )}
            </For>
          </>
        )}
      </Show>
    </div>
  );
}

function BillingPlanRow(props: { plan: BillingPlan; today: string; refreshing: boolean; onEdit: () => void }) {
  const text = useText();
  const { t } = text;
  const service = () => t(billingServiceLabels[props.plan.provider]);
  const price = () => {
    const amount = props.plan.priceUsd;
    if (amount === null) return t("billing.plans.noPrice");
    return t(props.plan.interval === "year" ? "billing.plans.priceYear" : "billing.plans.priceMonth", {
      price: usageCost(amount, text),
    });
  };
  const dateLine = () => {
    const next = props.plan.nextDate;
    if (next === null) return t("billing.plans.noDate");
    const date = billingDate(next, text);
    if (props.plan.renews) return t("billing.plans.renews", { date });
    return t(next < props.today ? "billing.plans.ended" : "billing.plans.ends", { date });
  };
  const source = () => {
    if (props.plan.dateSource === "provider") return t("billing.source.provider", { service: service() });
    if (props.plan.dateSource === "user") return t("billing.source.user");
    return props.plan.dateSource === "estimated" ? t("billing.source.estimated") : null;
  };
  return (
    <li class="billing-row">
      <UsageProviderMark provider={PLAN_MARKS[props.plan.provider]} />
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{service()}</strong>
          <span>{props.plan.name ?? t("billing.plans.unknown")}</span>
        </p>
        <p class="billing-row-line" data-warning={props.plan.renews || props.plan.nextDate === null ? undefined : ""}>
          <span>{dateLine()}</span>
          <Show when={source()}>{(label) => <Badge variant="outline">{label()}</Badge>}</Show>
        </p>
        <Show when={props.plan.periodValueUsd !== null && props.plan.periodStart !== null}>
          <p class="billing-row-line">
            {t(props.plan.periodValuePartial ? "billing.plans.valueAtLeast" : "billing.plans.value", {
              value: usageCost(props.plan.periodValueUsd, text),
              date: billingDate(props.plan.periodStart ?? props.today, text),
            })}
          </p>
        </Show>
        <Show when={stateNote(props.plan.state, props.refreshing, text)}>
          {(note) => <p class="billing-row-line">{note()}</p>}
        </Show>
      </div>
      <span class="billing-row-amount">{price()}</span>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={t("billing.plans.editOf", { service: service() })}
        onClick={() => props.onEdit()}
      >
        {t("billing.plans.edit")}
      </Button>
    </li>
  );
}

function BillingCloud(props: { overview: BillingOverview; refreshing: boolean }) {
  const text = useText();
  const { t, format } = text;
  const units = (value: number) => format.number(value, { maximumFractionDigits: 1 });
  const modal = () => props.overview.modal;
  const colab = () => props.overview.colab;
  return (
    <section class="billing-section" aria-label={t("billing.cloud.title")}>
      <h3>{t("billing.cloud.title")}</h3>
      <ul class="billing-rows">
        <li class="billing-row billing-cloud-row">
          <div class="billing-row-text">
            <p class="billing-row-title">
              <strong>{t("billing.service.modal")}</strong>
              <Show when={modal().usedUsd !== null}>
                <span>{t("billing.cloud.modalUsed", { used: usageCost(modal().usedUsd, text) })}</span>
              </Show>
            </p>
            <Show when={modal().usedUsd !== null}>
              <p class="billing-row-line">
                {t("billing.cloud.modalCovered", {
                  covered: usageCost(modal().coveredUsd, text),
                  billed: usageCost(modal().billedUsd, text),
                })}
              </p>
            </Show>
            <Show when={oldReadDate(modal().readAt, props.overview.today)}>
              {(day) => <p class="billing-row-line">{t("billing.cloud.readOn", { date: billingDate(day(), text) })}</p>}
            </Show>
            <Show when={stateNote(modal().state, props.refreshing, text)}>
              {(note) => <p class="billing-row-line">{note()}</p>}
            </Show>
          </div>
        </li>
        <li class="billing-row billing-cloud-row">
          <div class="billing-row-text">
            <p class="billing-row-title">
              <strong>{t("billing.service.colab")}</strong>
              <Show when={colab().balanceUnits !== null}>
                <span>{t("billing.cloud.colabUnits", { units: units(colab().monthUnits) })}</span>
              </Show>
            </p>
            <Show when={colab().balanceUnits !== null}>
              <p class="billing-row-line">
                {t("billing.cloud.colabValue", {
                  balance: units(colab().balanceUnits ?? 0),
                  value: usageCost(colab().monthListUsd, text),
                })}
              </p>
            </Show>
            <Show when={oldReadDate(colab().readAt, props.overview.today)}>
              {(day) => <p class="billing-row-line">{t("billing.cloud.readOn", { date: billingDate(day(), text) })}</p>}
            </Show>
            <Show when={(colab().unitsPerHour ?? 0) > 0}>
              <p class="billing-row-line">
                {t("billing.cloud.colabRunning", { rate: units(colab().unitsPerHour ?? 0) })}
              </p>
            </Show>
            <Show when={stateNote(colab().state, props.refreshing, text)}>
              {(note) => <p class="billing-row-line">{note()}</p>}
            </Show>
          </div>
        </li>
      </ul>
    </section>
  );
}

function BillingMonths(props: { overview: BillingOverview }) {
  const text = useText();
  const { t, format } = text;
  const money = (value: number | null) => (value === null ? t("usage.noValue") : usageCost(value, text));
  return (
    <section class="billing-section" aria-label={t("billing.months.title")}>
      <h3>{t("billing.months.title")}</h3>
      <div class="agent-usage-table billing-months">
        <table>
          <thead>
            <tr>
              <th scope="col">{t("billing.months.month")}</th>
              <th scope="col">{t("billing.months.confirmed")}</th>
              <th scope="col">{t("billing.months.estimated")}</th>
              <th scope="col">{t("billing.months.modal")}</th>
              <th scope="col">{t("billing.months.colab")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.overview.months}>
              {(month) => (
                <tr>
                  <th scope="row">
                    {format.date(new Date(`${month.month}-15T12:00:00`), { month: "short", year: "numeric" })}
                    <Show when={month.unknownPayments > 0}>
                      <small>{t("billing.total.unknown", { count: month.unknownPayments })}</small>
                    </Show>
                  </th>
                  <td>{money(month.confirmedUsd)}</td>
                  <td>{money(month.estimatedUsd)}</td>
                  <td>{money(month.modalUsedUsd)}</td>
                  <td>
                    {month.colabUnits === null
                      ? t("usage.noValue")
                      : format.number(month.colabUnits, { maximumFractionDigits: 1 })}
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </section>
  );
}

function BillingPaymentRow(props: { payment: BillingPayment; onOpen: () => void; onRemove: () => void }) {
  const text = useText();
  const { t } = text;
  const names = () => ({
    service: t(billingServiceLabels[props.payment.service]),
    date: billingDate(props.payment.date, text),
  });
  return (
    <li class="billing-row billing-payment-row">
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{names().service}</strong>
          <span>{names().date}</span>
        </p>
        <Show when={props.payment.note}>{(note) => <p class="billing-row-line">{note()}</p>}</Show>
      </div>
      <Badge variant={props.payment.state === "confirmed" ? "secondary" : "outline"}>
        {t(PAYMENT_STATES[props.payment.state])}
      </Badge>
      <span class="billing-row-amount">
        {props.payment.amountUsd === null ? t("usage.noValue") : usageCost(props.payment.amountUsd, text)}
      </span>
      <span class="billing-row-actions">
        <Switch>
          <Match when={ownBillingPayment(props.payment)}>
            <IconButton
              label={t("billing.payments.editOf", names())}
              variant="ghost"
              size="icon-sm"
              onClick={() => props.onOpen()}
            >
              <Pencil />
            </IconButton>
            <IconButton
              label={t("billing.payments.deleteOf", names())}
              variant="ghost"
              size="icon-sm"
              onClick={() => props.onRemove()}
            >
              <Trash2 />
            </IconButton>
          </Match>
          <Match when={props.payment.state === "estimated" && props.payment.service !== "modal"}>
            <Button
              variant="outline"
              size="sm"
              type="button"
              aria-label={t("billing.payments.confirmOf", names())}
              onClick={() => props.onOpen()}
            >
              {t("billing.payments.confirm")}
            </Button>
          </Match>
          <Match when={props.payment.state === "unknown"}>
            <Button
              variant="outline"
              size="sm"
              type="button"
              aria-label={t("billing.payments.enterOf", names())}
              onClick={() => props.onOpen()}
            >
              {t("billing.payments.enter")}
            </Button>
          </Match>
        </Switch>
      </span>
    </li>
  );
}

export function BillingView(props: { overview: BillingOverview; refreshing: boolean; actions: BillingActions }) {
  const text = useText();
  const { t } = text;
  const [editedPlan, setEditedPlan] = createSignal<BillingPlan | null>(null);
  const [draft, setDraft] = createSignal<BillingPaymentDraft | null>(null);
  const [pasting, setPasting] = createSignal(false);
  const [removed, setRemoved] = createSignal<BillingPayment | null>(null);
  const [removeFailed, setRemoveFailed] = createSignal(false);
  const [showAll, setShowAll] = createSignal(false);
  const payments = () => (showAll() ? props.overview.payments : props.overview.payments.slice(0, FIRST_PAYMENTS));
  const hiddenPayments = () => props.overview.payments.length - payments().length;
  return (
    <div class="billing-view">
      <section class="usage-hero" aria-label={t("billing.total.label")}>
        <div class="usage-hero-figures billing-totals">
          <BillingTotal label={t("billing.total.month")} sum={props.overview.totals.month} />
          <BillingTotal label={t("billing.total.year")} sum={props.overview.totals.year} />
          <BillingTotal label={t("billing.total.all")} sum={props.overview.totals.all} />
          <BillingNext overview={props.overview} />
        </div>
        <p class="usage-hero-quiet">
          <Show
            when={props.overview.monthPlanValueUsd !== null}
            fallback={
              props.refreshing && props.overview.valueState === "unread"
                ? t("billing.reading")
                : t(props.overview.valueState === "not-allowed" ? "billing.value.notAllowed" : "billing.value.unknown")
            }
          >
            {t(props.overview.monthValuePartial ? "billing.value.monthAtLeast" : "billing.value.month", {
              value: usageCost(props.overview.monthPlanValueUsd, text),
              api:
                props.overview.monthApiUseUsd === null
                  ? t("billing.value.apiUnknown")
                  : usageCost(props.overview.monthApiUseUsd, text),
            })}
            <Show when={props.overview.valueMissing.length > 0}>
              {" "}
              {t("billing.value.missing", {
                services: text.format.list(
                  props.overview.valueMissing.map((provider) => t(billingServiceLabels[provider])),
                ),
              })}
            </Show>
          </Show>
        </p>
      </section>
      <section class="billing-section" aria-label={t("billing.plans.title")}>
        <h3>{t("billing.plans.title")}</h3>
        <ul class="billing-rows">
          <For each={props.overview.plans} keyed={(plan) => plan.provider}>
            {(plan) => (
              <BillingPlanRow
                plan={plan()}
                today={props.overview.today}
                refreshing={props.refreshing}
                onEdit={() => setEditedPlan(plan())}
              />
            )}
          </For>
        </ul>
      </section>
      <BillingCloud overview={props.overview} refreshing={props.refreshing} />
      <section class="billing-section" aria-label={t("billing.payments.title")}>
        <header class="billing-section-header">
          <h3>{t("billing.payments.title")}</h3>
          <Button variant="outline" size="sm" type="button" onClick={() => setPasting(true)}>
            <ClipboardPaste aria-hidden="true" />
            {t("billing.payments.paste")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() =>
              setDraft({
                id: null,
                source: "typed",
                service: "claude",
                date: currentDay(props.overview.today),
                amountUsd: null,
                note: "",
              })
            }
          >
            <Plus aria-hidden="true" />
            {t("billing.payments.add")}
          </Button>
        </header>
        <Show
          when={props.overview.payments.length > 0}
          fallback={<p class="billing-row-line">{t("billing.payments.empty")}</p>}
        >
          <ul class="billing-rows">
            <For each={payments()} keyed={(payment) => payment.id}>
              {(payment) => (
                <BillingPaymentRow
                  payment={payment()}
                  onOpen={() => setDraft(billingPaymentDraft(payment()))}
                  onRemove={() => {
                    setRemoveFailed(false);
                    setRemoved(payment());
                  }}
                />
              )}
            </For>
          </ul>
          <Show when={hiddenPayments() > 0}>
            <Button variant="ghost" size="sm" type="button" onClick={() => setShowAll(true)}>
              {t("billing.payments.showAll", { count: hiddenPayments() })}
            </Button>
          </Show>
        </Show>
      </section>
      <BillingMonths overview={props.overview} />
      <Show when={editedPlan()} keyed>
        {(plan) => (
          <BillingPlanDialog
            plan={plan}
            today={currentDay(props.overview.today)}
            onSave={props.actions.savePlan}
            onClose={() => setEditedPlan(null)}
          />
        )}
      </Show>
      <Show when={draft()} keyed>
        {(open) => (
          <BillingPaymentDialog
            draft={open}
            today={currentDay(props.overview.today)}
            onSave={({ id, service, payment }) =>
              id === null
                ? props.actions.addPayments({ service, source: open.source, payments: [payment] })
                : props.actions.editPayment({ id, service, ...payment })
            }
            onClose={() => setDraft(null)}
          />
        )}
      </Show>
      <Show when={pasting()}>
        <BillingPasteDialog
          today={currentDay(props.overview.today)}
          onSave={props.actions.addPayments}
          onClose={() => setPasting(false)}
        />
      </Show>
      <ConfirmDialog
        open={removed() !== null}
        title={t("billing.payments.deleteTitle")}
        description={
          <Show when={removed()}>
            {(payment) =>
              t("billing.payments.deleteBody", {
                service: t(billingServiceLabels[payment().service]),
                date: billingDate(payment().date, text),
                amount: usageCost(payment().amountUsd, text),
              })
            }
          </Show>
        }
        error={removeFailed() ? t("billing.form.saveFailed") : undefined}
        confirmLabel={t("common.delete")}
        onCancel={() => setRemoved(null)}
        onConfirm={async () => {
          const payment = removed();
          if (!payment) return;
          try {
            await props.actions.removePayment(payment.id);
            setRemoved(null);
          } catch {
            setRemoveFailed(true);
          }
        }}
      />
    </div>
  );
}
