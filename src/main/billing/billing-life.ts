import {
  addBillingMonths,
  BILLING_LIMITS,
  BILLING_PLAN_LIST_USD,
  BILLING_PLAN_NAMES,
  BILLING_PLAN_PROVIDERS,
  type BillingInterval,
  type BillingPlanProvider,
  type BillingService,
  isBillingDay,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";
import { daysAfter } from "./billing-days";

export const MARION_LIFE_BILLING_TOOL = "list_ai_payments";
export const LIFE_PAYMENT_PREFIX = "life:";
const LIFE_CYCLES = ["weekly", "monthly", "quarterly", "yearly", "once"] as const;
type LifeCycle = (typeof LIFE_CYCLES)[number];

const CYCLE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 } as const;
const LIFE_ID_LIMIT = 80;
const LIFE_ROWS = 2_000;
const LIFE_CHANGES = 200;
const LIFE_CHARGES = 2_000;
const LEAST_LIST_SHARE = 0.5;

interface LifeChange {
  on: string;
  fromUsd: number | null;
  toUsd: number | null;
}

export interface LifeSubscription {
  id: string;
  name: string;
  service: BillingService;
  plan: string | null;
  priceUsd: number | null;
  cycle: LifeCycle;
  first: string | null;
  active: boolean;
  cancelledOn: string | null;
  changes: LifeChange[];
}

export interface LifeExpense {
  id: string;
  name: string;
  service: BillingService;
  likely: BillingPlanProvider | null;
  date: string;
  amountUsd: number;
}

export interface LifeReading {
  readAt: string;
  answer: DynamicRecord;
}

export interface LifeBilling {
  subscriptions: LifeSubscription[];
  expenses: LifeExpense[];
}

export interface LifeCharge {
  id: string;
  subscription: string | null;
  service: BillingService;
  likely: BillingPlanProvider | null;
  date: string;
  amountUsd: number;
  note: string;
  renews: boolean;
}

export interface LifePlan {
  name: string | null;
  priceUsd: number | null;
  interval: BillingInterval | null;
  start: string | null;
  next: string | null;
  renews: boolean;
}

const API_WORDS = /\b(?:api|console|platform|ai studio)\b/u;
const PRODUCTS = [
  { words: /\bcolab\b/u, plan: null, api: "colab" },
  { words: /\bmodal\b/u, plan: null, api: "modal" },
  { words: /claude|anthropic/u, plan: "claude", api: "claude-api" },
  { words: /chat ?gpt|openai|codex/u, plan: "chatgpt", api: "openai-api" },
  {
    words: /gemini|google ai|ai studio|antigravity|google one.*\b(?:ai|premium)\b/u,
    plan: "google",
    api: "gemini-api",
  },
] as const satisfies readonly { words: RegExp; plan: BillingPlanProvider | null; api: BillingService }[];
const PRODUCT_NAME = /claude|chat ?gpt|codex|gemini|google|antigravity/u;

function lifeService(
  name: string,
  known: unknown,
  recurring: boolean,
): { service: BillingService; likely: BillingPlanProvider | null } | null {
  const words = name.toLowerCase();
  const product =
    PRODUCTS.find((entry) => entry.words.test(words)) ??
    PRODUCTS.find((entry) => entry.plan !== null && entry.plan === known);
  if (!product) return null;
  if (product.plan === null || API_WORDS.test(words)) return { service: product.api, likely: null };
  if (recurring || PRODUCT_NAME.test(words)) return { service: product.plan, likely: null };
  return { service: "other", likely: product.plan };
}

const GOOGLE_PLANS = [
  { words: /\b(?:ultra|max)\b.*\b20 ?x\b/u, plan: "AI Ultra 20x" },
  { words: /\b(?:ultra|max)\b.*\b5 ?x\b/u, plan: "AI Ultra 5x" },
  { words: /\bpro\b/u, plan: "AI Pro" },
  { words: /\bplus\b/u, plan: "AI Plus" },
] as const;

function planName(provider: BillingService, plan: string | null, name: string): string | null {
  if (!isOneOf(BILLING_PLAN_PROVIDERS, provider)) return null;
  const plain = (value: string) =>
    ` ${value
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, " ")
      .trim()} `;
  const known = [...BILLING_PLAN_NAMES[provider], ...(provider === "google" ? [] : ["Pro"])].toSorted(
    (a, b) => b.length - a.length,
  );
  for (const text of [plan ?? "", name]) {
    const match = known.find((entry) => plain(text).includes(plain(entry)));
    if (match) return match;
  }
  if (provider === "google") {
    const words = `${name} ${plan ?? ""}`.toLowerCase();
    const match = GOOGLE_PLANS.find((entry) => entry.words.test(words));
    if (match) return match.plan;
  }
  return plan?.trim() || null;
}

function dollars(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= BILLING_LIMITS.amountUsd * 100
    ? value / 100
    : null;
}

function text(value: unknown, limit: number): string | null {
  return typeof value === "string" ? value.slice(0, limit) : null;
}

function rowId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= LIFE_ID_LIMIT ? value : null;
}

const day = (value: unknown) => (isBillingDay(value) ? value : null);

function rows(value: unknown): DynamicRecord[] | null {
  return Array.isArray(value) ? value.filter(isDynamicRecord).slice(0, LIFE_ROWS) : null;
}

function changesOf(value: unknown): LifeChange[] {
  return (rows(value) ?? [])
    .flatMap((entry): LifeChange[] => {
      const on = day(entry.on);
      return on === null ? [] : [{ on, fromUsd: dollars(entry.fromCents), toUsd: dollars(entry.toCents) }];
    })
    .toSorted((a, b) => a.on.localeCompare(b.on))
    .slice(-LIFE_CHANGES);
}

export function readLifeAnswer(value: unknown): LifeBilling | null {
  if (!isDynamicRecord(value) || value.ok !== true || value.version !== 1) return null;
  const subscriptions = rows(value.subscriptions);
  const expenses = rows(value.expenses);
  if (subscriptions === null || expenses === null) return null;
  return {
    subscriptions: subscriptions.flatMap((entry): LifeSubscription[] => {
      const id = rowId(entry.id);
      const name = text(entry.name, BILLING_LIMITS.note) ?? "";
      const found = lifeService(name, entry.service, entry.cycle !== "once");
      if (id === null || found === null || !isOneOf(LIFE_CYCLES, entry.cycle)) return [];
      return [
        {
          id,
          name,
          service: found.service,
          plan: planName(found.service, text(entry.plan, BILLING_LIMITS.name), name),
          priceUsd: dollars(entry.amount_cents),
          cycle: entry.cycle,
          first: day(entry.first),
          active: entry.active === true,
          cancelledOn: day(entry.cancelled_on),
          changes: changesOf(entry.changes),
        },
      ];
    }),
    expenses: expenses.flatMap((entry): LifeExpense[] => {
      const id = rowId(entry.id);
      const date = day(entry.date);
      const amountUsd = dollars(entry.amount_cents);
      const name = text(entry.name, BILLING_LIMITS.note) ?? "";
      const found = lifeService(name, null, false);
      return id === null || date === null || amountUsd === null || found === null
        ? []
        : [{ id, name, ...found, date, amountUsd }];
    }),
  };
}

export function lifeBilling(reading: LifeReading | null): LifeBilling | null {
  return reading && readLifeAnswer(reading.answer);
}

function chargeDay(first: string, cycle: LifeCycle, index: number): string | null {
  if (cycle === "once") return index === 0 ? first : null;
  return cycle === "weekly" ? daysAfter(first, index * 7) : addBillingMonths(first, index * CYCLE_MONTHS[cycle]);
}

function chargeDays(subscription: LifeSubscription, today: string): { days: string[]; next: string | null } {
  const { first, cycle, active, cancelledOn } = subscription;
  if (first === null || (!active && cancelledOn === null)) return { days: [], next: null };
  const days: string[] = [];
  for (let index = 0; index < LIFE_CHARGES; index += 1) {
    const date = chargeDay(first, cycle, index);
    if (date === null) return { days, next: null };
    if (date > today || (!active && cancelledOn !== null && date >= cancelledOn)) return { days, next: date };
    days.push(date);
  }
  return { days, next: null };
}

function priceOn({ changes, priceUsd }: LifeSubscription, date: string): number | null {
  const [oldest] = changes;
  if (!oldest) return priceUsd;
  const latest = changes.findLast((change) => change.on <= date);
  return latest ? latest.toUsd : oldest.fromUsd;
}

export function lifeCharges(life: LifeBilling | null, today: string): LifeCharge[][] {
  if (life === null) return [];
  const expenses = life.expenses
    .filter((expense) => expense.date <= today && expense.amountUsd > 0)
    .map(({ name, ...expense }): LifeCharge => ({ ...expense, subscription: null, note: name, renews: false }));
  const charged = (isWanted: (subscription: LifeSubscription) => boolean) =>
    life.subscriptions.filter(isWanted).flatMap((subscription) =>
      chargeDays(subscription, today).days.flatMap((date): LifeCharge[] => {
        const amountUsd = priceOn(subscription, date);
        const { id, name, service, cycle } = subscription;
        const renews = cycle !== "weekly" && cycle !== "once";
        return amountUsd
          ? [{ id: `${id}:${date}`, subscription: id, service, likely: null, date, amountUsd, note: name, renews }]
          : [];
      }),
    );
  const isBusiness = ({ id }: LifeSubscription) => id.startsWith("business:");
  return [expenses, charged((subscription) => !isBusiness(subscription)), charged(isBusiness)];
}

export function undatedLife(life: LifeBilling | null): LifeSubscription[] {
  return (life?.subscriptions ?? []).filter(
    ({ first, active, cancelledOn, priceUsd }) =>
      priceUsd !== null && priceUsd > 0 && (first === null || (!active && cancelledOn === null)),
  );
}

export function leastPlanPayment(plan: string | null): number | null {
  const list = plan === null ? undefined : BILLING_PLAN_LIST_USD[plan];
  return list === undefined ? null : list * LEAST_LIST_SHARE;
}

const LIFE_INTERVALS = {
  weekly: null,
  monthly: "month",
  quarterly: null,
  yearly: "year",
  once: null,
} as const satisfies Record<LifeCycle, BillingInterval | null>;

export function lifePlan(
  life: LifeBilling | null,
  provider: BillingPlanProvider,
  isSameName: (name: string | null) => boolean,
  today: string,
): LifePlan | null {
  const open = (life?.subscriptions ?? [])
    .filter((subscription) => subscription.service === provider && subscription.cycle !== "once")
    .map((subscription) => ({ subscription, ...chargeDays(subscription, today) }))
    .filter(({ subscription, next }) => subscription.active || (next !== null && next >= today));
  const [best] = open.toSorted(
    (a, b) =>
      Number(b.subscription.active) - Number(a.subscription.active) ||
      Number(isSameName(b.subscription.plan)) - Number(isSameName(a.subscription.plan)) ||
      (b.subscription.priceUsd ?? 0) - (a.subscription.priceUsd ?? 0) ||
      a.subscription.id.localeCompare(b.subscription.id),
  );
  if (!best) return null;
  const { subscription, days, next } = best;
  const interval = LIFE_INTERVALS[subscription.cycle];
  return {
    name: subscription.plan,
    priceUsd: interval === null ? null : subscription.priceUsd,
    interval,
    start: days.at(-1) ?? null,
    next,
    renews: subscription.active,
  };
}
