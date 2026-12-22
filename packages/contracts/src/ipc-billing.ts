export const BILLING_PLAN_PROVIDERS = ["claude", "chatgpt", "google"] as const;
export type BillingPlanProvider = (typeof BILLING_PLAN_PROVIDERS)[number];

export const BILLING_SERVICES = [...BILLING_PLAN_PROVIDERS, "colab", "modal", "other"] as const;
export type BillingService = (typeof BILLING_SERVICES)[number];

export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const BILLING_SOURCES = ["provider", "estimated", "user"] as const;
export type BillingSource = (typeof BILLING_SOURCES)[number];

export const BILLING_READ_STATES = ["ready", "not-set-up", "signed-out", "failed", "unread"] as const;
export type BillingReadState = (typeof BILLING_READ_STATES)[number];

export const BILLING_VALUE_STATES = ["ready", "not-allowed", "failed", "unread"] as const;
export type BillingValueState = (typeof BILLING_VALUE_STATES)[number];

export const BILLING_PAYMENT_STATES = ["confirmed", "estimated", "unknown"] as const;
export type BillingPaymentState = (typeof BILLING_PAYMENT_STATES)[number];

export const BILLING_LIMITS = {
  payments: 2_000,
  paymentsPerRequest: 500,
  amountUsd: 1_000_000,
  name: 80,
  note: 200,
  id: 100,
  months: 600,
  pastedText: 200_000,
} as const;

export interface BillingPlanChoice {
  name: string | null;
  priceUsd: number | null;
  nextDate: string | null;
}

export interface BillingPlan {
  provider: BillingPlanProvider;
  state: BillingReadState;
  readAt: string | null;
  name: string | null;
  priceUsd: number | null;
  priceSource: "list" | "user" | null;
  interval: BillingInterval;
  periodStart: string | null;
  nextDate: string | null;
  dateSource: BillingSource | null;
  renews: boolean;
  periodValueUsd: number | null;
  detected: { name: string | null; priceUsd: number | null };
  choice: BillingPlanChoice | null;
}

export interface BillingPayment {
  id: string;
  service: BillingService;
  date: string;
  amountUsd: number | null;
  note: string;
  state: BillingPaymentState;
}

export interface BillingModal {
  state: BillingReadState;
  readAt: string | null;
  usedUsd: number | null;
  coveredUsd: number | null;
  billedUsd: number | null;
}

export interface BillingColab {
  state: BillingReadState;
  readAt: string | null;
  balanceUnits: number | null;
  unitsPerHour: number | null;
  monthUnits: number;
  monthListUsd: number;
}

export interface BillingMonth {
  month: string;
  confirmedUsd: number;
  estimatedUsd: number;
  unknownPayments: number;
  modalUsedUsd: number | null;
  colabUnits: number | null;
}

export interface BillingSum {
  confirmedUsd: number;
  estimatedUsd: number;
  unknownPayments: number;
}

export interface BillingOverview {
  today: string;
  plans: BillingPlan[];
  modal: BillingModal;
  colab: BillingColab;
  payments: BillingPayment[];
  months: BillingMonth[];
  totals: { month: BillingSum; year: BillingSum; all: BillingSum };
  valueState: BillingValueState;
  monthPlanValueUsd: number | null;
  monthApiUseUsd: number | null;
}

export interface BillingOverviewInput {
  refresh: boolean;
}

export interface BillingPlanInput extends BillingPlanChoice {
  provider: BillingPlanProvider;
  interval: BillingInterval;
}

export interface BillingPaymentInput {
  date: string;
  amountUsd: number;
  note: string;
}

export interface BillingAddPaymentsInput {
  service: BillingService;
  payments: BillingPaymentInput[];
}

export interface BillingEditPaymentInput extends BillingPaymentInput {
  id: string;
  service: BillingService;
}

export interface BillingPaymentReference {
  id: string;
}

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

export function isBillingDay(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  return calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) === value;
}

function calendarDay(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > monthLength(year, month)) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthLength(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addBillingMonths(day: string, months: number): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  const nextDate = Math.min(date, monthLength(nextYear, nextMonth));
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(nextDate).padStart(2, "0")}`;
}

export function billingDayDistance(a: string, b: string): number {
  return Math.round(Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

export function billingPeriodAt(
  anchor: string,
  interval: BillingInterval,
  today: string,
): { start: string; next: string } {
  const step = interval === "year" ? 12 : 1;
  const [anchorYear = 0, anchorMonth = 1] = anchor.split("-").map(Number);
  const [year = 0, month = 1] = today.split("-").map(Number);
  let count = Math.floor((year * 12 + month - (anchorYear * 12 + anchorMonth)) / step);
  if (addBillingMonths(anchor, count * step) > today) count -= 1;
  return { start: addBillingMonths(anchor, count * step), next: addBillingMonths(anchor, (count + 1) * step) };
}

export function sumBillingPayments(payments: readonly BillingPayment[]): BillingSum {
  const sum: BillingSum = { confirmedUsd: 0, estimatedUsd: 0, unknownPayments: 0 };
  for (const payment of payments) {
    if (payment.amountUsd === null) sum.unknownPayments += 1;
    else if (payment.state === "confirmed") sum.confirmedUsd += payment.amountUsd;
    else sum.estimatedUsd += payment.amountUsd;
  }
  return { ...sum, confirmedUsd: roundCents(sum.confirmedUsd), estimatedUsd: roundCents(sum.estimatedUsd) };
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_WORD = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const TOKEN_PATTERN = new RegExp(
  [
    "(?<iso>\\b\\d{4}-\\d{2}-\\d{2})(?:T[\\d:.]+Z?)?",
    `(?<monthFirst>\\b${MONTH_WORD}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b)`,
    `(?<dayFirst>\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_WORD},?\\s+\\d{4}\\b)`,
    "(?<slash>\\b\\d{1,2}/\\d{1,2}/\\d{4}\\b)",
    "(?<foreign>(?:[€£¥₹]|\\b(?:EUR|GBP|CAD|AUD|JPY|INR)\\b)\\s?\\d[\\d,.]*|\\d[\\d,.]*\\s?(?:[€£¥₹]|(?:EUR|GBP|CAD|AUD|JPY|INR)\\b))",
    "(?<subtotal>\\bsub-?total\\b)",
    "(?<total>\\btotal\\b)",
    "(?<amount>[-−+]?\\(?(?:US)?\\$\\s?[-−]?\\d[\\d,]*(?:\\.\\d{1,2})?|\\b\\d[\\d,]*\\.\\d{2}(?:\\s?USD)?\\b)",
    "(?<unpaid>\\b(?:void(?:ed)?|failed|draft|open|unpaid|past due|declined|upcoming|cancell?ed|uncollectible|refund(?:ed)?)\\b)",
  ].join("|"),
  "giu",
);

export interface ParsedBillingHistory {
  payments: BillingPaymentInput[];
  skipped: number;
}

interface HistoryRow {
  date: string | null;
  amountUsd: number | null;
  refused: boolean;
  part: "total" | "subtotal" | null;
}

const DATE_RANGE_JOIN = /^\s*(?:[-–—]|to|until)\s*$/iu;

export function parseBillingHistory(text: string, service: BillingService = "other"): ParsedBillingHistory {
  const sign = service === "google" || service === "colab" ? -1 : 1;
  let dateEnd = 0;
  const rows: HistoryRow[] = [];
  let row: HistoryRow | null = null;
  for (const match of text.slice(0, BILLING_LIMITS.pastedText).matchAll(TOKEN_PATTERN)) {
    const groups = match.groups ?? {};
    const isDate = groups.iso ?? groups.monthFirst ?? groups.dayFirst ?? groups.slash;
    if (isDate !== undefined) {
      const joined = row !== null && DATE_RANGE_JOIN.test(text.slice(dateEnd, match.index));
      dateEnd = match.index + match[0].length;
      if (joined) continue;
      const date = historyDate(groups);
      if (row && row.amountUsd === null && !row.refused && row.date !== null && row.date === date) continue;
      row = { date, amountUsd: null, refused: false, part: null };
      rows.push(row);
    } else if (!row) continue;
    else if (groups.unpaid !== undefined || groups.foreign !== undefined) row.refused = true;
    else if (groups.subtotal !== undefined) row.part = "subtotal";
    else if (groups.total !== undefined) row.part = row.part === "subtotal" ? "total" : null;
    else if (groups.amount !== undefined && (row.amountUsd === null || row.part === "total")) {
      row.amountUsd = historyAmount(groups.amount, sign);
      if (row.part === "total") row.part = null;
    }
  }
  const payments = rows.flatMap((entry) =>
    entry.date !== null && entry.amountUsd !== null && entry.amountUsd > 0 && !entry.refused
      ? [{ date: entry.date, amountUsd: entry.amountUsd, note: "" }]
      : [],
  );
  return { payments, skipped: rows.length - payments.length };
}

function historyDate(groups: Record<string, string | undefined>): string | null {
  if (groups.iso) return isBillingDay(groups.iso) ? groups.iso : null;
  if (groups.slash) {
    const [month = 0, day = 0, year = 0] = groups.slash.split("/").map(Number);
    return calendarDay(year, month, day);
  }
  const text = (groups.monthFirst ?? groups.dayFirst ?? "").toLowerCase();
  const month = MONTH_NAMES.findIndex((name) => new RegExp(`\\b${name}`, "u").test(text)) + 1;
  const [first = 0, second = 0] = (text.match(/\d+/gu) ?? []).map(Number);
  return calendarDay(second, month, first);
}

function historyAmount(text: string, sign: 1 | -1): number | null {
  const value = Number(text.replace(/[^\d.]/gu, ""));
  if (!Number.isFinite(value) || value > BILLING_LIMITS.amountUsd) return null;
  if (sign === -1 && text.includes("+")) return -value;
  return /[-−(]/u.test(text) ? -value * sign : value;
}
