import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  BILLING_API_PROVIDERS,
  BILLING_CHANGE_KINDS,
  BILLING_CREDIT_SOURCES,
  BILLING_INTERVALS,
  BILLING_LIFE_STATES,
  BILLING_LIMITS,
  BILLING_MAIL_PROBLEMS,
  BILLING_MAIL_STATES,
  BILLING_PAYMENT_SOURCES,
  BILLING_PLAN_PROVIDERS,
  BILLING_READ_STATES,
  BILLING_REPORT_STATES,
  BILLING_SERVICES,
  BILLING_SOURCES,
  BILLING_VALUE_STATES,
  type BillingApiCredit,
  type BillingMail,
  type BillingMonth,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type BillingPlanChoice,
  type BillingWarning,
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

const identifier = (value: unknown) => text(value, BILLING_LIMITS.id);
const planProvider = (value: unknown) => choice(BILLING_PLAN_PROVIDERS, value);
const apiProvider = (value: unknown) => choice(BILLING_API_PROVIDERS, value);
const service = (value: unknown) => choice(BILLING_SERVICES, value);
const source = (value: unknown) => choice(BILLING_SOURCES, value);

function plan(value: unknown): BillingPlan {
  const row = record(value);
  return {
    provider: planProvider(row.provider),
    state: choice(BILLING_READ_STATES, row.state),
    name: orNull(row.name, planName),
    nameSource: orNull(row.nameSource, source),
    priceUsd: orNull(row.priceUsd, amount),
    interval: choice(BILLING_INTERVALS, row.interval),
    lastPaidUsd: orNull(row.lastPaidUsd, amount),
    lastPaidDate: orNull(row.lastPaidDate, date),
    periodStart: orNull(row.periodStart, date),
    nextDate: orNull(row.nextDate, date),
    dateSource: orNull(row.dateSource, source),
    dateReadOn: orNull(row.dateReadOn, date),
    renews: flag(row.renews),
    periodValueUsd: orNull(row.periodValueUsd, amount),
    periodValueSince: orNull(row.periodValueSince, date),
    periodValuePartial: flag(row.periodValuePartial),
    detectedName: orNull(row.detectedName, planName),
    choice: orNull(row.choice, planChoice),
  };
}

function credit(value: unknown): BillingApiCredit {
  const row = record(value);
  return {
    provider: apiProvider(row.provider),
    report: choice(BILLING_REPORT_STATES, row.report),
    readAt: orNull(row.readAt, date),
    boughtUsd: orNull(row.boughtUsd, signedAmount),
    paidUsd: orNull(row.paidUsd, signedAmount),
    usedUsd: orNull(row.usedUsd, amount),
    monthUsedUsd: orNull(row.monthUsedUsd, amount),
    leftUsd: orNull(row.leftUsd, signedAmount),
    leftSource: orNull(row.leftSource, (value) => choice(BILLING_CREDIT_SOURCES, value)),
    leftReadOn: orNull(row.leftReadOn, date),
    leftFollowsUse: flag(row.leftFollowsUse),
    localMonthUsd: orNull(row.localMonthUsd, amount),
    localMonthPartial: flag(row.localMonthPartial),
  };
}

function mail(value: unknown): BillingMail {
  const row = record(value);
  return {
    id: identifier(row.id),
    account: text(row.account, BILLING_LIMITS.address),
    from: text(row.from, BILLING_LIMITS.address),
    subject: text(row.subject, BILLING_LIMITS.subject),
    date: date(row.date),
    problem: choice(BILLING_MAIL_PROBLEMS, row.problem),
    service: orNull(row.service, service),
    amountUsd: orNull(row.amountUsd, signedAmount),
  };
}

function warning(value: unknown): BillingWarning {
  const row = record(value);
  switch (row.kind) {
    case "low-credit":
      return { kind: row.kind, provider: apiProvider(row.provider), leftUsd: signedAmount(row.leftUsd) };
    case "renews-soon":
      return {
        kind: row.kind,
        provider: planProvider(row.provider),
        date: date(row.date),
        amountUsd: orNull(row.amountUsd, amount),
      };
    case "ends-soon":
    case "no-receipt":
      return { kind: row.kind, provider: planProvider(row.provider), date: date(row.date) };
    case "price-check":
      return {
        kind: row.kind,
        provider: planProvider(row.provider),
        plan: planName(row.plan),
        priceUsd: amount(row.priceUsd),
        date: orNull(row.date, date),
      };
    case "not-counted":
      return {
        kind: row.kind,
        provider: service(row.provider),
        name: text(row.name, BILLING_LIMITS.note),
        amountUsd: orNull(row.amountUsd, amount),
      };
    case "changed":
      return {
        kind: row.kind,
        provider: planProvider(row.provider),
        date: date(row.date),
        change: choice(BILLING_CHANGE_KINDS, row.change),
        from: orNull(row.from, planName),
        to: orNull(row.to, planName),
      };
    default:
      return invalid();
  }
}

function payment(value: unknown): BillingPayment {
  const row = record(value);
  return {
    id: identifier(row.id),
    service: service(row.service),
    date: date(row.date),
    amountUsd: signedAmount(row.amountUsd),
    taxUsd: orNull(row.taxUsd, signedAmount),
    note: text(row.note, BILLING_LIMITS.note),
    source: choice(BILLING_PAYMENT_SOURCES, row.source),
  };
}

function month(value: unknown): BillingMonth {
  const row = record(value);
  return {
    month: date(row.month),
    paidUsd: orNull(row.paidUsd, signedAmount),
    apiUsedUsd: orNull(row.apiUsedUsd, amount),
    modalUsedUsd: orNull(row.modalUsedUsd, amount),
    colabUnits: orNull(row.colabUnits, amount),
  };
}

export function decodeBillingOverview(value: unknown): BillingOverview {
  const overview = record(value);
  const modal = record(overview.modal);
  const colab = record(overview.colab);
  const totals = record(overview.totals);
  const receipts = record(overview.receipts);
  const life = record(overview.life);
  return {
    today: date(overview.today),
    plans: list(overview.plans, BILLING_PLAN_PROVIDERS.length, plan),
    credits: list(overview.credits, BILLING_API_PROVIDERS.length, credit),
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
    },
    receipts: {
      state: choice(BILLING_MAIL_STATES, receipts.state),
      accounts: list(receipts.accounts, BILLING_LIMITS.mails, (account) => text(account, BILLING_LIMITS.address)),
      inboxOnly: flag(receipts.inboxOnly),
      missed: flag(receipts.missed),
      readAt: orNull(receipts.readAt, date),
      unread: list(receipts.unread, BILLING_LIMITS.mails, mail),
    },
    life: {
      state: choice(BILLING_LIFE_STATES, life.state),
      readAt: orNull(life.readAt, date),
      found: amount(life.found),
    },
    payments: list(overview.payments, BILLING_LIMITS.payments, payment),
    months: list(overview.months, BILLING_LIMITS.months, month),
    totals: {
      monthUsd: orNull(totals.monthUsd, signedAmount),
      yearUsd: orNull(totals.yearUsd, signedAmount),
      allUsd: orNull(totals.allUsd, signedAmount),
      since: orNull(totals.since, date),
      creditLeftUsd: orNull(totals.creditLeftUsd, signedAmount),
      creditMissing: list(totals.creditMissing, BILLING_API_PROVIDERS.length, apiProvider),
    },
    warnings: list(overview.warnings, BILLING_LIMITS.warnings, warning),
    agentIds: list(overview.agentIds, BILLING_LIMITS.agents, (agentId) => text(agentId, INPUT_LIMITS.identifier)),
    valueState: choice(BILLING_VALUE_STATES, overview.valueState),
    monthPlanValueUsd: orNull(overview.monthPlanValueUsd, amount),
    monthValuePartial: flag(overview.monthValuePartial),
    valueMissing: list(overview.valueMissing, BILLING_PLAN_PROVIDERS.length, planProvider),
  };
}
