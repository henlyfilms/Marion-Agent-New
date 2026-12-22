import {
  addBillingMonths,
  BILLING_LIMITS,
  BILLING_LIST_PRICES,
  BILLING_PLAN_PROVIDERS,
  type BillingInterval,
  type BillingMonth,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type BillingPlanProvider,
  type BillingReadState,
  type BillingValueState,
  billingDayDistance,
  billingListPrice,
  billingPeriodAt,
  sumBillingPayments,
} from "@marion/contracts/ipc";
import { localDay } from "./billing-readers";
import type { BillingFile, PlanReading, SavedPayment, SavedPeriod, SavedPlanChoice } from "./billing-store";

export const COLAB_UNIT_USD = 9.99 / 100;
const SAME_CHARGE_DAYS = 10;
const SAME_DAY_SLACK = 1;
const LONGEST_MONTH_DAYS = 31;
const MONTH_DAYS = 365.25 / 12;
const LEAST_PRICE_SHARE = 0.5;
const LEAST_SAME_DAY_SHARE = 0.2;
const HISTORY_MONTHS = 12;
const USE_HISTORY_DAYS = 90;
const MODAL_INVOICE_DAYS = 5;
const MODAL_LEAST_SHARE = 0.98;
const MODAL_MOST_SHARE = 1.3;

export interface BillingUse {
  day: string;
  provider: BillingPlanProvider | null;
  kind: "plan" | "api" | "unknown";
  usd: number;
  unpriced: "none" | "some" | "all";
}

export interface MachineUse {
  since: string;
  rows: readonly BillingUse[];
  readProviders: readonly BillingPlanProvider[];
  partialProviders: readonly BillingPlanProvider[];
  missingProviders: readonly BillingPlanProvider[];
}

export interface BillingStates {
  value: BillingValueState;
  plans: Record<BillingPlanProvider, BillingReadState>;
  modal: BillingReadState;
  colab: BillingReadState;
}

export function activeChoice(file: BillingFile, provider: BillingPlanProvider): SavedPlanChoice | null {
  const choice = file.choices[provider];
  const reading = file.readings[provider];
  if (!choice) return null;
  if (!reading || reading.name === null) return choice;
  if (reading.name === choice.forPlan) {
    const isRestart = choice.since !== null && reading.firstDate !== null && choice.since !== reading.firstDate;
    return isRestart ? { ...choice, nextDate: null } : choice;
  }
  return choice.forPlan !== null || reading.priceUsd === 0 ? null : choice;
}

function planPrice(
  provider: BillingPlanProvider,
  reading: PlanReading | null,
  choice: SavedPlanChoice | null,
  interval: BillingInterval,
): number | null {
  if (choice?.priceUsd != null) return choice.priceUsd;
  if (choice?.name && choice.name !== reading?.name)
    return interval === "month" ? billingListPrice(provider, choice.name) : null;
  if (!reading) return null;
  return reading.priceUsd === 0 || reading.interval === interval ? reading.priceUsd : null;
}

export function billingPlan(
  file: BillingFile,
  provider: BillingPlanProvider,
  state: BillingReadState,
  today: string,
  use: MachineUse | null,
): BillingPlan {
  const reading = file.readings[provider] ?? null;
  const choice = activeChoice(file, provider);
  const interval = choice?.interval ?? reading?.interval ?? "month";
  const price = planPrice(provider, reading, choice, interval);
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
    if (anchor !== null && (price !== 0 || choice?.nextDate)) {
      const period = billingPeriodAt(anchor, interval, today);
      periodStart = period.start;
      nextDate = period.next;
      dateSource = choice?.nextDate ? "user" : "estimated";
      renews = true;
    }
  }
  const from = periodStart;
  const value =
    from === null || !use?.readProviders.includes(provider) || from < use.since
      ? null
      : useValue(use.rows.filter((row) => row.provider === provider && row.kind === "plan" && row.day >= from));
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
    periodValueUsd: value?.usd ?? null,
    periodValuePartial:
      value !== null &&
      (value.partial ||
        use?.partialProviders.includes(provider) === true ||
        (from !== null && billingDayDistance(from, today) > USE_HISTORY_DAYS)),
  };
}

function useValue(rows: readonly BillingUse[]): { usd: number; partial: boolean } | null {
  if (rows.length > 0 && rows.every((row) => row.unpriced === "all")) return null;
  return {
    usd: Math.round(rows.reduce((sum, row) => sum + row.usd, 0) * 100) / 100,
    partial: rows.some((row) => row.unpriced !== "none"),
  };
}

export interface SeenPeriod extends SavedPeriod {
  exact: boolean;
}

export function currentPeriod(plan: BillingPlan, today: string): SeenPeriod | null {
  if (plan.periodStart === null || plan.nextDate === null || plan.priceUsd === 0) return null;
  if (!plan.renews && plan.nextDate < today) return null;
  if (plan.name === null && plan.priceUsd === null) return null;
  return {
    provider: plan.provider,
    start: plan.periodStart,
    next: plan.nextDate,
    name: plan.name,
    priceUsd: plan.priceUsd,
    renews: plan.renews,
    exact: plan.dateSource === "provider",
  };
}

interface Span {
  start: string;
  next: string;
}

function sharedDays(a: Span, b: Span): number {
  const start = a.start > b.start ? a.start : b.start;
  const next = a.next < b.next ? a.next : b.next;
  return start < next ? billingDayDistance(start, next) : 0;
}

function sameCycle(a: Span, b: Span): boolean {
  const shortest = Math.min(billingDayDistance(a.start, a.next), billingDayDistance(b.start, b.next));
  return sharedDays(a, b) >= shortest / 2;
}

function isMonth(span: Span): boolean {
  return billingDayDistance(span.start, span.next) <= LONGEST_MONTH_DAYS;
}

function startsLater(span: Span, day: string): boolean {
  return span.start > day && billingDayDistance(span.start, day) > SAME_DAY_SLACK;
}

export function withPlanEnded(file: BillingFile, provider: BillingPlanProvider): BillingFile {
  const last = file.periods
    .filter((period) => period.provider === provider)
    .toSorted((a, b) => b.start.localeCompare(a.start))[0];
  if (!last?.renews) return file;
  return { ...file, periods: file.periods.map((period) => (period === last ? { ...last, renews: false } : period)) };
}

export function withEarlierPeriod(file: BillingFile, period: SavedPeriod): BillingFile {
  const known = file.periods.some(
    (entry) =>
      entry.provider === period.provider &&
      (billingDayDistance(entry.start, period.start) <= SAME_DAY_SLACK ||
        (entry.name === period.name && sameCycle(entry, period))),
  );
  return known ? file : { ...file, periods: [...file.periods, period] };
}

export function withPeriod(file: BillingFile, seen: SeenPeriod): BillingFile {
  const { exact, ...period } = seen;
  const own = file.periods.filter((entry) => entry.provider === period.provider);
  const others = file.periods.filter((entry) => entry.provider !== period.provider);
  const since = file.readings[period.provider]?.firstDate ?? null;
  const wasPaidBefore = (entry: SavedPeriod) => {
    if (!startsLater(period, entry.start)) return false;
    if (since !== null && startsLater({ start: since, next: period.next }, entry.start) && period.start >= since)
      return true;
    const isOtherPlan = entry.name !== null && entry.name !== period.name;
    if (exact) return isOtherPlan || !entry.renews || isMonth(entry) !== isMonth(period);
    return isOtherPlan && isMonth(entry) !== isMonth(period);
  };
  const rivals = own.filter((entry) => sharedDays(entry, period) > 0 && !wasPaidBefore(entry));
  const closest = rivals.toSorted((a, b) => sharedDays(b, period) - sharedDays(a, period))[0];
  const kept = own
    .filter((entry) => entry !== closest && !(rivals.includes(entry) && entry.start >= period.start))
    .map((entry) =>
      entry.start < period.start && entry.next > period.start ? { ...entry, next: period.start } : entry,
    );
  const periods = [...others, ...kept, ...(closest ? [] : missedPeriods(kept, period, since)), period];
  return samePeriods(periods, file.periods) ? file : { ...file, periods };
}

export function withMovedDate(file: BillingFile, seen: SeenPeriod): BillingFile {
  const own = file.periods.filter((period) => period.provider === seen.provider);
  const last = own.toSorted((a, b) => b.start.localeCompare(a.start))[0];
  if (seen.exact || !last || sharedDays(last, seen) === 0) return file;
  if (billingDayDistance(last.start, seen.start) <= SAME_DAY_SLACK) return file;
  if (![seen, ...own].every(isMonth)) return file;
  const offset = monthsBetween(seen.next, seen.start);
  const periods = file.periods.map((period) => {
    if (period.provider !== seen.provider) return period;
    const back = Math.round(billingDayDistance(period.start, last.start) / MONTH_DAYS);
    return {
      ...period,
      start: addBillingMonths(seen.next, offset - back),
      next: addBillingMonths(seen.next, offset - back + 1),
    };
  });
  return { ...file, periods };
}

function monthsBetween(from: string, to: string): number {
  const [fromYear = 0, fromMonth = 0] = from.split("-").map(Number);
  const [toYear = 0, toMonth = 0] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth;
}

function missedPeriods(kept: readonly SavedPeriod[], period: SavedPeriod, since: string | null): SavedPeriod[] {
  const last = kept.filter((entry) => entry.start < period.start).toSorted((a, b) => b.start.localeCompare(a.start))[0];
  if (!last?.renews) return [];
  const step = isMonth(period) ? 1 : 12;
  const isRestart = since !== null && startsLater({ start: since, next: period.next }, last.start);
  const plan = !isRestart && isMonth(last) === isMonth(period) ? last : period;
  const anchor = [period.start, period.next, ...(isRestart ? [] : [last.start, last.next])].toSorted((a, b) =>
    b.slice(8).localeCompare(a.slice(8)),
  )[0];
  const offset = monthsBetween(anchor ?? period.start, period.start);
  const missed: SavedPeriod[] = [];
  let next = period.start;
  for (let back = 1; back <= BILLING_LIMITS.months; back += 1) {
    const start = addBillingMonths(anchor ?? period.start, offset - back * step);
    if (start < last.next && billingDayDistance(start, last.next) > SAME_CHARGE_DAYS) break;
    if (start <= last.start || (since !== null && startsLater({ start: since, next }, start))) break;
    missed.push({ ...plan, start, next });
    next = start;
  }
  return missed;
}

function samePeriods(next: readonly SavedPeriod[], known: readonly SavedPeriod[]): boolean {
  const key = (period: SavedPeriod) =>
    JSON.stringify([period.provider, period.start, period.next, period.name, period.priceUsd, period.renews]);
  const keys = new Set(known.map(key));
  return next.length === known.length && next.every((period) => keys.has(key(period)));
}

interface Cycle extends Span {
  priceUsd: number | null;
  name: string | null;
}

function planCycles(file: BillingFile, provider: BillingPlanProvider, today: string): Cycle[] {
  const cycles: Cycle[] = file.periods.filter((period) => period.provider === provider && period.start <= today);
  const reading = file.readings[provider];
  if (!reading?.firstDate) return cycles;
  const choice = activeChoice(file, provider);
  const interval = choice?.interval ?? reading.interval;
  const step = interval === "year" ? 12 : 1;
  const anchor = choice?.nextDate ?? reading.firstDate;
  const saved = cycles.map((cycle) => cycle.start).toSorted()[0];
  const { start: latest } = billingPeriodAt(anchor, interval, saved ?? today);
  const offset = monthsBetween(anchor, latest);
  for (let back = 0; back < BILLING_LIMITS.months; back += 1) {
    const next = addBillingMonths(anchor, offset + (1 - back) * step);
    const full = addBillingMonths(anchor, offset - back * step);
    const isFirst = full < reading.firstDate && billingDayDistance(full, reading.firstDate) > SAME_DAY_SLACK;
    const cycle = { start: isFirst ? reading.firstDate : full, next };
    const half = billingDayDistance(full, next) / 2;
    if (isFirst && (next <= cycle.start || billingDayDistance(cycle.start, next) <= half)) break;
    if (!saved || (cycle.start < saved && billingDayDistance(cycle.start, saved) > half))
      cycles.push({ ...cycle, priceUsd: null, name: null });
    if (isFirst) break;
  }
  return cycles;
}

export function withOldCharges(file: BillingFile, provider: BillingPlanProvider, today: string): BillingFile {
  const known = file.periods.filter((period) => period.provider === provider).map((period) => period.start);
  const old = planCycles(file, provider, today).filter((cycle) => !known.includes(cycle.start));
  if (old.length === 0) return file;
  return { ...file, periods: [...file.periods, ...old.map((cycle) => ({ ...cycle, provider, renews: true }))] };
}

function lowestPrice(provider: BillingPlanProvider): number {
  return Math.min(...BILLING_LIST_PRICES[provider].map((plan) => plan.priceUsd));
}

function unpaidCycles(
  provider: BillingPlanProvider,
  cycles: readonly Cycle[],
  payments: readonly SavedPayment[],
): Cycle[] {
  const left = payments.filter((payment) => payment.service === provider && payment.amountUsd >= 0);
  const unpaid: Cycle[] = [];
  for (const cycle of cycles.toSorted((a, b) => b.start.localeCompare(a.start))) {
    const price = cycle.priceUsd ?? lowestPrice(provider);
    const payment = left
      .filter((entry) => {
        const distance = billingDayDistance(entry.date, cycle.start);
        const isSameDay = distance <= SAME_DAY_SLACK;
        if (isSameDay && entry.source === "confirmed") return true;
        const inCycle = entry.date > cycle.start ? entry.date < cycle.next : distance <= SAME_CHARGE_DAYS;
        const least = price * (isSameDay ? LEAST_SAME_DAY_SHARE : LEAST_PRICE_SHARE);
        return (isSameDay || inCycle) && (entry.amountUsd === 0 || entry.amountUsd >= least);
      })
      .toSorted(
        (a, b) =>
          Number(a.amountUsd === 0) - Number(b.amountUsd === 0) ||
          billingDayDistance(a.date, cycle.start) - billingDayDistance(b.date, cycle.start),
      )[0];
    if (payment) left.splice(left.indexOf(payment), 1);
    else unpaid.push(cycle);
  }
  return unpaid;
}

function modalRows(file: BillingFile, today: string): BillingPayment[] {
  const left = new Map(Object.entries(file.modal.months).map(([month, modal]) => [month, modal.billedUsd]));
  for (const payment of file.payments
    .filter((entry) => entry.service === "modal" && entry.amountUsd > 0)
    .toSorted((a, b) => a.date.localeCompare(b.date))) {
    const own = payment.date.slice(0, 7);
    const before = addBillingMonths(`${own}-01`, -1).slice(0, 7);
    const open = (month: string) => left.get(month) ?? 0;
    const paysAll = (month: string) =>
      payment.amountUsd >= open(month) * MODAL_LEAST_SHARE && payment.amountUsd <= open(month) * MODAL_MOST_SHARE;
    const isInvoice = Number(payment.date.slice(8)) <= MODAL_INVOICE_DAYS && open(before) > 0;
    const month =
      (isInvoice ? [before, own] : [own, before])
        .filter(paysAll)
        .toSorted((a, b) => Math.abs(open(a) - payment.amountUsd) - Math.abs(open(b) - payment.amountUsd))[0] ??
      (isInvoice ? before : own);
    left.set(month, paysAll(month) ? 0 : Math.max(0, open(month) - payment.amountUsd));
  }
  return [...left].flatMap(([month, rest]): BillingPayment[] => {
    const amountUsd = Math.round(rest * 100) / 100;
    if (amountUsd <= 0) return [];
    return [
      {
        id: `modal:${month}`,
        service: "modal",
        date: month === today.slice(0, 7) ? today : lastDay(month),
        amountUsd,
        note: "",
        state: file.modal.months[month]?.final ? "confirmed" : "estimated",
      },
    ];
  });
}

export function billingPayments(file: BillingFile, today: string): BillingPayment[] {
  const saved = file.payments.map(
    ({ source: _source, ...payment }): BillingPayment => ({ ...payment, state: "confirmed" }),
  );
  const derived = BILLING_PLAN_PROVIDERS.flatMap((provider) =>
    unpaidCycles(provider, planCycles(file, provider, today), file.payments).map(
      (cycle): BillingPayment => ({
        id: `period:${provider}:${cycle.start}`,
        service: provider,
        date: cycle.start,
        amountUsd: cycle.priceUsd,
        note: cycle.name ?? "",
        state: cycle.priceUsd === null ? "unknown" : "estimated",
      }),
    ),
  );
  return [...saved, ...derived, ...modalRows(file, today)].sort(
    (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  );
}

function readToday(readAt: string | null, today: string): boolean {
  return readAt !== null && localDay(Date.parse(readAt)) === today;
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
      month.confirmedUsd !== 0 ||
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
  const planValue = inMonth && useValue(inMonth.filter((row) => row.kind === "plan"));
  const apiValue = inMonth && useValue(inMonth.filter((row) => row.kind === "api"));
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
      unitsPerHour: readToday(file.colab.readAt, today) ? file.colab.unitsPerHour : null,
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
    monthPlanValueUsd: planValue?.usd ?? null,
    monthApiUseUsd: apiValue?.usd ?? null,
    monthValuePartial:
      (inMonth !== null && (planValue?.partial ?? true)) ||
      (inMonth !== null && (apiValue?.partial ?? true)) ||
      (use?.partialProviders.length ?? 0) > 0 ||
      (inMonth ?? []).some((row) => row.kind === "unknown"),
    valueMissing: [...(use?.missingProviders ?? [])],
  };
}
