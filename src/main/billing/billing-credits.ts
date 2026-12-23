import {
  BILLING_LIMITS,
  type BillingApiCredit,
  type BillingApiProvider,
  type BillingPayment,
  type BillingReportState,
  sumBillingAmounts,
} from "@marion/contracts/ipc";
import { daysAfter, localDay } from "./billing-days";
import type { MailFact } from "./billing-mails";
import type { KnownPayment } from "./billing-payments";
import type { BillingFile, CostReport, TypedBalance } from "./billing-store";

const CREDIT_LIFE_DAYS = 365;
const LATE_RECEIPT_MS = 60 * 60_000;

function reportOf(file: BillingFile, provider: BillingApiProvider): CostReport | null {
  return provider === "gemini-api" ? null : (file.reports[provider] ?? null);
}

function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function reportedUse(report: CostReport, isWanted: (day: string) => boolean = () => true): number {
  const used = Object.entries(report.days).reduce((sum, [day, usd]) => (isWanted(day) ? sum + usd : sum), 0);
  return Math.max(0, cents(used));
}

function creditsOf(payments: readonly BillingPayment[]): number | null {
  if (payments.some((payment) => payment.taxUsd === null)) return null;
  return sumBillingAmounts(payments.map(({ amountUsd, taxUsd }) => creditOf(amountUsd, taxUsd ?? 0)));
}

function creditOf(amountUsd: number, taxUsd: number): number {
  return amountUsd < 0 ? amountUsd + taxUsd : amountUsd - taxUsd;
}

function isAfterBalance(payment: KnownPayment, balance: TypedBalance): boolean {
  if (payment.at === null) return payment.date > balance.on;
  return Date.parse(payment.at) > Date.parse(balance.at) && payment.date >= balance.on;
}

function isAfter(payment: KnownPayment, until: number): boolean {
  return payment.at === null ? payment.date > localDay(until) : Date.parse(payment.at) > until;
}

function isMaybeInBalance(payment: KnownPayment, balance: TypedBalance): boolean {
  return payment.at !== null && Date.parse(payment.at) <= Date.parse(balance.at) + LATE_RECEIPT_MS;
}

function firstCreditDay(payments: readonly KnownPayment[]): string | null {
  return (
    payments.map(({ date, at }) => (at !== null && at.slice(0, 10) < date ? at.slice(0, 10) : date)).sort()[0] ?? null
  );
}

export interface ReadCredit extends Omit<BillingApiCredit, "localMonthUsd" | "localMonthPartial"> {
  isCurrent: boolean;
}

const NOTHING_LEFT = {
  leftUsd: null,
  leftSource: null,
  leftReadOn: null,
  leftFollowsUse: false,
  isCurrent: false,
} as const;

export function apiCredit(
  file: BillingFile,
  provider: BillingApiProvider,
  payments: readonly KnownPayment[],
  unread: readonly MailFact[],
  state: BillingReportState,
  receiptsReadAt: string | null,
  today: string,
): ReadCredit {
  const report = reportOf(file, provider);
  const balance = file.balances[provider] ?? null;
  const own = payments.filter((payment) => payment.service === provider);
  const open = unread.filter((mail) => mail.service === provider || mail.service === null);
  const bought = creditsOf(own);
  const month = today.slice(0, 7);
  const allUse = report ? reportedUse(report) : null;
  const isUnread = own.length === 0 && receiptsReadAt === null;
  const base = {
    provider,
    report: state,
    readAt: report?.readAt ?? null,
    boughtUsd: isUnread ? null : bought,
    paidUsd: isUnread ? null : sumBillingAmounts(own.map((payment) => payment.amountUsd)),
    monthUsedUsd: report && report.since <= `${month}-01` ? reportedUse(report, (day) => day.startsWith(month)) : null,
    usedUsd: allUse,
  };
  if (balance) return { ...base, ...typedCredit(balance, own, open, bought, report, receiptsReadAt) };
  const known = report && receiptsReadAt !== null ? [report.readAt, receiptsReadAt].map(Date.parse) : null;
  const until = known === null ? null : Math.min(...known);
  const counted = until === null ? [] : own.filter((payment) => !isAfter(payment, until));
  const firstDay = firstCreditDay(counted);
  const countedUsd = creditsOf(counted);
  if (report === null || until === null || firstDay === null || countedUsd === null || open.length > 0)
    return { ...base, ...NOTHING_LEFT };
  const untilDay = new Date(until).toISOString().slice(0, 10);
  const leftUsd = cents(countedUsd - reportedUse(report, (day) => day <= untilDay));
  const isWhole =
    report.since <= firstDay &&
    firstDay >= daysAfter(today, -CREDIT_LIFE_DAYS) &&
    reportedUse(report, (day) => day < firstDay) === 0 &&
    leftUsd >= 0;
  if (!isWhole) return { ...base, ...NOTHING_LEFT };
  return {
    ...base,
    leftUsd,
    leftSource: "calculated",
    leftReadOn: localDay(until),
    leftFollowsUse: true,
    isCurrent: counted.length === own.length,
  };
}

function typedCredit(
  balance: TypedBalance,
  own: readonly KnownPayment[],
  open: readonly MailFact[],
  bought: number | null,
  report: CostReport | null,
  receiptsReadAt: string | null,
): Pick<ReadCredit, "usedUsd" | "leftUsd" | "leftSource" | "leftReadOn" | "leftFollowsUse" | "isCurrent"> {
  const typedDay = balance.at.slice(0, 10);
  const after = own.filter((payment) => isAfterBalance(payment, balance));
  const added = creditsOf(after);
  const isClear =
    !after.some((payment) => isMaybeInBalance(payment, balance)) &&
    !open.some((mail) => Date.parse(mail.at) > Date.parse(balance.at));
  const isSameDayUse = report !== null && cents(report.days[typedDay] ?? 0) === cents(balance.dayUsd ?? 0);
  const typed = { leftSource: "typed", leftReadOn: balance.on } as const;
  const allUse = report ? reportedUse(report) : null;
  if (added === null || !isClear)
    return { ...typed, usedUsd: allUse, leftUsd: balance.usd, leftFollowsUse: false, isCurrent: false };
  const follows = isSameDayUse && report.since <= typedDay;
  const leftUsd = cents(balance.usd + added - (follows ? reportedUse(report, (day) => day > typedDay) : 0));
  const spent = bought === null ? null : cents(bought - leftUsd);
  const isSpentKnown = spent !== null && spent >= 0 && own.length > 0 && receiptsReadAt !== null && open.length === 0;
  return {
    ...typed,
    usedUsd: allUse ?? (isSpentKnown ? spent : null),
    leftUsd,
    leftFollowsUse: follows,
    isCurrent: true,
  };
}

export function isLowCredit(credit: ReadCredit): credit is ReadCredit & { leftUsd: number } {
  return credit.isCurrent && credit.leftUsd !== null && credit.leftUsd < BILLING_LIMITS.lowCreditUsd;
}
