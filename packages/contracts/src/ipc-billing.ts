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

export const BILLING_PAYMENT_SOURCES = ["typed", "confirmed", "pasted"] as const;
export type BillingPaymentSource = (typeof BILLING_PAYMENT_SOURCES)[number];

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

export const BILLING_LIST_PRICES: Readonly<
  Record<BillingPlanProvider, readonly { readonly name: string; readonly priceUsd: number }[]>
> = {
  claude: [
    { name: "Pro", priceUsd: 20 },
    { name: "Max 5x", priceUsd: 100 },
    { name: "Max 20x", priceUsd: 200 },
  ],
  chatgpt: [
    { name: "Go", priceUsd: 8 },
    { name: "Plus", priceUsd: 20 },
    { name: "Pro 5x", priceUsd: 100 },
    { name: "Pro 20x", priceUsd: 200 },
  ],
  google: [
    { name: "AI Plus", priceUsd: 7.99 },
    { name: "AI Pro", priceUsd: 19.99 },
    { name: "AI Ultra 5x", priceUsd: 100 },
    { name: "AI Ultra 20x", priceUsd: 200 },
  ],
};

export function billingListPrice(provider: BillingPlanProvider, name: string | null): number | null {
  return BILLING_LIST_PRICES[provider].find((plan) => plan.name === name)?.priceUsd ?? null;
}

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
  periodValuePartial: boolean;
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
  monthValuePartial: boolean;
  valueMissing: BillingPlanProvider[];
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
  source: BillingPaymentSource;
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
  return billingCalendarDay(Number(match[1]), Number(match[2]), Number(match[3])) === value;
}

export function billingCalendarDay(year: number, month: number, day: number): string | null {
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

export function isFarBillingDate(nextDate: string, interval: BillingInterval, today: string): boolean {
  return nextDate > billingPeriodAt(nextDate, interval, today).next;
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
