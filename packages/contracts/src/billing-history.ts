import {
  BILLING_LIMITS,
  type BillingPaymentInput,
  type BillingService,
  billingCalendarDay,
  billingDayDistance,
  isBillingDay,
} from "./ipc-billing";

export interface ParsedBillingHistory {
  payments: BillingPaymentInput[];
  skipped: number;
}

const DECIMAL_POINT = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/u;
const DECIMAL_COMMA = /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/u;

export function readBillingAmount(text: string): number | null {
  const amount = DECIMAL_POINT.test(text)
    ? Number(text.replaceAll(",", ""))
    : DECIMAL_COMMA.test(text)
      ? Number(text.replaceAll(".", "").replace(",", "."))
      : Number.NaN;
  return amount <= BILLING_LIMITS.amountUsd ? amount : null;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const NUMBER = "\\d(?:[\\d.,]{0,14}\\d)?";
const SPACE = "[^\\S\\n]?";
const OTHER_CURRENCY = `(?-i:${[
  "AED|ARS|AUD|BDT|BGN|BRL|CAD|CHF|CLP|CNY|COP|CZK|DKK|EGP|EUR|GBP|GHS|HKD|HUF|IDR|ILS|INR|JPY|KES|KRW|KZT|LKR|MAD|MXN",
  "MYR|NGN|NOK|NZD|PEN|PHP|PKR|PLN|QAR|RON|RSD|SAR|SEK|SGD|THB|TRY|TWD|TZS|UAH|UYU|VND|XAF|XOF|ZAR|RM|Rp|Rs|kr|zł|Kč|Ft|lei",
].join("|")})`;
const OTHER_DOLLAR = "(?-i:CA|C|AU|A|NZ|HK|SG|S|NT|MX|AR|CL|COL|R)";
const BARE_START = "(?:(?<![\\d.,])|(?<=[^\\d],)|(?<=\\d{4}-\\d{2}-\\d{2},)|(?<=/\\d{2,4},))";
const OTHER_SYMBOL = "(?!\\$)\\p{Sc}";
const TOKEN_PATTERN = new RegExp(
  [
    "(?<iso>\\b\\d{4}-\\d{2}-\\d{2})(?:T[\\d:.]+Z?)?",
    `(?<written>\\b${MONTH}\\s+${DAY},?\\s+\\d{4}\\b|\\b${DAY}\\s+${MONTH},?\\s+\\d{4}\\b)`,
    "(?<slash>\\b\\d{1,2}/\\d{1,2}/(?:\\d{4}|\\d{2})\\b)",
    "(?<dotted>\\b\\d{1,2}\\.\\d{1,2}\\.\\d{4}\\b)",
    `(?<short>\\b${MONTH}\\s+${DAY}\\b(?!\\s*:)|\\b${DAY}\\s+${MONTH}(?!\\s+\\d{1,2},?\\s+\\d{4}))`,
    `(?<rate>\\$${SPACE}${NUMBER}${SPACE}(?:/|per|an?|each)${SPACE}(?:month|mo|year|yr)\\b)`,
    `(?<foreign>(?:${OTHER_SYMBOL}|(?<![\\p{L}\\d])${OTHER_CURRENCY}\\.?|\\b${OTHER_DOLLAR}\\$)${SPACE}[-−+]?${NUMBER}|\\$?(?<![\\d.,])${NUMBER}${SPACE}(?:${OTHER_SYMBOL}|${OTHER_CURRENCY}(?![\\p{L}\\d])))`,
    "(?<inclusive>\\bincl(?:uding|usive|udes|\\.)?(?:\\sof)?\\s(?:sales\\s)?(?:tax|vat)\\b)",
    "(?<part>\\b(?:total excluding tax|sub-?total|(?:sales\\s)?tax|vat|gst)\\b)",
    "(?<due>\\b(?:amount|balance) due\\b)",
    "(?<total>\\b(?:total|amount paid)\\b)",
    `(?<dollars>[-−+]?\\(?(?:USD?${SPACE})?\\$${SPACE}[-−+]?${NUMBER}(?!\\s?%)|[-−+]?\\bUSD${SPACE}${NUMBER}|[-−+]?${BARE_START}\\b${NUMBER}${SPACE}USD\\b)`,
    `(?<bare>[-−+]?${BARE_START}\\b(?:\\d{1,3}(?:[.,]\\d{3}){1,4}|\\d{1,9})[.,]\\d{2}\\b(?![.,]?\\d|\\s?%))`,
    "(?<paid>\\bpaid\\b)",
    "(?<waiting>\\b(?:open|draft)\\b)",
    "(?<refund>\\brefund(?:ed)?\\b)",
    "(?<refused>\\b(?:void(?:ed)?|failed|unpaid|past due|declined|upcoming|cancell?ed|uncollectible)\\b)",
  ].join("|"),
  "giu",
);

interface DateToken {
  kind: "date";
  line: number;
  day: string | null;
  short: boolean;
  joined: boolean;
  other: "due" | "later" | null;
}

interface AmountToken {
  kind: "amount";
  line: number;
  usd: number | null;
  style: "marked" | "cell" | "loose";
  label: "total" | "part" | "due" | null;
}

interface StateToken {
  kind: "state";
  line: number;
  state: "paid" | "waiting" | "refund" | "refused";
}

type RowToken = DateToken | AmountToken | StateToken;

interface History {
  tokens: RowToken[];
  columns: ColumnKind[];
}

type ColumnKind = "total" | "part";

const DATE_RANGE_JOIN = /^\s*(?:[-–—]|to|until)\s*$/iu;
const DUE_DATE_LABEL = /\bdue\b[^\d$]{0,24}$/iu;
const LATER_DATE_LABEL = /\b(?:renews?|resets?|expires?|ends?|next|until|as of)\b[^\d$]{0,24}$/iu;
const COLUMN_WORDS =
  /\b(?:(total excluding tax|sub-?total|unit price|price|usage|cost|credits?|discounts?|balance|(?:amount|balance) due|(?:sales )?tax|vat|gst|fees?)|total|amount(?: paid)?)\b/giu;
const RECEIPT_NUMBER = /\b(?:receipt|invoice) number\b/iu;
const RECEIPT_DATE = /\bdate (?:paid|of issue)\b/iu;
const STATE_LINES = 3;

export function parseBillingHistory(
  text: string,
  service: BillingService = "other",
  today: string | null = null,
): ParsedBillingHistory {
  const history = readHistory(text.slice(0, BILLING_LIMITS.pastedText), service, today);
  const receipt = RECEIPT_NUMBER.test(text) && RECEIPT_DATE.test(text) ? receiptRow(history.tokens) : null;
  if (receipt) {
    const payment = rowPayment(receipt, [], service, today);
    return payment ? { payments: [payment], skipped: 0 } : { payments: [], skipped: 1 };
  }
  const { rows, lost } = historyRows(history.tokens);
  const payments: BillingPaymentInput[] = [];
  let skipped = rows.length > 0 ? lost : 0;
  for (const row of rows) {
    if (!row.some((token) => token.kind !== "date")) continue;
    const payment = rowPayment(row, history.columns, service, today);
    if (payment) payments.push(payment);
    else skipped += 1;
  }
  return { payments, skipped };
}

function readHistory(text: string, service: BillingService, today: string | null): History {
  const sign = service === "google" || service === "colab" ? -1 : 1;
  const matches = [...text.matchAll(TOKEN_PATTERN)];
  const isDayFirst = slashDatesStartWithDay(matches.flatMap((match) => match.groups?.slash ?? []));
  const tokens: RowToken[] = [];
  const first = matches.find(({ groups }) => groups?.foreign ?? groups?.dollars ?? groups?.bare ?? dateText(groups));
  const columns = tableColumns(text.slice(0, first?.index ?? 0));
  let label: AmountToken["label"] = null;
  let line = 0;
  let end = 0;
  for (const match of matches) {
    const groups = match.groups ?? {};
    const before = text.slice(end, match.index);
    line += before.split("\n").length - 1;
    end = match.index + match[0].length;
    if (groups.part ?? groups.due ?? groups.total) {
      label = groups.part ? "part" : groups.due ? "due" : "total";
    } else if (groups.paid ?? groups.waiting ?? groups.refund ?? groups.refused) {
      const state = groups.paid ? "paid" : groups.waiting ? "waiting" : groups.refund ? "refund" : "refused";
      tokens.push({ kind: "state", line, state });
    } else if (groups.foreign ?? groups.dollars ?? groups.bare) {
      const amount = groups.dollars ?? groups.bare;
      if (columns.length > 1 && !tokens.some((token) => token.kind !== "state")) label = null;
      tokens.push({
        kind: "amount",
        line,
        usd: amount === undefined ? null : signedAmount(amount, sign),
        style: groups.bare === undefined ? "marked" : isCell(text, match.index, end) ? "cell" : "loose",
        label: amount?.includes("(") || (groups.foreign && before.endsWith("(")) ? "due" : label,
      });
      label = null;
    } else if (!(groups.rate ?? groups.inclusive)) {
      const day = tokenDay(groups, isDayFirst, today);
      const previous = tokens.at(-1);
      const joined = previous?.kind === "date" && DATE_RANGE_JOIN.test(before);
      if (joined && day !== null && previous.short) previous.day = dayBefore(previous.day, day);
      tokens.push({
        kind: "date",
        line,
        day,
        short: groups.short !== undefined,
        joined,
        other: DUE_DATE_LABEL.test(before) ? "due" : LATER_DATE_LABEL.test(before) ? "later" : null,
      });
      label = null;
    }
    line += match[0].split("\n").length - 1;
  }
  return { tokens, columns };
}

function dateText(groups: Record<string, string | undefined> | undefined): string | undefined {
  return groups?.iso ?? groups?.written ?? groups?.slash ?? groups?.dotted ?? groups?.short;
}

function tableColumns(header: string): ColumnKind[] {
  return [...header.matchAll(COLUMN_WORDS)].map((match) => (match[1] === undefined ? "total" : "part"));
}

function isCell(text: string, start: number, end: number): boolean {
  return (
    !/\p{L}[^\S\n\t]?$/u.test(text.slice(Math.max(0, start - 2), start)) &&
    !/^[^\S\n\t]?\p{L}/u.test(text.slice(end, end + 2))
  );
}

function receiptRow(tokens: readonly RowToken[]): RowToken[] | null {
  const date = tokens.find(isRowDate);
  const total = tokens.findLast((token) => token.kind === "amount" && token.label === "total");
  return date && total ? [date, total, { kind: "state", line: total.line, state: "paid" }] : null;
}

function slashDatesStartWithDay(dates: readonly string[]): boolean {
  const parts = dates.map((date) => date.split("/").map(Number));
  return parts.some(([first = 0]) => first > 12) && !parts.some(([, second = 0]) => second > 12);
}

function tokenDay(
  groups: Record<string, string | undefined>,
  isDayFirst: boolean,
  today: string | null,
): string | null {
  if (groups.iso) return isBillingDay(groups.iso) ? groups.iso : null;
  if (groups.slash ?? groups.dotted) {
    const [first = 0, second = 0, year = 0] = (groups.slash ?? groups.dotted ?? "").split(/[/.]/u).map(Number);
    const [month, day] = isDayFirst || groups.dotted ? [second, first] : [first, second];
    return billingCalendarDay(year < 100 ? 2000 + year : year, month, day);
  }
  const text = (groups.written ?? groups.short ?? "").toLowerCase();
  const month = MONTH_NAMES.findIndex((name) => new RegExp(`(?<!\\p{L})${name}`, "u").test(text)) + 1;
  const [day = 0, year] = (text.match(/\d+/gu) ?? []).map(Number);
  if (year !== undefined) return billingCalendarDay(year, month, day);
  if (today === null) return null;
  const thisYear = Number(today.slice(0, 4));
  const now = billingCalendarDay(thisYear, month, day);
  return now !== null && now <= today ? now : billingCalendarDay(thisYear - 1, month, day);
}

function dayBefore(day: string | null, end: string): string | null {
  if (day === null) return null;
  const year = Number(end.slice(0, 4));
  const [, month = 0, date = 0] = day.split("-").map(Number);
  const same = billingCalendarDay(year, month, date);
  return same !== null && same <= end ? same : billingCalendarDay(year - 1, month, date);
}

function signedAmount(text: string, sign: 1 | -1): number | null {
  const value = readBillingAmount(text.replace(/[^\d.,]/gu, ""));
  if (value === null || value === 0) return value;
  if (sign === -1 && text.includes("+")) return -value;
  return /[-−]/u.test(text) ? -value * sign : value;
}

function historyRows(tokens: readonly RowToken[]): { rows: RowToken[][]; lost: number } {
  const lines = new Map<number, RowToken[]>();
  for (const token of tokens) {
    const line = lines.get(token.line);
    if (line) line.push(token);
    else lines.set(token.line, [token]);
  }
  const isWhole = (line: readonly RowToken[]) => hasKind(line, "date") && hasKind(line, "amount");
  if (![...lines.values()].some(isWhole)) return { rows: cellRows(tokens), lost: 0 };
  const rows: RowToken[][] = [];
  let between: RowToken[] = [];
  let lost = 0;
  const closeBetween = () => {
    const first = between.findIndex((token) => token.kind === "date" || (token.kind === "amount" && !token.label));
    const rest = first === -1 ? [] : between.slice(first);
    addDetails(rows.at(-1), first === -1 ? between : between.slice(0, first));
    if (isWhole(rest)) rows.push(...cellRows(rest));
    else if (hasKind(rest, "amount")) lost += rest.filter(isLostAmount).length;
    else if (hasKind(rest, "state")) lost += rest.filter(isRowDate).length;
    between = [];
  };
  for (const line of lines.values()) {
    if (!isWhole(line)) {
      between.push(...line);
      continue;
    }
    closeBetween();
    const [first = [], ...more] = cellRows(line);
    const lead = line.filter((token, index) => token.kind === "state" && !first.includes(token) && index === 0);
    rows.push([...lead, ...first], ...more);
  }
  closeBetween();
  return { rows, lost };
}

function isLostAmount(token: RowToken): boolean {
  return token.kind === "amount" && !token.label && token.style !== "loose";
}

function addDetails(row: RowToken[] | undefined, details: readonly RowToken[]): void {
  if (!row) return;
  const last = row.at(-1)?.line ?? 0;
  const hasState = hasKind(row, "state");
  row.push(...details.filter((token) => token.kind === "amount" || (!hasState && token.line - last <= STATE_LINES)));
}

function hasKind(tokens: readonly RowToken[], kind: RowToken["kind"]): boolean {
  return tokens.some((token) => token.kind === kind);
}

function isRowDate(token: RowToken): boolean {
  return token.kind === "date" && !token.joined && !token.other;
}

function cellRows(tokens: readonly RowToken[]): RowToken[][] {
  const order = tokens.filter((token) => token.kind !== "date" || isRowDate(token));
  if (order[0]?.kind === "state" && order.at(-1)?.kind !== "state") {
    const rows = splitRows(tokens, (row, token) => token.kind === "state" && row.some(({ kind }) => kind !== "state"));
    const isEachWhole = rows.every((row) => hasKind(row, "date") && hasKind(row, "amount"));
    if (isEachWhole && rows.length === order.filter(isRowDate).length) return rows;
  }
  const pairs = order.filter((token) => token.kind !== "state");
  const start = pairs[0]?.kind === "amount" && pairs.at(-1)?.kind === "date" ? "amount" : "date";
  const first = tokens.findIndex((token) => token.kind === start);
  return splitRows(first === -1 ? [] : tokens.slice(first), start === "amount" ? startsAtAmount : startsAtDate);
}

function splitRows(
  tokens: readonly RowToken[],
  starts: (row: readonly RowToken[], token: RowToken) => boolean,
): RowToken[][] {
  const rows: RowToken[][] = [];
  for (const token of tokens) {
    const row = rows.at(-1);
    if (row && !starts(row, token)) row.push(token);
    else rows.push([token]);
  }
  return rows;
}

function startsAtAmount(row: readonly RowToken[], token: RowToken): boolean {
  return token.kind === "amount" && !token.label && hasKind(row, "date");
}

function startsAtDate(row: readonly RowToken[], token: RowToken): boolean {
  if (token.kind !== "date" || token.joined) return false;
  const date = row.find((entry) => entry.kind === "date");
  const isSameLine = date?.line === token.line;
  if (hasKind(row, "amount")) return !(token.other && isSameLine);
  return !token.other && !isSameLine && date?.day !== token.day;
}

function rowPayment(
  row: readonly RowToken[],
  columns: readonly ColumnKind[],
  service: BillingService,
  today: string | null,
): BillingPaymentInput | null {
  const date = rowDate(row, service);
  const amountUsd = rowAmount(row, columns);
  const states = new Set(row.flatMap((token) => (token.kind === "state" ? [token.state] : [])));
  if (date === null || amountUsd === null || (today !== null && date > today)) return null;
  if (states.has("refused") || (states.has("refund") && amountUsd >= 0)) return null;
  if (!states.has("paid") && (states.has("waiting") || amountUsd === 0)) return null;
  return { date, amountUsd, note: "" };
}

function rowDate(row: readonly RowToken[], service: BillingService): string | null {
  const dates = row.filter((token) => token.kind === "date");
  const first = dates.find((token) => !token.other && !token.joined) ?? dates.find((token) => token.other !== "later");
  const last = service === "modal" ? dates.find((token) => token.joined) : undefined;
  if (last?.day && first?.day && billingDayDistance(first.day, last.day) <= 31) return last.day;
  return first?.day ?? null;
}

function rowAmount(row: readonly RowToken[], columns: readonly ColumnKind[]): number | null {
  const isPaid = row.some((token) => token.kind === "state" && token.state === "paid");
  const amounts = row.filter(
    (token) => token.kind === "amount" && (token.style !== "loose" || isPaid || columns.includes("total")),
  );
  const known = amounts.filter((token) => token.kind === "amount");
  const plain = known.filter((token) => token.label === null);
  const total = known.findLast((token) => token.label === "total");
  if ([...plain, total].some((token) => token?.usd === null)) return null;
  if (columns.length > 1 && plain.length === columns.length && columns.includes("total"))
    return plain[columns.lastIndexOf("total")]?.usd ?? null;
  const isOwnTotal = row.some((token) => token.kind === "date" && token.line === total?.line);
  if (total && (isOwnTotal || plain.length === 0 || known.some((token) => token.label === "part"))) return total.usd;
  const marked = plain.filter((token) => token.style === "marked");
  return lineAmount(marked.length > 0 ? marked : plain, columns);
}

function lineAmount(amounts: readonly AmountToken[], columns: readonly ColumnKind[]): number | null {
  const last = amounts.at(-1)?.usd ?? null;
  const before = amounts.slice(0, -1).reduce((sum, token) => sum + (token.usd ?? 0), 0);
  const isSum = amounts.length > 2 && last !== null && Math.abs(before - last) < 0.015;
  return isSum || (columns.length > 1 && columns.at(-1) === "total") ? last : (amounts[0]?.usd ?? null);
}
