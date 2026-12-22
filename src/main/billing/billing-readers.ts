import { BILLING_LIMITS, type BillingInterval, type BillingPlanProvider } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import type { ColabDay, ModalMonth, PlanReading } from "./billing-store";
import type { BillingUse, MachineUse } from "./billing-summary";

export function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayOf(value: unknown): string | null {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? localDay(at) : null;
}

function record(value: unknown): DynamicRecord | null {
  return isDynamicRecord(value) ? value : null;
}

function string(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function planLabel(value: string): string {
  return value.trim().slice(0, BILLING_LIMITS.name);
}

interface ListedPlan {
  name: string;
  priceUsd: number | null;
}

const CHATGPT_PLANS: Readonly<Record<string, ListedPlan>> = {
  free: { name: "Free", priceUsd: 0 },
  go: { name: "Go", priceUsd: 8 },
  plus: { name: "Plus", priceUsd: 20 },
  prolite: { name: "Pro 5x", priceUsd: 100 },
  pro: { name: "Pro 20x", priceUsd: 200 },
  team: { name: "Business", priceUsd: null },
  business: { name: "Business", priceUsd: null },
  enterprise: { name: "Enterprise", priceUsd: null },
  edu: { name: "Edu", priceUsd: null },
};

function chatgptPlan(type: string | null): ListedPlan | null {
  if (type === null) return null;
  return CHATGPT_PLANS[type.toLowerCase()] ?? { name: planLabel(type), priceUsd: null };
}

export interface ChatgptSignIn {
  accessToken: string;
  accountId: string;
  earlier: { start: string; name: string | null; priceUsd: number | null } | null;
}

export function readChatgptSignIn(value: unknown): ChatgptSignIn | null {
  const tokens = record(record(value)?.tokens);
  const accessToken = string(tokens?.access_token);
  const accountId = string(tokens?.account_id);
  if (!accessToken || !accountId) return null;
  const claims = record(tokenClaims(string(tokens?.id_token))?.["https://api.openai.com/auth"]);
  const start = dayOf(claims?.chatgpt_subscription_active_start);
  const plan = chatgptPlan(string(claims?.chatgpt_plan_type));
  return {
    accessToken,
    accountId,
    earlier: start === null ? null : { start, name: plan?.name ?? null, priceUsd: plan?.priceUsd ?? null },
  };
}

function tokenClaims(token: string | null): DynamicRecord | null {
  const body = token?.split(".")[1];
  if (!body) return null;
  try {
    return record(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

export function readChatgptSubscription(value: unknown, readAt: string): PlanReading | null {
  const answer = record(value);
  const plan = chatgptPlan(string(answer?.plan_type));
  if (!answer || !plan) return null;
  const interval: BillingInterval = /year|annual/iu.test(string(answer.billing_period) ?? "") ? "year" : "month";
  const periodStart = dayOf(answer.active_start);
  const nextDate = dayOf(answer.active_until);
  const inUsd = (string(answer.billing_currency) ?? "USD").toUpperCase() === "USD";
  return {
    readAt,
    name: plan.name,
    priceUsd: interval === "month" && inUsd ? plan.priceUsd : null,
    interval,
    firstDate: null,
    periodStart,
    nextDate,
    exact: periodStart !== null && nextDate !== null,
    renews: answer.will_renew !== false,
  };
}

export function readClaudePlan(value: unknown, readAt: string): PlanReading | null {
  const account = record(record(value)?.oauthAccount);
  const type = string(account?.organizationType);
  if (!account || !type) return null;
  const tier = string(account.organizationRateLimitTier) ?? "";
  const plan = claudePlan(type, tier);
  return {
    readAt,
    name: plan.name,
    priceUsd: plan.priceUsd,
    interval: "month",
    firstDate: plan.priceUsd === 0 ? null : dayOf(account.subscriptionCreatedAt),
    periodStart: null,
    nextDate: null,
    exact: false,
    renews: true,
  };
}

function claudePlan(type: string, tier: string): ListedPlan {
  if (type === "claude_free") return { name: "Free", priceUsd: 0 };
  if (type === "claude_pro") return { name: "Pro", priceUsd: 20 };
  if (type === "claude_max") {
    if (tier.includes("20x")) return { name: "Max 20x", priceUsd: 200 };
    if (tier.includes("5x")) return { name: "Max 5x", priceUsd: 100 };
    return { name: "Max", priceUsd: null };
  }
  return { name: planLabel(type.replace(/^claude_/u, "").replaceAll("_", " ")), priceUsd: null };
}

export function readGooglePlan(planType: string | null, readAt: string): PlanReading {
  const name = planLabel(planType ?? "") || null;
  const lower = name?.toLowerCase() ?? "";
  const priceUsd = /\bplus\b/u.test(lower) ? 7.99 : /\bpro\b/u.test(lower) ? 19.99 : /\bfree\b/u.test(lower) ? 0 : null;
  return {
    readAt,
    name,
    priceUsd,
    interval: "month",
    firstDate: null,
    periodStart: null,
    nextDate: null,
    exact: false,
    renews: true,
  };
}

export function readModalMonth(output: string, final: boolean): ModalMonth | null {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let answer: DynamicRecord | null;
  try {
    answer = record(JSON.parse(output.slice(start, end + 1)));
  } catch {
    return null;
  }
  const used = decimal(answer?.metered_cost);
  const billed = decimal(answer?.billed_cost);
  if (used === null || billed === null) return null;
  return {
    usedUsd: cents(used),
    billedUsd: cents(billed),
    coveredUsd: cents(Math.max(0, used - billed)),
    final,
  };
}

function decimal(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? Math.max(0, number) : null;
}

function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface ColabHistory {
  days: Record<string, ColabDay>;
  balanceUnits: number | null;
  unitsPerHour: number | null;
  at: number | null;
}

const LOG_TIME = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/u;
const LOG_BALANCE =
  /"currentBalance":\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?),\s*"consumptionRateHourly":\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/iu;

export function readColabLog(log: string): ColabHistory {
  const days: Record<string, ColabDay> = {};
  let balance: number | null = null;
  let rate: number | null = null;
  let time: number | null = null;
  let at: number | null = null;
  for (const line of log.split("\n")) {
    const stamp = LOG_TIME.exec(line);
    if (stamp) {
      const parsed = Date.parse(`${stamp[1]}T${stamp[2]}`);
      time = Number.isFinite(parsed) ? parsed : null;
    }
    const match = LOG_BALANCE.exec(line);
    if (!match || time === null) continue;
    const next = Number(match[1]);
    if (!Number.isFinite(next) || next < 0) continue;
    const day = localDay(time);
    const entry = days[day] ?? { used: 0, added: 0 };
    if (balance !== null && next < balance) entry.used += balance - next;
    if (balance !== null && next > balance) entry.added += next - balance;
    days[day] = entry;
    balance = next;
    rate = Math.max(0, Number(match[2]));
    at = time;
  }
  return { days, balanceUnits: balance, unitsPerHour: rate, at };
}

export function mergeColabDays(
  saved: Readonly<Record<string, ColabDay>>,
  read: Readonly<Record<string, ColabDay>>,
): Record<string, ColabDay> {
  const merged: Record<string, ColabDay> = { ...saved };
  for (const [day, entry] of Object.entries(read)) {
    const known = merged[day];
    merged[day] = {
      used: Math.max(known?.used ?? 0, entry.used),
      added: Math.max(known?.added ?? 0, entry.added),
    };
  }
  return merged;
}

const USE_PROVIDERS: Readonly<Record<string, BillingPlanProvider>> = {
  claude: "claude",
  codex: "chatgpt",
  antigravity: "google",
};

export function readMachineUse(value: unknown, since: string): MachineUse | null {
  const summary = record(value);
  if (!summary || !Array.isArray(summary.buckets) || !Array.isArray(summary.sources)) return null;
  const read = new Set<string>();
  const unread = new Set<string>();
  const partial = new Set<string>();
  for (const entry of summary.sources) {
    const source = record(entry);
    const provider = string(record(source?.fingerprint)?.provider);
    if (provider === null) continue;
    if (source?.status === "ok" || source?.status === "partial") read.add(provider);
    if (source?.status === "failed") unread.add(provider);
    if (source?.status === "partial") partial.add(provider);
  }
  for (const entry of Array.isArray(summary.accessRequests) ? summary.accessRequests : []) {
    const provider = string(record(entry)?.provider);
    if (provider !== null) unread.add(provider);
  }
  const plansOf = (wanted: (provider: string) => boolean) =>
    Object.entries(USE_PROVIDERS).flatMap(([provider, plan]) => (wanted(provider) ? [plan] : []));
  return {
    since,
    rows: summary.buckets.flatMap((entry) => machineUseRow(record(entry))),
    readProviders: plansOf((provider) => read.has(provider)),
    partialProviders: plansOf((provider) => read.has(provider) && (unread.has(provider) || partial.has(provider))),
    missingProviders: plansOf((provider) => unread.has(provider) && !read.has(provider)),
  };
}

const USE_KINDS: Readonly<Record<string, BillingUse["kind"] | null>> = {
  api: "api",
  subscription: "plan",
  free: null,
};

function machineUseRow(bucket: DynamicRecord | null): BillingUse[] {
  const day = string(bucket?.day);
  const usd = bucket?.costUsd;
  const named = string(bucket?.billingKind) ?? "unknown";
  const kind = Object.hasOwn(USE_KINDS, named) ? USE_KINDS[named] : "unknown";
  if (!bucket || !kind || day === null || typeof usd !== "number" || !Number.isFinite(usd)) return [];
  const unpricedRecords = typeof bucket.unpricedRecords === "number" ? bucket.unpricedRecords : 0;
  const records = typeof bucket.records === "number" ? bucket.records : unpricedRecords;
  const unpriced = unpricedRecords <= 0 ? "none" : unpricedRecords >= records && usd <= 0 ? "all" : "some";
  return [
    { day, provider: USE_PROVIDERS[string(bucket.provider) ?? ""] ?? null, kind, usd: Math.max(0, usd), unpriced },
  ];
}
