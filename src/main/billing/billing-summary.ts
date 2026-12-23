import {
  addBillingMonths,
  BILLING_API_PROVIDERS,
  BILLING_LIMITS,
  BILLING_PLAN_PROVIDERS,
  type BillingApiProvider,
  type BillingKeyProvider,
  type BillingLifeState,
  type BillingMail,
  type BillingMailState,
  type BillingMonth,
  type BillingOverview,
  type BillingPlan,
  type BillingPlanProvider,
  type BillingReadState,
  type BillingReportState,
  type BillingValueState,
  billingDayDistance,
  sumBillingAmounts,
} from "@marion/contracts/ipc";
import { apiCredit, isLowCredit, reportedUse } from "./billing-credits";
import { localDay } from "./billing-days";
import { lifeBilling } from "./billing-life";
import type { MailFact } from "./billing-mails";
import { billingPayments, type KnownPayment, type ReceiptPayment, receiptPayments } from "./billing-payments";
import { lifeWarnings, type PlanFacts, planChanges, planFacts, planHistory, planWarnings } from "./billing-plans";
import type { BillingFile } from "./billing-store";

const FEWEST_MONTHS = 12;
const USE_HISTORY_DAYS = 90;
const SAME_MAIL_DAYS = 2;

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
  reports: Record<BillingKeyProvider, BillingReportState>;
  modal: BillingReadState;
  colab: BillingReadState;
  life: BillingLifeState;
  mail: { state: BillingMailState; accounts: string[]; inboxOnly: boolean; missed: boolean; readAt: string | null };
}

function useValue(rows: readonly BillingUse[]): { usd: number; partial: boolean } | null {
  if (rows.length > 0 && rows.every((row) => row.unpriced === "all")) return null;
  return {
    usd: Math.round(rows.reduce((sum, row) => sum + row.usd, 0) * 100) / 100,
    partial: rows.some((row) => row.unpriced !== "none"),
  };
}

function planWithValue(facts: PlanFacts, state: BillingReadState, today: string, use: MachineUse | null): BillingPlan {
  const { provider } = facts;
  const from = facts.periodStart ?? `${today.slice(0, 7)}-01`;
  const value =
    from > today || !use?.readProviders.includes(provider) || from < use.since
      ? null
      : useValue(use.rows.filter((row) => row.provider === provider && row.kind === "plan" && row.day >= from));
  return {
    ...facts,
    state,
    periodValueUsd: value?.usd ?? null,
    periodValueSince: value === null ? null : from,
    periodValuePartial:
      value !== null &&
      (value.partial ||
        use?.partialProviders.includes(provider) === true ||
        billingDayDistance(from, today) > USE_HISTORY_DAYS),
  };
}

export function planPeriodStarts(file: BillingFile, today: string): string[] {
  const receipts = receiptPayments(file);
  const payments = billingPayments(file, today);
  return BILLING_PLAN_PROVIDERS.flatMap((provider) => {
    const start = planFacts(file, provider, planHistory(file, provider, receipts, payments), today).periodStart;
    return start !== null && start <= today ? [start] : [];
  });
}

function readToday(readAt: string | null, today: string): boolean {
  return readAt !== null && localDay(Date.parse(readAt)) === today;
}

function colabUnits(file: BillingFile, month: string): number | null {
  const days = Object.entries(file.colab.days).filter(([date]) => date.startsWith(month));
  if (days.length === 0) return null;
  return Math.round(days.reduce((sum, [, entry]) => sum + entry.used, 0) * 100) / 100;
}

function paidIn(period: string, payments: readonly KnownPayment[], receiptsReadAt: string | null): number | null {
  const paid = payments.filter((payment) => payment.date.startsWith(period));
  const isRead = receiptsReadAt !== null && localDay(Date.parse(receiptsReadAt)).slice(0, period.length) >= period;
  return paid.length === 0 && !isRead ? null : sumBillingAmounts(paid.map((payment) => payment.amountUsd));
}

function billingMonths(
  file: BillingFile,
  payments: readonly KnownPayment[],
  receiptsReadAt: string | null,
  today: string,
): BillingMonth[] {
  const months: BillingMonth[] = [];
  const reports = Object.values(file.reports);
  const first = payments.at(-1)?.date.slice(0, 7) ?? null;
  for (let back = 0; back < BILLING_LIMITS.months; back += 1) {
    const month = addBillingMonths(`${today.slice(0, 7)}-01`, -back).slice(0, 7);
    if (back >= FEWEST_MONTHS && (first === null || month < first)) break;
    const reported = reports.filter((report) => report.since <= `${month}-01`);
    months.push({
      month,
      paidUsd: paidIn(month, payments, receiptsReadAt),
      apiUsedUsd:
        reported.length === 0
          ? null
          : sumBillingAmounts(reported.map((report) => reportedUse(report, (day) => day.startsWith(month)))),
      modalUsedUsd: file.modal.months[month]?.usedUsd ?? null,
      colabUnits: colabUnits(file, month),
    });
  }
  const last = months.findLastIndex(
    (month) =>
      (month.paidUsd ?? 0) !== 0 ||
      (month.apiUsedUsd ?? 0) > 0 ||
      (month.modalUsedUsd ?? 0) > 0 ||
      (month.colabUnits ?? 0) > 0,
  );
  return months.slice(0, Math.max(1, last + 1));
}

function isMaybeSameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === 0 || b.length === 0 || a.some((reference) => b.includes(reference));
}

function openMails(file: BillingFile, receipts: readonly ReceiptPayment[]): MailFact[] {
  return file.mails
    .filter(
      (mail) =>
        mail.kind === "problem" &&
        file.mailEdits[mail.id] === undefined &&
        !receipts.some(
          (receipt) =>
            receipt.amountUsd === mail.amountUsd &&
            billingDayDistance(receipt.date, mail.date) <= SAME_MAIL_DAYS &&
            (mail.service === null || mail.service === receipt.service) &&
            isMaybeSameOrder(mail.references, receipt.references),
        ),
    )
    .toSorted((a, b) => b.at.localeCompare(a.at));
}

function unreadMail(mail: MailFact): BillingMail {
  return {
    id: mail.id,
    account: mail.account,
    from: mail.from,
    subject: mail.subject,
    date: mail.date,
    problem: mail.problem ?? "amount",
    service: mail.service,
    amountUsd: mail.amountUsd,
  };
}

const API_USE_PROVIDERS = {
  "claude-api": "claude",
  "openai-api": "chatgpt",
  "gemini-api": "google",
} as const satisfies Record<BillingApiProvider, BillingPlanProvider>;

function localApiUse(
  api: BillingApiProvider,
  rows: readonly BillingUse[] | null,
  use: MachineUse | null,
): { localMonthUsd: number | null; localMonthPartial: boolean } {
  const provider = API_USE_PROVIDERS[api];
  const value =
    rows === null || !use?.readProviders.includes(provider)
      ? null
      : useValue(rows.filter((row) => row.provider === provider && row.kind === "api"));
  return {
    localMonthUsd: value?.usd ?? null,
    localMonthPartial: value !== null && (value.partial || use?.partialProviders.includes(provider) === true),
  };
}

export function billingOverview(
  file: BillingFile,
  states: BillingStates,
  use: MachineUse | null,
  today: string,
): BillingOverview {
  const month = today.slice(0, 7);
  const receipts = receiptPayments(file);
  const payments = billingPayments(file, today);
  const life = lifeBilling(file.life);
  const lifeFound = life === null ? 0 : life.subscriptions.length + life.expenses.length;
  const unread = openMails(file, receipts);
  const isPartialRead = states.mail.inboxOnly || states.mail.missed;
  const receiptsReadAt = isPartialRead ? null : states.mail.readAt;
  const paidReadAt =
    [receiptsReadAt, lifeFound > 0 ? (file.life?.readAt ?? null) : null]
      .filter((readAt) => readAt !== null)
      .sort()
      .at(-1) ?? null;
  const areReceiptsReady = states.mail.state === "ready" && !isPartialRead;
  const histories = BILLING_PLAN_PROVIDERS.map((provider) => {
    const history = planHistory(file, provider, receipts, payments);
    return { facts: planFacts(file, provider, history, today), changes: planChanges(file, provider, history) };
  });
  const readCredits = BILLING_API_PROVIDERS.map((provider) =>
    apiCredit(
      file,
      provider,
      payments,
      unread,
      provider === "gemini-api" ? "no-report" : states.reports[provider],
      receiptsReadAt,
      today,
    ),
  );
  const inMonth = use && use.readProviders.length > 0 ? use.rows.filter((row) => row.day.startsWith(month)) : null;
  const credits = readCredits.map(({ isCurrent: _isCurrent, ...credit }) => ({
    ...credit,
    ...localApiUse(credit.provider, inMonth, use),
  }));
  const known = credits.flatMap((credit) => credit.leftUsd ?? []);
  const modalMonth = file.modal.months[month] ?? null;
  const planValue = inMonth && useValue(inMonth.filter((row) => row.kind === "plan"));
  return {
    today,
    plans: histories.map(({ facts }) => planWithValue(facts, states.plans[facts.provider], today, use)),
    credits,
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
      monthUnits: colabUnits(file, month) ?? 0,
    },
    receipts: {
      state: states.mail.state,
      accounts: states.mail.accounts,
      inboxOnly: states.mail.inboxOnly,
      missed: states.mail.missed,
      readAt: states.mail.readAt,
      unread: unread.slice(0, BILLING_LIMITS.mails).map(unreadMail),
    },
    life: { state: states.life, readAt: file.life?.readAt ?? null, found: lifeFound },
    payments: payments.slice(0, BILLING_LIMITS.payments).map(({ at: _at, ...payment }) => payment),
    months: billingMonths(file, payments, paidReadAt, today),
    totals: {
      monthUsd: paidIn(month, payments, paidReadAt),
      yearUsd: paidIn(today.slice(0, 4), payments, paidReadAt),
      allUsd: paidIn("", payments, paidReadAt),
      since: payments.at(-1)?.date ?? null,
      creditLeftUsd: known.length === 0 ? null : sumBillingAmounts(known),
      creditMissing: credits.flatMap((credit) => (credit.leftUsd === null ? [credit.provider] : [])),
    },
    warnings: [
      ...lifeWarnings(
        file,
        histories.map(({ facts }) => facts),
        payments,
        today,
      ),
      ...readCredits
        .filter(isLowCredit)
        .map(({ provider, leftUsd }) => ({ kind: "low-credit" as const, provider, leftUsd })),
      ...histories.flatMap(({ facts, changes }) => planWarnings(facts, changes, areReceiptsReady, today)),
    ].slice(0, BILLING_LIMITS.warnings),
    agentIds: [...file.agentIds],
    valueState: states.value,
    monthPlanValueUsd: planValue?.usd ?? null,
    monthValuePartial:
      (inMonth !== null && (planValue?.partial ?? true)) ||
      (use?.partialProviders.length ?? 0) > 0 ||
      (inMonth ?? []).some((row) => row.kind === "unknown"),
    valueMissing: [...(use?.missingProviders ?? [])],
  };
}
