import {
  BILLING_LIMITS,
  type BillingApiCredit,
  type BillingApiProvider,
  type BillingPayment,
  type BillingReportState,
  sumBillingAmounts,
} from "@marion/contracts/ipc";
import { daysAfter, localDay } from "./billing-days";
import type { KnownPayment } from "./billing-payments";
import type { BillingFile, CostReport, TypedBalance } from "./billing-store";

const CREDIT_LIFE_DAYS = 365;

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

function creditOf(payment: BillingPayment): number {
  const tax = payment.taxUsd ?? 0;
  return payment.amountUsd < 0 ? payment.amountUsd + tax : payment.amountUsd - tax;
}

function isAfterBalance(payment: KnownPayment, balance: TypedBalance): boolean {
  if (payment.at === null) return payment.date > balance.on;
  return Date.parse(payment.at) > Date.parse(balance.at) && payment.date >= balance.on;
}

export function apiCredit(
  file: BillingFile,
  provider: BillingApiProvider,
  payments: readonly KnownPayment[],
  state: BillingReportState,
  receiptsReadAt: string | null,
  today: string,
): BillingApiCredit {
  const report = reportOf(file, provider);
  const balance = file.balances[provider] ?? null;
  const own = payments.filter((payment) => payment.service === provider);
  const bought = sumBillingAmounts(own.map(creditOf));
  const firstDay = own.map((payment) => payment.date).sort()[0] ?? null;
  const month = today.slice(0, 7);
  const allUse = report ? reportedUse(report) : null;
  const base = {
    provider,
    report: state,
    readAt: report?.readAt ?? null,
    boughtUsd: own.length === 0 && receiptsReadAt === null ? null : bought,
    monthUsedUsd: report && report.since <= `${month}-01` ? reportedUse(report, (day) => day.startsWith(month)) : null,
  };
  if (balance) {
    const typedDay = balance.at.slice(0, 10);
    const added = sumBillingAmounts(own.filter((payment) => isAfterBalance(payment, balance)).map(creditOf));
    const follows = report !== null && report.since <= daysAfter(typedDay, 1);
    const leftUsd = cents(balance.usd + added - (follows ? reportedUse(report, (day) => day > typedDay) : 0));
    const spent = cents(bought - leftUsd);
    return {
      ...base,
      usedUsd: allUse ?? (own.length > 0 && receiptsReadAt !== null && spent >= 0 ? spent : null),
      leftUsd,
      leftSource: "typed",
      leftReadOn: balance.on,
      leftFollowsUse: follows,
    };
  }
  const known = report && receiptsReadAt !== null ? [report.readAt, receiptsReadAt].map(Date.parse) : null;
  const until = known === null ? null : Math.min(...known);
  if (report === null || until === null || firstDay === null) return { ...base, ...NOTHING_LEFT, usedUsd: allUse };
  const untilDay = new Date(until).toISOString().slice(0, 10);
  const leftUsd = cents(bought - reportedUse(report, (day) => day <= untilDay));
  const isWhole = report.since <= firstDay && firstDay >= daysAfter(today, -CREDIT_LIFE_DAYS) && leftUsd >= 0;
  if (!isWhole) return { ...base, ...NOTHING_LEFT, usedUsd: allUse };
  return {
    ...base,
    usedUsd: allUse,
    leftUsd,
    leftSource: "calculated",
    leftReadOn: localDay(until),
    leftFollowsUse: true,
  };
}

const NOTHING_LEFT = { leftUsd: null, leftSource: null, leftReadOn: null, leftFollowsUse: false } as const;

export function isLowCredit(credit: BillingApiCredit): credit is BillingApiCredit & { leftUsd: number } {
  return credit.leftUsd !== null && credit.leftUsd < BILLING_LIMITS.lowCreditUsd;
}
