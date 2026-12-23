export const BILLING_PLAN_PROVIDERS = ["claude", "chatgpt", "google"] as const;
export type BillingPlanProvider = (typeof BILLING_PLAN_PROVIDERS)[number];

export const BILLING_API_PROVIDERS = ["claude-api", "openai-api", "gemini-api"] as const;
export type BillingApiProvider = (typeof BILLING_API_PROVIDERS)[number];

export const BILLING_KEY_PROVIDERS = ["claude-api", "openai-api"] as const;
export type BillingKeyProvider = (typeof BILLING_KEY_PROVIDERS)[number];

export const BILLING_SERVICES = [
  ...BILLING_PLAN_PROVIDERS,
  ...BILLING_API_PROVIDERS,
  "colab",
  "modal",
  "other",
] as const;
export type BillingService = (typeof BILLING_SERVICES)[number];

export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const BILLING_SOURCES = ["receipt", "provider", "user", "life"] as const;
export type BillingSource = (typeof BILLING_SOURCES)[number];

export const BILLING_READ_STATES = ["ready", "not-set-up", "signed-out", "failed", "unread"] as const;
export type BillingReadState = (typeof BILLING_READ_STATES)[number];

export const BILLING_VALUE_STATES = ["ready", "not-allowed", "failed", "unread"] as const;
export type BillingValueState = (typeof BILLING_VALUE_STATES)[number];

export const BILLING_PAYMENT_SOURCES = ["receipt", "pasted", "typed", "life"] as const;
export type BillingPaymentSource = (typeof BILLING_PAYMENT_SOURCES)[number];

export const BILLING_MAIL_STATES = ["not-set-up", "ready", "refused", "failed", "unread"] as const;
export type BillingMailState = (typeof BILLING_MAIL_STATES)[number];

export const BILLING_LIFE_STATES = ["not-set-up", "ready", "needs-update", "refused", "failed", "unread"] as const;
export type BillingLifeState = (typeof BILLING_LIFE_STATES)[number];

export const BILLING_REPORT_STATES = [
  "no-report",
  "no-key",
  "no-data",
  "ready",
  "refused",
  "failed",
  "unread",
] as const;
export type BillingReportState = (typeof BILLING_REPORT_STATES)[number];

export const BILLING_MAIL_PROBLEMS = ["amount", "currency", "service", "sender", "unproven"] as const;
export type BillingMailProblem = (typeof BILLING_MAIL_PROBLEMS)[number];

export const BILLING_CHANGE_KINDS = ["started", "plan", "price", "cancelled"] as const;
type BillingChangeKind = (typeof BILLING_CHANGE_KINDS)[number];

export const BILLING_CREDIT_SOURCES = ["typed", "calculated"] as const;
type BillingCreditSource = (typeof BILLING_CREDIT_SOURCES)[number];

export const BILLING_LIMITS = {
  payments: 5_000,
  paymentsPerRequest: 500,
  amountUsd: 1_000_000,
  name: 80,
  note: 200,
  id: 100,
  months: 600,
  pastedText: 200_000,
  key: 400,
  subject: 200,
  address: 254,
  messageId: 1_000,
  mails: 200,
  agents: 500,
  warnings: 50,
  lowCreditUsd: 5,
  soonDays: 7,
  changeDays: 30,
} as const;

export const BILLING_PLAN_NAMES: Readonly<Record<BillingPlanProvider, readonly string[]>> = {
  claude: ["Pro", "Max 5x", "Max 20x"],
  chatgpt: ["Go", "Plus", "Pro 5x", "Pro 20x"],
  google: ["AI Plus", "AI Pro", "AI Ultra 5x", "AI Ultra 20x"],
};

export const BILLING_PLAN_LIST_USD: Readonly<Partial<Record<string, number>>> = {
  "Max 5x": 100,
  "Max 20x": 200,
  "Pro 5x": 100,
  "Pro 20x": 200,
  "AI Ultra 5x": 99.99,
  "AI Ultra 20x": 199.99,
};

export interface BillingPlanChoice {
  name: string | null;
  priceUsd: number | null;
  nextDate: string | null;
}

export interface BillingPlan {
  provider: BillingPlanProvider;
  state: BillingReadState;
  name: string | null;
  nameSource: BillingSource | null;
  priceUsd: number | null;
  interval: BillingInterval;
  lastPaidUsd: number | null;
  lastPaidDate: string | null;
  periodStart: string | null;
  nextDate: string | null;
  dateSource: BillingSource | null;
  dateReadOn: string | null;
  renews: boolean;
  periodValueUsd: number | null;
  periodValueSince: string | null;
  periodValuePartial: boolean;
  detectedName: string | null;
  choice: BillingPlanChoice | null;
}

export interface BillingPayment {
  id: string;
  service: BillingService;
  date: string;
  amountUsd: number;
  taxUsd: number | null;
  note: string;
  source: BillingPaymentSource;
}

export interface BillingApiCredit {
  provider: BillingApiProvider;
  report: BillingReportState;
  readAt: string | null;
  boughtUsd: number | null;
  paidUsd: number | null;
  usedUsd: number | null;
  monthUsedUsd: number | null;
  leftUsd: number | null;
  leftSource: BillingCreditSource | null;
  leftReadOn: string | null;
  leftFollowsUse: boolean;
  localMonthUsd: number | null;
  localMonthPartial: boolean;
}

export interface BillingMail {
  id: string;
  account: string;
  from: string;
  subject: string;
  date: string;
  problem: BillingMailProblem;
  service: BillingService | null;
  amountUsd: number | null;
}

export interface BillingPlanChange {
  kind: "changed";
  provider: BillingPlanProvider;
  date: string;
  change: BillingChangeKind;
  from: string | null;
  to: string | null;
}

export type BillingWarning =
  | { kind: "low-credit"; provider: BillingApiProvider; leftUsd: number }
  | { kind: "renews-soon"; provider: BillingPlanProvider; date: string; amountUsd: number | null }
  | { kind: "ends-soon"; provider: BillingPlanProvider; date: string }
  | { kind: "no-receipt"; provider: BillingPlanProvider; date: string }
  | { kind: "price-check"; provider: BillingPlanProvider; plan: string; priceUsd: number; date: string | null }
  | { kind: "not-counted"; provider: BillingService; name: string; amountUsd: number | null }
  | BillingPlanChange;

interface BillingModal {
  state: BillingReadState;
  readAt: string | null;
  usedUsd: number | null;
  coveredUsd: number | null;
  billedUsd: number | null;
}

interface BillingColab {
  state: BillingReadState;
  readAt: string | null;
  balanceUnits: number | null;
  unitsPerHour: number | null;
  monthUnits: number;
}

export interface BillingMonth {
  month: string;
  paidUsd: number | null;
  apiUsedUsd: number | null;
  modalUsedUsd: number | null;
  colabUnits: number | null;
}

interface BillingTotals {
  monthUsd: number | null;
  yearUsd: number | null;
  allUsd: number | null;
  since: string | null;
  creditLeftUsd: number | null;
  creditMissing: BillingApiProvider[];
}

interface BillingReceipts {
  state: BillingMailState;
  accounts: string[];
  inboxOnly: boolean;
  missed: boolean;
  readAt: string | null;
  unread: BillingMail[];
}

interface BillingLife {
  state: BillingLifeState;
  readAt: string | null;
  found: number;
}

export interface BillingOverview {
  today: string;
  plans: BillingPlan[];
  credits: BillingApiCredit[];
  modal: BillingModal;
  colab: BillingColab;
  receipts: BillingReceipts;
  life: BillingLife;
  payments: BillingPayment[];
  months: BillingMonth[];
  totals: BillingTotals;
  warnings: BillingWarning[];
  agentIds: string[];
  valueState: BillingValueState;
  monthPlanValueUsd: number | null;
  monthValuePartial: boolean;
  valueMissing: BillingPlanProvider[];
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
  source: "typed" | "pasted";
  payments: BillingPaymentInput[];
  mailId?: string;
}

export interface BillingEditPaymentInput extends BillingPaymentInput {
  id: string;
  service: BillingService;
}

export interface BillingPaymentReference {
  id: string;
}

export interface BillingMailReference {
  id: string;
}

export interface BillingKeyInput {
  provider: BillingKeyProvider;
  key: string | null;
}

export interface BillingBalanceInput {
  provider: BillingApiProvider;
  balanceUsd: number | null;
}

export interface BillingAgentsInput {
  agentIds: string[];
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

export function isFarBillingDate(nextDate: string, interval: BillingInterval, today: string): boolean {
  return nextDate > addBillingMonths(today, interval === "year" ? 12 : 1);
}

export function sumBillingAmounts(amounts: readonly number[]): number {
  return amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}
