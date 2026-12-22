import {
  addBillingMonths,
  BILLING_LIMITS,
  BILLING_PLAN_PROVIDERS,
  type BillingMonth,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type BillingPlanProvider,
  type BillingReadState,
  type BillingValueState,
  billingDayDistance,
  billingPeriodAt,
  sumBillingPayments,
} from "@marion/contracts/ipc";
import type { BillingFile, SavedPeriod } from "./billing-store";

export const COLAB_UNIT_USD = 9.99 / 100;
const SAME_CHARGE_DAYS = 10;
const SAME_DAY_SLACK = 1;
const HISTORY_MONTHS = 12;

export interface BillingUse {
  day: string;
  provider: BillingPlanProvider | null;
  kind: "plan" | "api";
  usd: number;
}

export interface MachineUse {
  rows: readonly BillingUse[];
  readProviders: readonly BillingPlanProvider[];
  accessMissing: boolean;
}

export interface BillingStates {
  value: BillingValueState;
  plans: Record<BillingPlanProvider, BillingReadState>;
  modal: BillingReadState;
  colab: BillingReadState;
}

export function billingPlan(
  file: BillingFile,
  provider: BillingPlanProvider,
  state: BillingReadState,
  today: string,
  use: MachineUse | null,
): BillingPlan {
  const reading = file.readings[provider] ?? null;
  const choice = file.choices[provider] ?? null;
  const interval = choice?.interval ?? reading?.interval ?? "month";
  const exact = reading?.exact === true && reading.nextDate !== null;
  let periodStart: string | null = null;
  let nextDate: string | null = null;
  let dateSource: BillingPlan["dateSource"] = null;
  let renews = reading?.renews ?? true;
  if (reading && exact && reading.nextDate !== null && (reading.nextDate >= today || !reading.renews)) {
    periodStart = reading.periodStart;
    nextDate = reading.nextDate;
    dateSource = "provider";
  } else {
    const anchor = choice?.nextDate ?? (exact ? reading?.nextDate : reading?.firstDate) ?? null;
    if (anchor !== null) {
      const period = billingPeriodAt(anchor, interval, today);
      periodStart = period.start;
      nextDate = period.next;
      dateSource = choice?.nextDate ? "user" : "estimated";
      renews = true;
    }
  }
  const price = choice?.priceUsd ?? reading?.priceUsd ?? null;
  const from = periodStart;
  return {
    provider,
    state,
    readAt: reading?.readAt ?? null,
    name: choice?.name ?? reading?.name ?? null,
    priceUsd: price,
    priceSource: price === null ? null : choice?.priceUsd != null ? "user" : "list",
    interval,
    periodStart,
    nextDate,
    dateSource,
    renews,
    detected: { name: reading?.name ?? null, priceUsd: reading?.priceUsd ?? null },
    choice: choice ? { name: choice.name, priceUsd: choice.priceUsd, nextDate: choice.nextDate } : null,
    periodValueUsd:
      !use?.readProviders.includes(provider) || from === null
        ? null
        : total(use.rows.filter((row) => row.provider === provider && row.kind === "plan" && row.day >= from)),
  };
}

function total(rows: readonly BillingUse[]): number {
  return Math.round(rows.reduce((sum, row) => sum + row.usd, 0) * 100) / 100;
}

export function currentPeriod(plan: BillingPlan, today: string): SavedPeriod | null {
  if (plan.periodStart === null || plan.priceUsd === 0) return null;
  if (!plan.renews && plan.nextDate !== null && plan.nextDate < today) return null;
  if (plan.name === null && plan.priceUsd === null) return null;
  return { provider: plan.provider, start: plan.periodStart, name: plan.name, priceUsd: plan.priceUsd };
}

export function withPeriods(file: BillingFile, seen: readonly SavedPeriod[]): BillingFile {
  let periods = file.periods;
  for (const period of seen) {
    const index = periods.findIndex(
      (entry) =>
        entry.provider === period.provider && billingDayDistance(entry.start, period.start) <= SAME_CHARGE_DAYS,
    );
    const known = periods[index];
    if (known && known.name === period.name && known.priceUsd === period.priceUsd && known.start === period.start)
      continue;
    periods = known ? periods.map((entry, at) => (at === index ? period : entry)) : [...periods, period];
  }
  return periods === file.periods ? file : { ...file, periods };
}

function isExtraCharge(amountUsd: number | null, priceUsd: number | null): boolean {
  return amountUsd !== null && amountUsd > 0 && priceUsd !== null && amountUsd < priceUsd / 2;
}

export function billingPayments(file: BillingFile, today: string): BillingPayment[] {
  const saved = file.payments.map((payment): BillingPayment => ({ ...payment, state: "confirmed" }));
  const derived: BillingPayment[] = [];
  const covered = (service: string, date: string, priceUsd: number | null) =>
    [...saved, ...derived].some((payment) => {
      if (payment.service !== service) return false;
      const distance = billingDayDistance(payment.date, date);
      if (distance <= SAME_DAY_SLACK) return true;
      return distance <= SAME_CHARGE_DAYS && !isExtraCharge(payment.amountUsd, priceUsd);
    });
  for (const period of file.periods) {
    if (period.start > today || covered(period.provider, period.start, period.priceUsd)) continue;
    derived.push({
      id: `period:${period.provider}:${period.start}`,
      service: period.provider,
      date: period.start,
      amountUsd: period.priceUsd,
      note: period.name ?? "",
      state: period.priceUsd === null ? "unknown" : "estimated",
    });
  }
  for (const provider of BILLING_PLAN_PROVIDERS) {
    const reading = file.readings[provider];
    if (!reading?.firstDate) continue;
    const step = reading.interval === "year" ? 12 : 1;
    for (let count = 0; count < BILLING_LIMITS.months; count += 1) {
      const date = addBillingMonths(reading.firstDate, count * step);
      if (date > today) break;
      if (covered(provider, date, null)) continue;
      derived.push({
        id: `period:${provider}:${date}`,
        service: provider,
        date,
        amountUsd: null,
        note: "",
        state: "unknown",
      });
    }
  }
  for (const [month, modal] of Object.entries(file.modal.months)) {
    if (modal.billedUsd <= 0) continue;
    if (saved.some((payment) => payment.service === "modal" && payment.date.startsWith(month))) continue;
    derived.push({
      id: `modal:${month}`,
      service: "modal",
      date: month === today.slice(0, 7) ? today : lastDay(month),
      amountUsd: modal.billedUsd,
      note: "",
      state: modal.final ? "confirmed" : "estimated",
    });
  }
  return [...saved, ...derived].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

function lastDay(month: string): string {
  const next = addBillingMonths(`${month}-01`, 1);
  return new Date(Date.parse(`${next}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

function colabUnits(file: BillingFile, month: string): number | null {
  const days = Object.entries(file.colab.days).filter(([date]) => date.startsWith(month));
  if (days.length === 0) return null;
  return Math.round(days.reduce((sum, [, entry]) => sum + entry.used, 0) * 100) / 100;
}

function billingMonths(file: BillingFile, payments: readonly BillingPayment[], today: string): BillingMonth[] {
  const months: BillingMonth[] = [];
  for (let back = 0; back < HISTORY_MONTHS; back += 1) {
    const month = addBillingMonths(`${today.slice(0, 7)}-01`, -back).slice(0, 7);
    months.push({
      month,
      ...sumBillingPayments(payments.filter((payment) => payment.date.startsWith(month))),
      modalUsedUsd: file.modal.months[month]?.usedUsd ?? null,
      colabUnits: colabUnits(file, month),
    });
  }
  const last = months.findLastIndex(
    (month) =>
      month.confirmedUsd > 0 ||
      month.estimatedUsd > 0 ||
      month.unknownPayments > 0 ||
      (month.modalUsedUsd ?? 0) > 0 ||
      (month.colabUnits ?? 0) > 0,
  );
  return months.slice(0, Math.max(1, last + 1));
}

export function billingOverview(
  file: BillingFile,
  states: BillingStates,
  use: MachineUse | null,
  today: string,
): BillingOverview {
  const month = today.slice(0, 7);
  const payments = billingPayments(file, today);
  const modalMonth = file.modal.months[month] ?? null;
  const monthUnits = colabUnits(file, month) ?? 0;
  const inMonth = use && use.readProviders.length > 0 ? use.rows.filter((row) => row.day.startsWith(month)) : null;
  return {
    today,
    plans: BILLING_PLAN_PROVIDERS.map((provider) => billingPlan(file, provider, states.plans[provider], today, use)),
    modal: {
      state: states.modal,
      readAt: file.modal.readAt,
      usedUsd: modalMonth?.usedUsd ?? null,
      coveredUsd: modalMonth?.coveredUsd ?? null,
      billedUsd: modalMonth?.billedUsd ?? null,
    },
    colab: {
      state: states.colab,
      readAt: file.colab.readAt,
      balanceUnits: file.colab.balanceUnits,
      unitsPerHour: file.colab.unitsPerHour,
      monthUnits,
      monthListUsd: Math.round(monthUnits * COLAB_UNIT_USD * 100) / 100,
    },
    payments: payments.slice(0, BILLING_LIMITS.payments),
    months: billingMonths(file, payments, today),
    totals: {
      month: sumBillingPayments(payments.filter((payment) => payment.date.startsWith(month))),
      year: sumBillingPayments(payments.filter((payment) => payment.date.startsWith(today.slice(0, 4)))),
      all: sumBillingPayments(payments),
    },
    valueState: states.value,
    monthPlanValueUsd: inMonth === null ? null : total(inMonth.filter((row) => row.kind === "plan")),
    monthApiUseUsd: inMonth === null ? null : total(inMonth.filter((row) => row.kind === "api")),
  };
}
