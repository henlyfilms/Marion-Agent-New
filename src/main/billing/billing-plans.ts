import {
  addBillingMonths,
  BILLING_LIMITS,
  type BillingPayment,
  type BillingPlan,
  type BillingPlanChange,
  type BillingPlanProvider,
  type BillingSource,
  type BillingWarning,
  billingDayDistance,
} from "@marion/contracts/ipc";
import { daysAfter } from "./billing-days";
import { leastPlanPayment, lifeBilling, lifePlan, undatedLife } from "./billing-life";
import type { MailFact } from "./billing-mails";
import type { ReceiptPayment } from "./billing-payments";
import type { BillingFile } from "./billing-store";

const LATE_PAYMENT_DAYS = 3;
const EARLY_RENEWAL_DAYS = 2;
const SAME_CHANGE_DAYS = 35;
const USED_TIME_GAP_DAYS = 5;
const SWITCH_NOTICE_DAYS = 2;
const SAME_PRICE_USD = 0.01;
const TAX_MOST_SHARE = 1.15;
const FREE_PLAN = "Free";

export type PlanFacts = Omit<BillingPlan, "state" | "periodValueUsd" | "periodValueSince" | "periodValuePartial">;

interface PlanHistory {
  receipts: ReceiptPayment[];
  notices: MailFact[];
  payments: BillingPayment[];
}

function isPlanReceipt(receipt: ReceiptPayment): boolean {
  return receipt.amountUsd >= 0 && (receipt.plan !== null || receipt.nextDate !== null);
}

function paidUntil(receipt: ReceiptPayment): string {
  return receipt.nextDate ?? addBillingMonths(receipt.date, receipt.interval === "year" ? 12 : 1);
}

function withFullPrices(receipts: readonly ReceiptPayment[]): ReceiptPayment[] {
  return receipts.map((receipt, index) => {
    const before = receipts.slice(0, index).findLast((known) => known.plan !== null);
    const until = before && paidUntil(before);
    const isSwitch =
      until !== undefined &&
      !isSamePlan(before?.plan ?? null, receipt.plan) &&
      receipt.date < daysAfter(until, -EARLY_RENEWAL_DAYS);
    return isSwitch && receipt.full ? { ...receipt, full: false } : receipt;
  });
}

function isSwitchNotice(notice: MailFact, receipts: readonly ReceiptPayment[]): boolean {
  if (notice.plan === null || notice.kind !== "cancelled") return false;
  const named = receipts.filter((receipt) => receipt.plan !== null);
  const current = named.findLast((receipt) => receipt.at <= notice.at);
  const before = named.findLast(
    (receipt) => receipt.at <= notice.at && !isSamePlan(receipt.plan, current?.plan ?? null),
  );
  const isSameEnd = notice.nextDate !== null && current?.nextDate === notice.nextDate;
  if (isSameEnd && !isSamePlan(before?.plan ?? null, notice.plan)) return false;
  const next = named.find(
    (receipt) => receipt.at > notice.at && billingDayDistance(receipt.date, notice.date) <= SWITCH_NOTICE_DAYS,
  );
  return [current, next].some((receipt) => receipt !== undefined && !isSamePlan(receipt.plan, notice.plan));
}

export function planHistory(
  file: BillingFile,
  provider: BillingPlanProvider,
  receipts: readonly ReceiptPayment[],
  payments: readonly BillingPayment[],
): PlanHistory {
  const bought = withFullPrices(
    receipts
      .filter((receipt) => receipt.service === provider && isPlanReceipt(receipt))
      .toSorted((a, b) => a.date.localeCompare(b.date) || a.at.localeCompare(b.at)),
  );
  return {
    receipts: bought,
    notices: file.mails
      .filter(
        (mail) =>
          mail.service === provider &&
          (mail.kind === "cancelled" || mail.kind === "resumed") &&
          file.mailEdits[mail.id] === undefined &&
          !isSwitchNotice(mail, bought),
      )
      .toSorted((a, b) => a.at.localeCompare(b.at)),
    payments: payments.filter((payment) => payment.service === provider && payment.amountUsd > 0),
  };
}

function isSamePlan(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

function moreExact(a: string | null, b: string | null): string | null {
  if (a === null || b === null || !isSamePlan(a, b)) return a ?? b;
  return a.length >= b.length ? a : b;
}

export function planFacts(
  file: BillingFile,
  provider: BillingPlanProvider,
  { receipts, notices, payments }: PlanHistory,
  today: string,
): PlanFacts {
  const reading = file.readings[provider] ?? null;
  const last = receipts.at(-1) ?? null;
  const named = receipts.findLast((receipt) => receipt.plan !== null) ?? null;
  const readName = reading?.name ?? null;
  const nameSince = reading?.nameSince ?? null;
  const isPeriodOver = named !== null && paidUntil(named) < today;
  const isReadNewest =
    readName !== null && (named === null || (nameSince === null ? isPeriodOver : nameSince >= named.date));
  const detectedName = isReadNewest
    ? moreExact(readName, isSamePlan(readName, named?.plan ?? null) ? (named?.plan ?? null) : null)
    : moreExact(named?.plan ?? null, isSamePlan(readName, named?.plan ?? null) ? readName : null);
  const saved = file.choices[provider] ?? null;
  const savedOn = saved?.savedOn ?? "";
  const isOutdated =
    saved !== null &&
    ((readName !== null && saved.forPlan !== null && saved.forPlan !== readName) ||
      (named !== null && named.date > savedOn && saved.name !== null && !isSamePlan(saved.name, named.plan)));
  const choice = saved === null || isOutdated ? null : saved;
  const knownName = choice?.name ?? detectedName;
  const life = lifePlan(lifeBilling(file.life), provider, (plan) => isSamePlan(plan, knownName), today);
  const name = knownName ?? life?.name ?? null;
  const isFree = name === FREE_PLAN;
  const priced =
    receipts.findLast((receipt) => receipt.full && isSamePlan(receipt.plan, named?.plan ?? receipt.plan)) ?? null;
  const isPriceCurrent =
    priced !== null && (named === null || named.plan === null || isSamePlan(name, priced.plan ?? name));
  const isChoicePrice = choice?.priceUsd != null && !(priced !== null && priced.date > savedOn);
  const interval = choice?.interval ?? priced?.interval ?? last?.interval ?? life?.interval ?? "month";
  const isLifePrice =
    life !== null &&
    life.interval === interval &&
    !isChoicePrice &&
    !isPriceCurrent &&
    (life.name === null || isSamePlan(life.name, name)) &&
    (life.priceUsd ?? 0) >= (leastPlanPayment(name) ?? 0);
  const known = planDates(file, provider, lastDated(receipts), choice?.nextDate ?? null, savedOn, today, interval);
  const dates: KnownDates =
    known.next === null && life?.next != null
      ? { start: life.start, next: life.next, source: "life", readOn: null, renews: life.renews }
      : known;
  const notice = notices.at(-1) ?? null;
  const lastPaid = payments.toSorted((a, b) => a.date.localeCompare(b.date)).at(-1) ?? null;
  const isCancelled =
    notice?.kind === "cancelled" && (last === null || notice.at > last.at) && (notice.nextDate ?? dates.next) !== null;
  const nextDate = isCancelled ? (notice.nextDate ?? dates.next) : dates.next;
  const renews = !isFree && !isCancelled && dates.renews;
  return {
    provider,
    name,
    nameSource:
      name === null
        ? null
        : knownName === null
          ? "life"
          : choice?.name
            ? "user"
            : isReadNewest
              ? "provider"
              : "receipt",
    priceUsd: isFree
      ? 0
      : isChoicePrice
        ? (choice?.priceUsd ?? null)
        : isPriceCurrent
          ? (priced?.priceUsd ?? null)
          : isLifePrice
            ? life.priceUsd
            : null,
    interval,
    lastPaidUsd: lastPaid?.amountUsd ?? null,
    lastPaidDate: lastPaid?.date ?? null,
    periodStart: isFree ? null : dates.start,
    nextDate: isFree ? null : nextDate,
    dateSource: isFree || nextDate === null ? null : isCancelled && notice.nextDate !== null ? "receipt" : dates.source,
    dateReadOn: isFree || nextDate === null ? null : isCancelled ? notice.date : dates.readOn,
    renews,
    detectedName,
    choice: choice ? { name: choice.name, priceUsd: choice.priceUsd, nextDate: choice.nextDate } : null,
  };
}

function lastDated(receipts: readonly ReceiptPayment[]): ReceiptPayment | null {
  const last = receipts.at(-1) ?? null;
  if (last === null || last.nextDate !== null) return last;
  return receipts.findLast((receipt) => receipt.nextDate !== null && receipt.nextDate > last.date) ?? last;
}

interface KnownDates {
  start: string | null;
  next: string | null;
  source: BillingSource | null;
  readOn: string | null;
  renews: boolean;
}

const NO_DATES: KnownDates = { start: null, next: null, source: null, readOn: null, renews: true };

function planDates(
  file: BillingFile,
  provider: BillingPlanProvider,
  last: ReceiptPayment | null,
  choiceDate: string | null,
  savedOn: string,
  today: string,
  interval: BillingPlan["interval"],
): KnownDates {
  const read = file.readings[provider]?.dates ?? null;
  const isNewer = last !== null && last.date > savedOn;
  if (choiceDate !== null && !isNewer) {
    if (choiceDate < daysAfter(today, -LATE_PAYMENT_DAYS)) return NO_DATES;
    const start = addBillingMonths(choiceDate, interval === "year" ? -12 : -1);
    return { start, next: choiceDate, source: "user", readOn: savedOn || null, renews: true };
  }
  if (
    read !== null &&
    (last === null || (last.date <= read.readOn && last.nextDate !== read.next)) &&
    read.next >= today
  )
    return { start: read.start, next: read.next, source: "provider", readOn: read.readOn, renews: read.renews };
  if (last?.nextDate == null) {
    return read !== null && !read.renews && (last === null || last.date <= read.readOn)
      ? { start: read.start, next: read.next, source: "provider", readOn: read.readOn, renews: false }
      : NO_DATES;
  }
  const isStopped = read !== null && !read.renews && last.date <= read.readOn;
  return {
    start: last.periodStart ?? last.date,
    next: last.nextDate,
    source: "receipt",
    readOn: last.date,
    renews: !isStopped,
  };
}

export function planChanges(
  file: BillingFile,
  provider: BillingPlanProvider,
  { receipts, notices }: PlanHistory,
): BillingPlanChange[] {
  const change = (date: string, kind: BillingPlanChange["change"], from: string | null, to: string | null) =>
    ({ kind: "changed", provider, date, change: kind, from, to }) as const;
  const found: BillingPlanChange[] = notices
    .filter((notice) => notice.kind === "cancelled")
    .map((notice) => change(notice.date, "cancelled", notice.plan, null));
  let named: ReceiptPayment | null = null;
  let priced: ReceiptPayment | null = null;
  let last: ReceiptPayment | null = null;
  for (const receipt of receipts) {
    const ended = last?.nextDate != null && receipt.date > daysAfter(last.nextDate, USED_TIME_GAP_DAYS);
    if (last === null || ended) found.push(change(receipt.date, "started", null, receipt.plan));
    else if (receipt.plan !== null && named !== null && !isSamePlan(named.plan, receipt.plan))
      found.push(change(receipt.date, "plan", named.plan, receipt.plan));
    else if (
      receipt.full &&
      priced !== null &&
      priced.interval === receipt.interval &&
      isSamePlan(priced.plan, receipt.plan) &&
      Math.abs(priced.priceUsd - receipt.priceUsd) > SAME_PRICE_USD
    )
      found.push(change(receipt.date, "price", dollars(priced.priceUsd), dollars(receipt.priceUsd)));
    if (receipt.plan !== null) named = receipt;
    if (receipt.full) priced = receipt;
    last = receipt;
  }
  const seen = file.changes.filter(
    (entry) =>
      entry.provider === provider &&
      !found.some(
        (known) =>
          billingDayDistance(known.date, entry.date) <= SAME_CHANGE_DAYS &&
          (known.change === entry.change || known.change === "started") &&
          (entry.change === "cancelled" || isSamePlan(known.to, entry.to)),
      ),
  );
  return [...found, ...seen].sort((a, b) => b.date.localeCompare(a.date));
}

function dollars(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

export function lifeWarnings(
  file: BillingFile,
  plans: readonly PlanFacts[],
  payments: readonly BillingPayment[],
  today: string,
): BillingWarning[] {
  const life = lifeBilling(file.life);
  const prices = plans.flatMap(({ provider, name: plan, nameSource, interval, periodStart }) => {
    const least = leastPlanPayment(plan);
    const own = lifePlan(life, provider, (known) => isSamePlan(known, plan), today);
    if (plan === null || least === null || nameSource === "life" || interval !== "month") return [];
    if (own?.priceUsd == null || own.interval !== "month" || own.priceUsd >= least) return [];
    const since = daysAfter(periodStart ?? today, periodStart === null ? -SAME_CHANGE_DAYS : -LATE_PAYMENT_DAYS);
    const isPaid = payments.some(
      (payment) => payment.service === provider && payment.date >= since && payment.amountUsd >= least,
    );
    return isPaid ? [] : [{ kind: "price-check" as const, provider, plan, priceUsd: own.priceUsd, date: periodStart }];
  });
  const missing = undatedLife(life)
    .filter(
      ({ service, priceUsd }) =>
        !payments.some(
          (payment) =>
            payment.service === service &&
            payment.amountUsd >= (priceUsd ?? 0) &&
            payment.amountUsd <= (priceUsd ?? 0) * TAX_MOST_SHARE,
        ),
    )
    .map(({ service, name, priceUsd }) => ({
      kind: "not-counted" as const,
      provider: service,
      name,
      amountUsd: priceUsd,
    }));
  return [...prices, ...missing];
}

export function planWarnings(
  plan: PlanFacts,
  changes: readonly BillingPlanChange[],
  receiptsReady: boolean,
  today: string,
): BillingWarning[] {
  const { provider, nextDate: date } = plan;
  const soon = daysAfter(today, BILLING_LIMITS.soonDays);
  const warnings: BillingWarning[] = [];
  if (date !== null && date >= today && date <= soon)
    warnings.push(
      plan.renews
        ? { kind: "renews-soon", provider, date, amountUsd: plan.priceUsd }
        : { kind: "ends-soon", provider, date },
    );
  if (receiptsReady && plan.renews && date !== null && date < daysAfter(today, -LATE_PAYMENT_DAYS))
    warnings.push({ kind: "no-receipt", provider, date });
  const oldest = daysAfter(today, -BILLING_LIMITS.changeDays);
  return [...warnings, ...changes.filter((change) => change.date >= oldest && change.date <= today)];
}

export function readingChange(
  file: BillingFile,
  provider: BillingPlanProvider,
  name: string | null,
  today: string,
): BillingPlanChange | null {
  const before = file.readings[provider]?.name ?? null;
  if (before === null || name === null || before === name) return null;
  if (name === FREE_PLAN)
    return { kind: "changed", provider, date: today, change: "cancelled", from: before, to: null };
  const change = before === FREE_PLAN ? "started" : "plan";
  return { kind: "changed", provider, date: today, change, from: before, to: name };
}
