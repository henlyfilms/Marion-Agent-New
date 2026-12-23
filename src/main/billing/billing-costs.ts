import { type BillingKeyProvider, billingDayDistance } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { daysAfter } from "./billing-days";
import type { CostReport } from "./billing-store";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_PAGES = 60;
const REREAD_DAYS = 35;
const CLAUDE_FIRST_DAY = "2026-01-01";
const CLAUDE_HISTORY_DAYS = 364;
const CLAUDE_SPAN_DAYS = 31;
const OPENAI_HISTORY_DAYS = 3 * 365;
const OPENAI_PAGE_DAYS = 180;

export type CostFetch = (url: string, init: RequestInit) => Promise<Response>;

export class CostRefused extends Error {}
class CostRangeRefused extends Error {}

const KEY_STARTS: Readonly<Record<BillingKeyProvider, string>> = {
  "claude-api": "sk-ant-admin",
  "openai-api": "sk-admin-",
};

export function isAdminKey(provider: BillingKeyProvider, key: string): boolean {
  return key.startsWith(KEY_STARTS[provider]) && /^[\x21-\x7e]+$/u.test(key);
}

interface CostRead {
  days: Map<string, number>;
  firstDay: string;
  readAt: number | null;
  unread: (readonly [start: string, end: string])[];
}

export async function readCosts(
  provider: BillingKeyProvider,
  key: string,
  known: CostReport | undefined,
  at: number,
  fetch: CostFetch,
): Promise<CostReport | null> {
  const today = new Date(at).toISOString().slice(0, 10);
  const oldest = provider === "claude-api" ? claudeFirstDay(today) : daysAfter(today, -OPENAI_HISTORY_DAYS);
  const since = known && known.since < oldest ? known.since : oldest;
  const from = known ? later(oldest, daysAfter(known.readAt.slice(0, 10), -REREAD_DAYS)) : oldest;
  const end = daysAfter(today, 1);
  const read: CostRead =
    provider === "claude-api"
      ? await readClaudeCosts(key, from, end, at, fetch)
      : { days: await readOpenaiCosts(key, from, end, fetch), firstDay: from, readAt: at, unread: [] };
  if (read.readAt === null) return known ?? null;
  const kept = Object.entries(known?.days ?? {}).filter(
    ([day]) => day < from || read.unread.some(([start, until]) => day >= start && day < until),
  );
  const gaps = read.unread.filter(([start]) => start > read.firstDay);
  return {
    readAt: new Date(Math.min(read.readAt, at, ...gaps.map(([start]) => Date.parse(start)))).toISOString(),
    since: known ? since : read.firstDay,
    days: Object.fromEntries([
      ...kept,
      ...[...read.days].map(([day, usd]) => [day, Math.round(usd * 1e6) / 1e6] as const),
    ]),
  };
}

function later(a: string, b: string): string {
  return a > b ? a : b;
}

function claudeFirstDay(today: string): string {
  return later(CLAUDE_FIRST_DAY, daysAfter(today, -CLAUDE_HISTORY_DAYS));
}

async function request(fetch: CostFetch, url: URL, headers: Record<string, string>): Promise<DynamicRecord> {
  const response = await fetch(url.toString(), {
    headers: { ...headers, accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    credentials: "omit",
    redirect: "error",
  });
  if (response.status === 401 || response.status === 403)
    throw new CostRefused(`The cost report was refused with HTTP ${response.status}.`);
  if (response.status === 400) throw new CostRangeRefused("The cost report was refused with HTTP 400.");
  if (!response.ok) throw new Error(`The cost report ended with HTTP ${response.status}.`);
  return costPage(await response.json());
}

function costPage(body: unknown): DynamicRecord {
  if (!isDynamicRecord(body) || !Array.isArray(body.data)) throw new Error("The cost report has no data.");
  return body;
}

async function eachPage(
  read: (page: string | null) => Promise<DynamicRecord>,
  use: (row: DynamicRecord) => void,
): Promise<void> {
  let page: string | null = null;
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const body = await read(page);
    for (const row of Array.isArray(body.data) ? body.data : []) {
      if (!isDynamicRecord(row)) throw new Error("The cost report has a row that is not readable.");
      use(row);
    }
    if (body.has_more !== true) return;
    if (typeof body.next_page !== "string" || body.next_page === page)
      throw new Error("The cost report has no next page.");
    page = body.next_page;
  }
  throw new Error("The cost report is too long.");
}

function amountOf(value: unknown, currency: unknown): number {
  const amount = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof amount !== "number" || !Number.isFinite(amount) || String(currency).toUpperCase() !== "USD")
    throw new Error("The cost report has an amount that is not readable.");
  return amount;
}

async function readClaudeCosts(
  key: string,
  from: string,
  end: string,
  at: number,
  fetch: CostFetch,
): Promise<CostRead> {
  const read: CostRead = { days: new Map(), firstDay: from, readAt: null, unread: [] };
  for (let start = from; start < end; start = daysAfter(start, CLAUDE_SPAN_DAYS)) {
    const isLast = billingDayDistance(start, end) <= CLAUDE_SPAN_DAYS;
    const until = isLast ? end : daysAfter(start, CLAUDE_SPAN_DAYS);
    const wholeDays = daysAfter(end, -1);
    const span = await readClaudeSpan(key, start, until, at, fetch).catch((error: unknown) => {
      if (!(error instanceof CostRangeRefused && isLast && start < wholeDays)) throw error;
      read.unread.push([wholeDays, until]);
      return readClaudeSpan(key, start, wholeDays, at, fetch);
    });
    if (span.readAt === null) {
      read.unread.push([start, until]);
      continue;
    }
    if (read.readAt === null) read.firstDay = start;
    read.readAt = Math.max(read.readAt ?? span.readAt, span.readAt);
    for (const [day, usd] of span.days) read.days.set(day, usd);
  }
  return read;
}

async function readClaudeSpan(
  key: string,
  start: string,
  end: string,
  at: number,
  fetch: CostFetch,
): Promise<Pick<CostRead, "days" | "readAt">> {
  const days = new Map<string, number>();
  let refreshedAt: number | null = null;
  await eachPage(
    async (page) => {
      const url = new URL("https://api.anthropic.com/v1/organizations/analytics/cost");
      url.searchParams.set("starting_at", `${start}T00:00:00Z`);
      url.searchParams.set("ending_at", `${end}T00:00:00Z`);
      url.searchParams.set("time_bucket_width", "1d");
      url.searchParams.set("limit", "1000");
      if (page !== null) url.searchParams.set("page", page);
      const body = await request(fetch, url, {
        "x-api-key": key,
        "anthropic-version": "2026-10-21",
        "anthropic-beta": "analytics-usage-cost-2026-08-24",
      });
      const refreshed = typeof body.data_refreshed_at === "string" ? Date.parse(body.data_refreshed_at) : Number.NaN;
      if (Number.isFinite(refreshed)) refreshedAt = refreshed;
      return body;
    },
    (row) => {
      const day = String(row.starting_at).slice(0, 10);
      const cost = isDynamicRecord(row.cost) ? row.cost : {};
      days.set(day, (days.get(day) ?? 0) + amountOf(cost.amount, cost.currency) / 100);
    },
  );
  return { days, readAt: refreshedAt ?? (days.size > 0 ? at : null) };
}

async function readOpenaiCosts(key: string, from: string, end: string, fetch: CostFetch): Promise<Map<string, number>> {
  const days = new Map<string, number>();
  const seconds = (day: string) => String(Date.parse(`${day}T00:00:00Z`) / 1000);
  await eachPage(
    (page) => {
      const url = new URL("https://api.openai.com/v1/organization/costs");
      url.searchParams.set("start_time", seconds(from));
      url.searchParams.set("end_time", seconds(end));
      url.searchParams.set("bucket_width", "1d");
      url.searchParams.set("limit", String(OPENAI_PAGE_DAYS));
      if (page !== null) url.searchParams.set("page", page);
      return request(fetch, url, { authorization: `Bearer ${key}` });
    },
    (row) => {
      if (typeof row.start_time !== "number" || !Array.isArray(row.results))
        throw new Error("The cost report has a day that is not readable.");
      const day = new Date(row.start_time * 1000).toISOString().slice(0, 10);
      for (const result of row.results) {
        const amount = isDynamicRecord(result) && isDynamicRecord(result.amount) ? result.amount : {};
        days.set(day, (days.get(day) ?? 0) + amountOf(amount.value, amount.currency));
      }
    },
  );
  return days;
}
