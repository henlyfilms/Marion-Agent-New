import {
  BILLING_INTERVALS,
  BILLING_LIMITS,
  BILLING_PAYMENT_STATES,
  BILLING_PLAN_PROVIDERS,
  BILLING_READ_STATES,
  BILLING_SERVICES,
  BILLING_SOURCES,
  BILLING_VALUE_STATES,
  type BillingMonth,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type BillingPlanChoice,
  type BillingSum,
} from "@marion/contracts/ipc";
import {
  type DynamicRecord,
  isBoolean,
  isDynamicRecord,
  isNumber,
  isOneOf,
  isString,
} from "@marion/contracts/runtime-values";

function invalid(): never {
  throw new Error("Invalid billing data.");
}

function record(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) invalid();
  return value;
}

function text(value: unknown, limit: number): string {
  if (!isString(value) || value.length > limit) invalid();
  return value;
}

function amount(value: unknown): number {
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) invalid();
  return value;
}

function signedAmount(value: unknown): number {
  if (!isNumber(value) || !Number.isFinite(value)) invalid();
  return value;
}

function choice<const Values extends readonly string[]>(values: Values, value: unknown): Values[number] {
  if (!isOneOf(values, value)) invalid();
  return value;
}

function flag(value: unknown): boolean {
  if (!isBoolean(value)) invalid();
  return value;
}

function orNull<Value>(value: unknown, decode: (value: unknown) => Value): Value | null {
  return value === null ? null : decode(value);
}

function list<Value>(value: unknown, limit: number, decode: (value: unknown) => Value): Value[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map(decode);
}

const DATE_LIMIT = 40;
const date = (value: unknown) => text(value, DATE_LIMIT);

const planName = (value: unknown) => text(value, BILLING_LIMITS.name);

function planChoice(value: unknown): BillingPlanChoice {
  const row = record(value);
  return {
    name: orNull(row.name, planName),
    priceUsd: orNull(row.priceUsd, amount),
    nextDate: orNull(row.nextDate, date),
  };
}

function plan(value: unknown): BillingPlan {
  const row = record(value);
  const detected = record(row.detected);
  return {
    provider: choice(BILLING_PLAN_PROVIDERS, row.provider),
    state: choice(BILLING_READ_STATES, row.state),
    readAt: orNull(row.readAt, date),
    name: orNull(row.name, planName),
    priceUsd: orNull(row.priceUsd, amount),
    priceSource: orNull(row.priceSource, (source) => choice(["list", "user"], source)),
    interval: choice(BILLING_INTERVALS, row.interval),
    periodStart: orNull(row.periodStart, date),
    nextDate: orNull(row.nextDate, date),
    dateSource: orNull(row.dateSource, (source) => choice(BILLING_SOURCES, source)),
    renews: flag(row.renews),
    periodValueUsd: orNull(row.periodValueUsd, amount),
    periodValuePartial: flag(row.periodValuePartial),
    detected: { name: orNull(detected.name, planName), priceUsd: orNull(detected.priceUsd, amount) },
    choice: orNull(row.choice, planChoice),
  };
}

function payment(value: unknown): BillingPayment {
  const row = record(value);
  return {
    id: text(row.id, BILLING_LIMITS.id),
    service: choice(BILLING_SERVICES, row.service),
    date: date(row.date),
    amountUsd: orNull(row.amountUsd, signedAmount),
    note: text(row.note, BILLING_LIMITS.note),
    state: choice(BILLING_PAYMENT_STATES, row.state),
  };
}

function sum(value: unknown): BillingSum {
  const row = record(value);
  return {
    confirmedUsd: signedAmount(row.confirmedUsd),
    estimatedUsd: amount(row.estimatedUsd),
    unknownPayments: amount(row.unknownPayments),
  };
}

function month(value: unknown): BillingMonth {
  const row = record(value);
  return {
    month: date(row.month),
    ...sum(row),
    modalUsedUsd: orNull(row.modalUsedUsd, amount),
    colabUnits: orNull(row.colabUnits, amount),
  };
}

export function decodeBillingOverview(value: unknown): BillingOverview {
  const overview = record(value);
  const modal = record(overview.modal);
  const colab = record(overview.colab);
  const totals = record(overview.totals);
  return {
    today: date(overview.today),
    plans: list(overview.plans, BILLING_PLAN_PROVIDERS.length, plan),
    modal: {
      state: choice(BILLING_READ_STATES, modal.state),
      readAt: orNull(modal.readAt, date),
      usedUsd: orNull(modal.usedUsd, amount),
      coveredUsd: orNull(modal.coveredUsd, amount),
      billedUsd: orNull(modal.billedUsd, amount),
    },
    colab: {
      state: choice(BILLING_READ_STATES, colab.state),
      readAt: orNull(colab.readAt, date),
      balanceUnits: orNull(colab.balanceUnits, amount),
      unitsPerHour: orNull(colab.unitsPerHour, amount),
      monthUnits: amount(colab.monthUnits),
      monthListUsd: amount(colab.monthListUsd),
    },
    payments: list(overview.payments, BILLING_LIMITS.payments, payment),
    months: list(overview.months, BILLING_LIMITS.months, month),
    totals: { month: sum(totals.month), year: sum(totals.year), all: sum(totals.all) },
    valueState: choice(BILLING_VALUE_STATES, overview.valueState),
    monthPlanValueUsd: orNull(overview.monthPlanValueUsd, amount),
    monthApiUseUsd: orNull(overview.monthApiUseUsd, amount),
    monthValuePartial: flag(overview.monthValuePartial),
    valueMissing: list(overview.valueMissing, BILLING_PLAN_PROVIDERS.length, (provider) =>
      choice(BILLING_PLAN_PROVIDERS, provider),
    ),
  };
}
