import { createHash } from "node:crypto";
import {
  BILLING_LIMITS,
  BILLING_PLAN_PROVIDERS,
  type BillingInterval,
  type BillingMailProblem,
  type BillingService,
  billingCalendarDay,
  billingDayDistance,
  readBillingAmount,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import type { GmailMail } from "../../backend/gmail/gmail-mail";
import { localDay } from "./billing-days";

export const BILLING_MAIL_PARSER = 1;

const MONEY_WORDS =
  "(receipt OR invoice OR payment OR paid OR order OR refund OR refunded OR charged OR funded OR credit OR credits OR subscription OR cancelled OR canceled)";

export const BILLING_MAIL_QUERIES = [
  `from:(anthropic.com OR claude.com OR claude.ai OR openai.com OR modal.com) ${MONEY_WORDS}`,
  "from:stripe.com (anthropic OR openai OR modal)",
  `from:google.com ("google ai" OR "google one" OR gemini OR colab OR "google cloud" OR "ai studio" OR claude OR chatgpt) ${MONEY_WORDS}`,
  'from:apple.com (chatgpt OR claude OR gemini OR "google one" OR "google ai")',
] as const;

export interface MailFact {
  id: string;
  accountId: string;
  account: string;
  from: string;
  subject: string;
  at: string;
  kind: "payment" | "refund" | "cancelled" | "resumed" | "problem";
  problem: BillingMailProblem | null;
  service: BillingService | null;
  date: string;
  amountUsd: number | null;
  taxUsd: number | null;
  priceUsd: number | null;
  references: string[];
  plan: string | null;
  interval: BillingInterval | null;
  periodStart: string | null;
  nextDate: string | null;
  full: boolean;
}

type Merchant = "anthropic" | "openai" | "google" | "modal" | "apple";

const MERCHANT_DOMAINS: readonly (readonly [string, Merchant])[] = [
  ["anthropic.com", "anthropic"],
  ["claude.com", "anthropic"],
  ["claude.ai", "anthropic"],
  ["openai.com", "openai"],
  ["modal.com", "modal"],
  ["google.com", "google"],
  ["apple.com", "apple"],
];

const RECEIPT_SUBJECT =
  /\b(?:receipts?|invoices?|orders?|payments?|paid|purchases?|refund(?:ed)?|charged|funded|credits?|subscription|subscribed)\b/iu;
const FAILURE =
  "(?:fail(?:ed|ure|s)?|unsuccessful|declined|past due|not (?:be )?(?:processed|charged|completed|successful))";
const NOT_ABLE =
  "(?:could ?n[o']t|cannot|can't|unable to|not able to|failed to|did(?: not|n't)|was(?: not|n't)|(?:problem|issue|trouble) (?:with|processing|charging))";
const PAID_THING = "(?:payments?|charge|card|process|bill(?:ing)?|renew(?:al)?)";
const FAILED_PAYMENT = new RegExp(
  `\\b${PAID_THING}\\b[^\\n]{0,40}\\b${FAILURE}\\b|\\b${FAILURE}\\b[^\\n]{0,20}\\b${PAID_THING}\\b|\\b${NOT_ABLE}\\b[^\\n]{0,40}\\b${PAID_THING}\\b|\\b(?:unpaid|overdue)\\b`,
  "iu",
);
const FAILED_SUBJECT =
  /\b(?:action (?:needed|required)|payment (?:problem|issue|error)|update your (?:payment|billing|card)|payment method)\b/iu;
const FUTURE_CHARGE =
  /\b(?:will be|would be|will|won't|if you|upcoming|next (?:payment|charge|billing)|renews?|is due|are due|due (?:on|by))\b/iu;
const WILL_CHARGE = /\b(?:will be|you'll be|be|is|gets?) (?:charged|billed)\b(?! \$)|\brenews? (?:at|for)\b/iu;
const PLANNED_CHARGE = /\b(?:will|you'll|going to|about to|to be) (?:be )?(?:charged?|billed?)\b/iu;
const NOT_PAID_SUBJECT =
  /\b(?:reminder|upcoming|chang(?:es?|ing)|on hold|low|renews?|will|expir(?:es?|ing)|ending|trial|price|estimated?)\b/iu;
const CARD_ENDING = /\b(?:card|visa|mastercard|amex|express|discover|account)\b\D{0,12}\bending (?:in|with) \S*\d+/giu;
const STRONG_SUBJECT =
  /\breceipt\b|\bpayment received\b|\breceived your payment\b|\bthank(?:s| you) for your (?:payment|order|purchase)\b|\b(?:invoice|order|bill|payment|purchase)\b[^\n]{0,30}\bpaid\b(?! (?:plans?|subscriptions?|accounts?|tiers?|features?|members?|memberships?|users?|seats?|usage|version))|\bpaid$/iu;
const CANCELLED_ORDER = /\b(?:orders?|payments?|purchases?)\b/iu;
const NOT_CANCELLED_ORDER = /\b(?:polic(?:y|ies)|terms|if|how to|receipt)\b/iu;
const NOT_CHARGED = /\bnot (?:been |be )?(?:charged|billed)\b/iu;
const REFUND_SUBJECT = /\brefund(?:ed)?\b/iu;
const REFUND_DONE =
  /\b(?:(?:amount|total|you were|was|were|been|we|we've) refunded|refunded (?:on|you)|(?:issued|processed|sent|completed) (?:you )?(?:(?:a|an|your|the) )?(?:(?:full|partial) )?refund|refund receipt)\b|\brefund\b[^.\n]{0,80}\b(?:was|has been|have been) (?:issued|processed|completed|sent)\b|^refunded\b(?! to\b)/iu;
const REFUND_DENIED =
  /\b(?:not eligible|ineligible|denied|declined|rejected)\b|\b(?:cannot|can't|unable to|won't|will not|not able to|could not|couldn't)\b[^.\n]{0,30}\brefund/iu;
const REFUND_ASKED =
  /\b(?:received|submitted|got) your (?:refund )?request\b|\b(?:will|to) review\b|\bunder review\b/iu;
const RECEIPT_NUMBER = /\breceipt (?:number|id|no)\b|\breceipt #/iu;
const CANCEL_SUBJECT = /\bcancell?(?:ed|ation)\b|\b(?:won't|will not) renew\b/iu;
const NOT_CANCEL_SUBJECT = /\b(?:polic(?:y|ies)|terms|orders?|payments?|invit(?:e|ation)s?|if|how to)\b/iu;
const CANCEL_TEXT =
  /\b(?:subscription|plan|membership)\b[^.\n]{0,60}\b(?:has been|was|is now|is) (?:cancell?ed|set to cancel)\b|\byou(?:'ve| have)? cancell?ed your\b/iu;
const CANCEL_UNDONE = /\b(?:reversed|undone|withdrawn|revoked)\b/iu;
const EARLIER_CANCEL =
  /\b(?:come back|we miss|we've missed|last (?:week|month|year)|ago|previously|rejoin|return to)\b/iu;
const REPEATED_CHARGE = /\b(?:each|every|automatically|monthly|yearly|annually)\b/iu;
const FREE_TIME = /\btrial\b|\bunless you cancel\b/iu;
const REFUND_CONDITION = /\b(?:if|once|until|unless|should)\b/iu;
const CONDITION = /\b(?:if|when|whenever|until|unless|once|after|before|should)\b/iu;
const RESUME_SUBJECT =
  /\bresubscribed\b|\b(?:subscription|plan|membership)\b.{0,60}\b(?:reactivated|resumed|restored)\b|\b(?:reactivated|resumed|restored)\b.{0,60}\b(?:subscription|plan|membership)\b/iu;

const PAID_LABEL =
  /\b(?:amount (?:paid|charged)|total (?:paid|charged)|you paid|(?:was|were|have|we|we've)(?: just| successfully)? charged|payment (?:amount|total|of)|payment received)\b/iu;
const SURE_PAID_LABEL = /\b(?:amount (?:paid|charged)|total (?:paid|charged)|payment received)\b/iu;
const DUE_LABEL = /\b(?:amount|balance|total) due\b/iu;
const PAID_SUBJECT =
  /\breceipt\b|\bpayment received\b|\breceived your payment\b|\bthank(?:s| you) for your (?:payment|order|purchase)\b|\b(?:subscribed|funded|charged)\b/iu;
const UNREAD_SUBJECT = /\breceipt\b|\bpayment received\b|\breceived your payment\b|\b(?:funded|charged)\b/iu;
const PAID_TEXT =
  /\b(?:receipt|transaction) (?:number|id|no)\b|\bthank(?:s| you) for your (?:payment|order|purchase)\b|\bpayment received\b/iu;
const BILL_SUBJECT = /\b(?:receipts?|invoices?|orders?|purchases?|charged?|payments?)\b/iu;
const TOTAL_LABEL =
  /(?<!sub[- ]?)\btotal\b(?! (?:excluding|excl|before|tax|savings|discount|credits?|value|usage|due))/iu;
const SUBTOTAL_LABEL = /\bsub[- ]?total\b|\btotal (?:excluding|excl\.?|before) (?:tax|vat)\b/iu;
const REFUND_LABEL = /\b(?:refund(?:ed)?(?: amount| total)?|total refund(?:ed)?|amount refunded)\b/iu;
const TAX_LABEL = /\b(?:tax(?:es)?|vat|gst|hst|pst|qst)\b/iu;
const NOT_TAX_LABEL =
  /\b(?:excluding|excl\.?|before|incl(?:uding|usive|udes)?\.?(?: of)?|total) (?:sales )?(?:tax(?:es)?|vat|gst)\b|\btax (?:id|number|invoice)\b/iu;
const ANY_LABEL =
  /\b(?:total|sub-?total|tax(?:es)?|vat|gst|amount (?:paid|due|charged|refunded)|refund(?:ed)?|balance|discount)\b/iu;
const TAX_INCLUDED = /\binclu\w*\b[^\n]{0,24}\b(?:tax(?:es)?|vat|gst)\b|\b(?:tax(?:es)?|vat|gst) inclu/iu;
const INCLUDED_TAX_LABEL = /\bincl(?:uding|udes?)\b[^\n\d]{0,16}\b(?:tax(?:es)?|vat|gst)\b(?: of)?/iu;
const DISCOUNT = /\b(?:discount|coupon)\b|% off\b/iu;
const APPLIED = /\b(?:balance|unused|remaining|refund)\b/iu;
const PART_PERIOD = /\b(?:unused time|remaining time|prorat\w*|proration|credit for)\b/iu;
const EXTRA_USAGE = /\bextra usage\b/iu;
const UNUSED_TIME = /\bunused time\b|\bcredit for\b/iu;

const NUMBER = "\\d[\\d,]{0,11}(?:\\.\\d{1,2})?(?![\\d.]*\\d)";
const FOREIGN =
  "(?:AED|AUD|BRL|CAD|CHF|CNY|CZK|DKK|EUR|GBP|HKD|HUF|IDR|ILS|INR|JPY|KRW|MXN|MYR|NOK|NZD|PHP|PLN|RON|SEK|SGD|THB|TRY|TWD|VND|ZAR)";
const MONEY = new RegExp(
  `(?<foreign>\\b(?:CA|C|A|AU|NZ|HK|SG|S|MX|R)\\$\\s?${NUMBER}|[€£¥₹₩]\\s?${NUMBER}|\\b${FOREIGN}\\s?${NUMBER}|(?<![\\d.,])${NUMBER}\\s?(?:[€£¥₹₩]|${FOREIGN}\\b))|(?<usd>[-−(]?\\s?(?:US|USD\\s?)?\\$\\s?[-−]?${NUMBER}(?!\\s?${FOREIGN}\\b)|\\bUSD\\s?${NUMBER}|(?<![\\d.,])${NUMBER}\\s?USD\\b)`,
  "gu",
);

interface Money {
  usd: number | null;
  start: number;
  isSplit: boolean;
}

const SPLIT_CENTS = /^ \d{2}(?:$| ?\/)/u;
const MINUS = /^\s?[-−]\S|\$\s?[-−]/u;

function moneyIn(text: string): Money[] {
  return [...text.matchAll(MONEY)].map((match) => {
    const usd = match.groups?.usd;
    const isSplit = !match[0].includes(".") && SPLIT_CENTS.test(text.slice(match.index + match[0].length));
    const amount = usd === undefined || isSplit ? null : readBillingAmount(usd.replace(/[^\d.,]/gu, ""));
    return {
      isSplit,
      usd: amount !== null && amount > 0 && MINUS.test(usd ?? "") ? -amount : amount,
      start: match.index,
    };
  });
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]{0,6}\\.?";
const DATE = new RegExp(
  `\\b(?<iso>\\d{4}-\\d{2}-\\d{2})|\\b(?<month>${MONTH})\\s(?<day>\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s(?<year>\\d{4})\\b)?|\\b(?<day2>\\d{1,2})(?:st|nd|rd|th)?\\s(?<month2>${MONTH})(?:,?\\s(?<year2>\\d{4})\\b)?`,
  "giu",
);

interface FoundDate {
  day: string;
  start: number;
  end: number;
}

function datesIn(text: string, near: string): FoundDate[] {
  const found = [...text.matchAll(DATE)].flatMap((match) => {
    const groups = match.groups ?? {};
    const place = { start: match.index, end: match.index + match[0].length };
    if (groups.iso) {
      const [year = 0, month = 0, day = 0] = groups.iso.split("-").map(Number);
      const known = billingCalendarDay(year, month, day);
      return known ? [{ ...place, day: known, dated: true }] : [];
    }
    const month = MONTHS.indexOf((groups.month ?? groups.month2 ?? "").slice(0, 3).toLowerCase()) + 1;
    const date = Number(groups.day ?? groups.day2);
    const year = groups.year ?? groups.year2;
    const day = year ? billingCalendarDay(Number(year), month, date) : nearestYear(month, date, near);
    return day ? [{ ...place, day, dated: year !== undefined }] : [];
  });
  return found.map(({ dated, ...entry }, index) => {
    const next = found[index + 1];
    const isRange = !dated && next?.dated && RANGE_JOIN.test(text.slice(entry.end, next.start));
    return isRange ? { ...entry, day: lastBefore(entry.day, next.day) } : entry;
  });
}

const RANGE_JOIN = /^\s?(?:[-–—]|to|until|through)\s?$/iu;

function nearestYear(month: number, date: number, near: string): string | null {
  const year = Number(near.slice(0, 4));
  const days = [year - 1, year, year + 1].flatMap((option) => billingCalendarDay(option, month, date) ?? []);
  return days.toSorted((a, b) => billingDayDistance(a, near) - billingDayDistance(b, near))[0] ?? null;
}

function lastBefore(day: string, end: string): string {
  const [, month = 0, date = 0] = day.split("-").map(Number);
  const year = Number(end.slice(0, 4));
  const same = billingCalendarDay(year, month, date);
  return same !== null && same <= end ? same : (billingCalendarDay(year - 1, month, date) ?? day);
}

const SPLIT_ITEM = /\b(?:unused|remaining) time on$/iu;
const TEAM_SIGNATURE = /\bthe (?:\w+ ){0,2}team\b/giu;

function plainText(text: string): string {
  return text.replace(/[‘’]/gu, "'").replace(/\s+/gu, " ").trim();
}

const WRAPPED_LENGTH = 400;
const SENTENCE_START = /^[\p{L}\p{N}', ()-]*\p{Ll},?$/u;

function mailLines(text: string): string[] {
  const lines: string[] = [];
  let isOpen = false;
  for (const source of text.split("\n")) {
    const line = plainText(source).replace(TEAM_SIGNATURE, "").trim();
    const before = lines.at(-1);
    if (line === "") {
      isOpen = false;
      continue;
    }
    const isWrapped =
      isOpen &&
      before !== undefined &&
      before.length < WRAPPED_LENGTH &&
      /^\p{Ll}/u.test(line) &&
      SENTENCE_START.test(before);
    if (before !== undefined && (SPLIT_ITEM.test(before) || isWrapped)) lines[lines.length - 1] = `${before} ${line}`;
    else lines.push(line);
    isOpen = !source.trim().includes("\t");
  }
  return withColumns(lines);
}

function isBareLabel(line: string | undefined): boolean {
  return line !== undefined && line.length <= 40 && ANY_LABEL.test(line) && moneyIn(line).length === 0;
}

function isBareMoney(line: string | undefined): boolean {
  if (line === undefined || line.length > 20 || /\p{L}{4}/u.test(line)) return false;
  return moneyIn(line).length === 1;
}

function runLength(lines: readonly string[], start: number, isIn: (line: string | undefined) => boolean): number {
  let end = start;
  while (isIn(lines[end])) end += 1;
  return end - start;
}

function withSplitColumn(lines: readonly string[]): string[] {
  return lines.flatMap((line, index) => {
    const [value, other] = moneyIn(line);
    const label = value === undefined ? "" : line.slice(0, value.start).trim();
    const isSplit =
      value !== undefined &&
      other === undefined &&
      isBareLabel(label) &&
      isBareLabel(lines[index - 1]) &&
      isBareMoney(lines[index + 1]) &&
      isBareMoney(line.slice(value.start));
    return isSplit ? [label, line.slice(value.start).trim()] : [line];
  });
}

function withColumns(source: readonly string[]): string[] {
  const lines = withSplitColumn(source);
  const read: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const labels = runLength(lines, index, isBareLabel);
    const values = labels < 2 ? 0 : runLength(lines, index + labels, isBareMoney);
    if (values < 2) {
      const count = Math.max(1, labels);
      read.push(...lines.slice(index, index + count));
      index += count;
      continue;
    }
    for (let row = 0; row < labels; row += 1) {
      const label = lines[index + row] ?? "";
      read.push(values === labels ? `${label} ${lines[index + labels + row] ?? ""}` : label);
    }
    index += labels + values;
  }
  return read;
}

function sentencesOf(lines: readonly string[]): string[] {
  return lines.flatMap((line) => line.split(/(?<=[.!?])\s(?=[A-Z])/u));
}

function isMet(pattern: RegExp, sentence: string): boolean {
  const match = pattern.exec(sentence);
  return match !== null && !CONDITION.test(sentence.slice(0, match.index + match[0].length));
}

type RefundProof = "done" | "maybe" | null;

function refundProof(sentence: string): RefundProof {
  const match = REFUND_DONE.exec(sentence);
  if (match === null) return null;
  const before = sentence.slice(0, match.index + match[0].length);
  if (REFUND_CONDITION.test(before)) return null;
  return CONDITION.test(before.slice(before.lastIndexOf(",") + 1)) ? "maybe" : "done";
}

function withoutBrackets(line: string): string {
  return line.replace(/\([^()]{0,120}\)/gu, (part) => " ".repeat(part.length));
}

const VALUE_GAP = 60;

function labelled(lines: readonly string[], label: RegExp, not?: RegExp): Money[] {
  return lines.flatMap((source, index): Money[] => {
    const line = withoutBrackets(source);
    const match = label.exec(line);
    if (!match || not?.test(line) || FAILED_PAYMENT.test(line)) return [];
    const labelEnd = match.index + match[0].length;
    const after = line.slice(labelEnd);
    const own = moneyIn(after)[0];
    if (own) {
      const isPlanned = FUTURE_CHARGE.test(line.slice(0, labelEnd + own.start)) || WILL_CHARGE.test(after);
      return own.start <= VALUE_GAP && !isPlanned ? [own] : [];
    }
    if (FUTURE_CHARGE.test(line)) return [];
    const next = lines[index + 1];
    const value = next === undefined || after.length > VALUE_GAP ? undefined : moneyIn(next)[0];
    return value && value.start <= 2 ? [value] : [];
  });
}

function headerAmount(lines: readonly string[]): Money[] {
  return lines.flatMap((line, index) => {
    const amounts = moneyIn(line);
    const value = amounts[0];
    return value && amounts.length === 1 && isHeaderAmount(lines, index) ? [value] : [];
  });
}

function isPaidDayLine(line: string): boolean {
  return /^(?:date )?paid\b(?! (?:with|by|via|using|from)\b)/iu.test(line) && line.search(DATE) !== -1;
}

function isDayLine(line: string | undefined): boolean {
  return line !== undefined && line.search(DATE) === 0;
}

function isHeaderAmount(lines: readonly string[], index: number): boolean {
  if ((lines[index] ?? "").length > 24) return false;
  return lines
    .slice(index + 1, index + 3)
    .some(
      (next, place) =>
        isPaidDayLine(next) || (/^(?:date )?paid(?: on)?:?$/iu.test(next) && isDayLine(lines[index + place + 2])),
    );
}

function oneAmount(amounts: readonly Money[]): number | "foreign" | "mixed" | null {
  if (amounts.length === 0) return null;
  if (amounts.some((amount) => amount.isSplit)) return "mixed";
  if (amounts.some((amount) => amount.usd === null)) return "foreign";
  const values = new Set(amounts.map((amount) => amount.usd));
  return values.size === 1 ? (amounts[0]?.usd ?? null) : "mixed";
}

function sameCents(a: number, b: number): boolean {
  return Math.round(a * 100) === Math.round(b * 100);
}

function taxOf(lines: readonly string[], total: number, mustProve: boolean): number | null {
  const taxes = labelled(lines, TAX_LABEL, NOT_TAX_LABEL).flatMap((amount) => amount.usd ?? []);
  const before = labelled(lines, SUBTOTAL_LABEL).flatMap((amount) => amount.usd ?? []);
  if (taxes.length === 0) {
    const included = labelled(lines, INCLUDED_TAX_LABEL).flatMap((amount) => amount.usd ?? []);
    const [tax] = included;
    if (tax !== undefined && included.length === 1 && tax > 0 && tax < total / 2 && !mustProve) return tax;
    if (lines.some((line) => TAX_INCLUDED.test(line))) return null;
    return before.some((amount) => sameCents(amount, total)) ? 0 : null;
  }
  const sum = taxes.reduce((left, tax) => left + tax, 0);
  const options = [...taxes, sum];
  const proved = options.find((tax) => before.some((amount) => sameCents(amount + tax, total)));
  if (proved !== undefined) return Math.round(proved * 100) / 100;
  return !mustProve && taxes.length === 1 && before.length === 0 && sum < total / 2 ? sum : null;
}

function merchantOf(mail: GmailMail): Merchant | null {
  const domain = mail.from.address.split("@").at(-1)?.toLowerCase() ?? "";
  const isUnder = (parent: string) => domain === parent || domain.endsWith(`.${parent}`);
  const known = MERCHANT_DOMAINS.find(([parent]) => isUnder(parent));
  if (known) return known[1];
  if (!isUnder("stripe.com")) return null;
  const named = `${mail.from.name} ${mail.subject}`;
  if (/\banthropic\b/iu.test(named)) return "anthropic";
  if (/\bopenai\b/iu.test(named)) return "openai";
  return /\bmodal(?: labs)?\b/iu.test(named) ? "modal" : null;
}

interface ServiceMatch {
  service: BillingService;
  sure: boolean;
}

const EXTRA_USAGE_CREDIT = /\bextra usage(?: credits?)?(?: (?:purchase|grant|balance|top[- ]?up))?/giu;

const SERVICE_WORDS: Readonly<Record<Merchant, readonly (readonly [RegExp, BillingService])[]>> = {
  anthropic: [
    [/\bextra usage\b/iu, "claude"],
    [
      /\b(?:api|console|prepaid|one-time|usage) credits?\b|\bcredits? (?:purchase|grant|balance|top[- ]?up)|\bauto[- ]?(?:recharge|reload)|\b(?:claude|anthropic) api\b|\bapi usage\b/iu,
      "claude-api",
    ],
    [/\bclaude (?:pro|max|team)\b|\b(?:pro|max|team) plan\b|\bclaude\.ai\b/iu, "claude"],
  ],
  openai: [
    [/\bchatgpt\b|\bcodex\b/iu, "chatgpt"],
    [/\bapi\b|\bcredits?\b|\busage\b/iu, "openai-api"],
  ],
  google: [
    [/\bcolab\b/iu, "colab"],
    [/\bgemini api\b|\bai studio\b|\bgenerative language\b/iu, "gemini-api"],
    [/\bgoogle ai (?:plus|pro|ultra|max)\b|\bgoogle one\b|\bgemini advanced\b|\bai premium\b/iu, "google"],
    [/\bchatgpt (?:plus|pro|go)\b|\bchatgpt\b[^\n]{0,24}\bopenai\b/iu, "chatgpt"],
    [/\bclaude (?:pro|max)\b|\bclaude by anthropic\b/iu, "claude"],
  ],
  modal: [[/(?:)/u, "modal"]],
  apple: [
    [/\bchatgpt\b/iu, "chatgpt"],
    [/\bclaude\b/iu, "claude"],
    [/\bgoogle (?:one|ai)\b|\bgemini\b/iu, "google"],
  ],
};

function serviceIn(merchant: Merchant, source: string): ServiceMatch | null {
  const text = source.replace(EXTRA_USAGE_CREDIT, "extra usage");
  const found = [
    ...new Set(SERVICE_WORDS[merchant].flatMap(([words, service]) => (words.test(text) ? [service] : []))),
  ];
  const first = found[0];
  const isResold = merchant === "apple" || (merchant === "google" && (first === "claude" || first === "chatgpt"));
  if (first !== undefined) return { service: first, sure: found.length === 1 && !isResold };
  return merchant === "google" && /\bgoogle cloud\b|\bcloud platform\b|\bvertex\b/iu.test(text)
    ? { service: "gemini-api", sure: false }
    : null;
}

const ITEM_LINES_BEFORE = 5;

interface Item {
  text: string;
  usd: number | null;
}

function itemsOf(lines: readonly string[]): Item[] {
  const items: Item[] = [];
  let first = 0;
  lines.forEach((line, index) => {
    const isLabel = ANY_LABEL.test(line);
    const amount = moneyIn(line)[0];
    if (!isLabel && amount === undefined) return;
    const above = lines.slice(Math.max(first, index - ITEM_LINES_BEFORE), index);
    const text = [...above.filter((known) => !/[.!?]$/u.test(known)), line].join("\n");
    first = index + 1;
    if (
      !isLabel &&
      amount !== undefined &&
      !isHeaderAmount(lines, index) &&
      /\p{L}{2}/u.test(text) &&
      !UNUSED_TIME.test(text)
    )
      items.push({ text, usd: amount.usd });
  });
  return items;
}

function textOf(items: readonly Item[]): string {
  return items.map((item) => item.text).join("\n");
}

interface FoundService {
  match: ServiceMatch;
  others: Item[];
}

function boughtService(
  merchant: Merchant,
  subject: string,
  lines: readonly string[],
  items: readonly Item[],
): FoundService | null {
  const isShop = merchant === "google" || merchant === "apple";
  const matched = items.filter((item) => serviceIn(merchant, item.text) !== null);
  if (isShop && matched.length > 0 && matched.every((item) => item.usd !== null && item.usd <= 0)) return null;
  const others = items.filter(
    (item) => (item.usd ?? 0) > 0 && !matched.includes(item) && !matched.some((known) => known.usd === item.usd),
  );
  const inItems = serviceIn(merchant, textOf(matched));
  if (inItems && matched.length > 0) return { match: inItems, others: isShop ? others : [] };
  const inSubject = serviceIn(merchant, subject);
  if (inSubject) return { match: inSubject, others };
  const total = lines.findLastIndex((line) => TOTAL_LABEL.test(line));
  const body = isShop && others.length > 0 && total !== -1 ? lines.slice(0, total) : lines;
  const inText = serviceIn(merchant, body.join("\n"));
  return inText && { match: { ...inText, sure: inText.sure && items.length === 0 }, others };
}

const PLAN_SIZE = "(?:[^\\n]{0,16}?\\b(?<size>\\d{1,2}x)\\b)?";
const PLAN_WORDS: Partial<Record<BillingService, { words: readonly RegExp[]; prefix: string }>> = {
  claude: {
    words: [
      new RegExp(`\\bclaude (?<name>max|pro|team)\\b${PLAN_SIZE}`, "iu"),
      new RegExp(`\\b(?<name>max|pro|team) (?:plan|subscription)\\b${PLAN_SIZE}`, "iu"),
      /\b(?<name>max)\b[^\n]{0,4}?\b(?<size>\d{1,2}x)\b/iu,
    ],
    prefix: "",
  },
  chatgpt: { words: [new RegExp(`\\bchatgpt (?<name>pro|plus|go|business|team)\\b${PLAN_SIZE}`, "iu")], prefix: "" },
  google: { words: [new RegExp(`\\bgoogle ai (?<name>ultra|max|pro|plus)\\b${PLAN_SIZE}`, "iu")], prefix: "AI " },
};

const GOOGLE_STORAGE = /\bgoogle one\b[^\n]{0,16}?\b(\d+ ?[TG]B)\b|\b(\d+ ?[TG]B)\b\W{0,4}\bgoogle one\b/iu;

function planIn(service: BillingService, text: string): string | null {
  const plan = PLAN_WORDS[service];
  const groups = plan?.words
    .map((words) => words.exec(text))
    .filter((match) => match !== null)
    .toSorted((a, b) => a.index - b.index)[0]?.groups;
  if (!plan || !groups) {
    const storage = service === "google" ? GOOGLE_STORAGE.exec(text) : null;
    return storage ? `Google One ${storage[1] ?? storage[2]}` : null;
  }
  const name = (groups.name ?? "").toLowerCase();
  const size = groups.size ? ` ${groups.size.toLowerCase()}` : "";
  return `${plan.prefix}${name.charAt(0).toUpperCase()}${name.slice(1)}${size}`;
}

interface Period {
  start: string | null;
  next: string | null;
  interval: BillingInterval | null;
}

const NEXT_DATE =
  /\b(?:next (?:billing|payment|charge|renewal)(?: date)?|renews?|auto-?renews?|valid until)\b[^\d\n]{0,24}$/iu;
const END_DATE = /\b(?:until|through|expires?|ends?|ending)\b[^\d\n]{0,24}$/iu;

const NO_PERIOD: Period = { start: null, next: null, interval: null };

function periodIn(lines: readonly string[], day: string): Period {
  for (const line of lines) {
    if (UNUSED_TIME.test(line)) continue;
    const dates = datesIn(line, day);
    for (const [index, start] of dates.entries()) {
      const end = dates[index + 1];
      if (!end || !RANGE_JOIN.test(line.slice(start.end, end.start)) || end.day <= start.day) continue;
      const length = billingDayDistance(start.day, end.day);
      if (length > 370) continue;
      return {
        start: start.day,
        next: end.day,
        interval: length >= 300 ? "year" : length >= 27 && length <= 31 ? "month" : null,
      };
    }
  }
  const named = lines.join("\n");
  const next = datedAfter(lines, NEXT_DATE, day);
  const interval = /\/ ?(?:month|mo)\b|\bmonthly\b|\bper month\b/iu.test(named)
    ? "month"
    : /\/ ?(?:year|yr)\b|\b(?:yearly|annual)\b|\bper year\b/iu.test(named)
      ? "year"
      : null;
  return { start: null, next: next !== null && next > day ? next : null, interval };
}

function datedAfter(lines: readonly string[], label: RegExp, day: string): string | null {
  for (const [index, line] of lines.entries()) {
    const dates = datesIn(line, day);
    const own = dates.find((date) => label.test(line.slice(0, date.start)));
    if (own) return own.day;
    const first = dates[0];
    if (first?.start === 0 && label.test(lines[index - 1] ?? "")) return first.day;
  }
  return null;
}

const PAID_DATE = /\b(?:date paid|paid(?: on)?|payment date)\b[^\d\n]{0,16}$/iu;
const ORDER_DATE = /\b(?:order|purchase) date\b[^\d\n]{0,16}$/iu;
const REFUND_DATE = /\b(?:refunded(?: on)?|refund date)\b[^\d\n]{0,16}$/iu;
const LATE_MAIL_DAYS = 400;

function namedDay(lines: readonly string[], label: RegExp, received: string): string | null {
  const named = datedAfter(lines, label, received);
  return named !== null && named <= received && billingDayDistance(named, received) <= LATE_MAIL_DAYS ? named : null;
}

const REFERENCE =
  /\b(?:receipt|invoice|order|transaction|payment)(?: (?:number|id|no\.?))?\s?[:#]?\s?#?\s?([A-Z0-9][A-Z0-9.-]{5,40})/giu;

const SUBJECT_REFERENCE = /#\s?([A-Z0-9][A-Z0-9-]{5,40})/giu;

function referencesIn(subject: string, text: string): string[] {
  const found = [...`${subject}\n${text}`.matchAll(REFERENCE), ...subject.matchAll(SUBJECT_REFERENCE)].flatMap(
    (match) => {
      const value = (match[1] ?? "").replace(/[.-]+$/u, "").toUpperCase();
      return /\d{3}/u.test(value) && !/^\d{4}-\d{2}-\d{2}$/u.test(value) ? [value] : [];
    },
  );
  return [...new Set(found)].slice(0, 8);
}

export function billingMailId(mail: Pick<GmailMail, "messageId" | "accountId" | "uid">): string {
  const key = mail.messageId.trim() || `${mail.accountId}:${mail.uid}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function planService(merchant: Merchant, found: ServiceMatch | null): BillingService | null {
  if (found && isOneOf(BILLING_PLAN_PROVIDERS, found.service)) return found.service;
  if (found) return null;
  return merchant === "anthropic" ? "claude" : merchant === "openai" ? "chatgpt" : null;
}

type Read = ReturnType<typeof oneAmount>;

interface Paid {
  read: Read;
  total: number | null;
  proven: boolean;
}

function refunded(subject: string, sentences: readonly string[], isCancelledOrder: boolean): Paid | null {
  const text = sentences.join("\n");
  const proofs = sentences.map(refundProof);
  const isDone = proofs.includes("done");
  if (!proofs.some((proof) => proof !== null) && (REFUND_DENIED.test(text) || REFUND_ASKED.test(text))) return null;
  if (isCancelledOrder && !isDone && NOT_CHARGED.test(text)) return null;
  const amounts = (label: RegExp) =>
    labelled(sentences, label).map((amount) => ({
      ...amount,
      usd: amount.usd === null ? null : Math.abs(amount.usd),
    }));
  const read = oneAmount(amounts(REFUND_LABEL)) ?? oneAmount(amounts(TOTAL_LABEL));
  const hasReceipt = RECEIPT_NUMBER.test(text) || /#\s?\S*\d{3}/u.test(subject);
  if (read === null && !proofs.some((proof) => proof !== null) && !hasReceipt) return null;
  return { read, total: null, proven: isDone || (hasReceipt && !isCancelledOrder && !proofs.includes("maybe")) };
}

interface PaidDays {
  hasPaidDay: boolean;
  hasOrderDay: boolean;
}

function isPlannedCharge(sentence: string): boolean {
  return PLANNED_CHARGE.test(sentence) && (!REPEATED_CHARGE.test(sentence) || sentence.search(DATE) !== -1);
}

function paidIn(source: string, sentences: readonly string[], days: PaidDays): Paid | null {
  const subject = source.replace(CARD_ENDING, "card");
  if (FAILED_PAYMENT.test(subject) || FAILED_SUBJECT.test(subject)) return null;
  const sure = labelled(sentences, SURE_PAID_LABEL, DUE_LABEL);
  const isOtherSubject = NOT_PAID_SUBJECT.test(subject) && !STRONG_SUBJECT.test(subject);
  const isSure = sure.length > 0 || days.hasPaidDay;
  if (isOtherSubject && !isSure) return null;
  const isPaidSubject = (PAID_SUBJECT.test(subject) || STRONG_SUBJECT.test(subject)) && !isOtherSubject;
  const hasPaidDay = days.hasPaidDay || days.hasOrderDay;
  const isPlanned =
    isOtherSubject ||
    (!isPaidSubject && !isSure && sentences.some((sentence) => FREE_TIME.test(sentence) || isPlannedCharge(sentence)));
  const sum = oneAmount(labelled(sentences, TOTAL_LABEL, DUE_LABEL));
  const total = typeof sum === "number" ? sum : null;
  const isDue = labelled(sentences, DUE_LABEL).some((amount) => amount.usd === null || amount.usd > 0);
  const paid = oneAmount(labelled(sentences, PAID_LABEL, DUE_LABEL)) ?? oneAmount(headerAmount(sentences));
  if (paid !== null) {
    if (typeof paid === "number" && (paid < 0 || (paid === 0 && isDue))) return null;
    return { read: paid, total, proven: !isPlanned && (isPaidSubject || hasPaidDay || sure.length > 0) };
  }
  if (isDue && !hasPaidDay) return null;
  if (sentences.some((sentence) => isMet(FAILED_PAYMENT, sentence))) return null;
  const isProvenText = sentences.some((sentence) => isMet(PAID_TEXT, sentence));
  const proven = !isPlanned && (hasPaidDay || isPaidSubject || isProvenText);
  if (total !== null && (total < 0 || (total === 0 && !proven))) return null;
  if (sum === null) return UNREAD_SUBJECT.test(subject) ? { read: null, total, proven } : null;
  return proven || BILL_SUBJECT.test(subject) ? { read: sum, total, proven } : null;
}

function isDiscounted(source: readonly string[]): boolean {
  const total = source.findLastIndex((line) => TOTAL_LABEL.test(line) || SURE_PAID_LABEL.test(line));
  const lines = total === -1 ? source : source.slice(0, total);
  return lines.some((line, index) => {
    const amounts = moneyIn(line).filter((amount) => amount.usd !== 0);
    if (amounts.length === 0) return false;
    if (DISCOUNT.test(line)) return true;
    return amounts.some((amount) => (amount.usd ?? 0) < 0) && !APPLIED.test(`${lines[index - 1] ?? ""}\n${line}`);
  });
}

export function readBillingMail(mail: GmailMail): MailFact | null {
  const merchant = merchantOf(mail);
  if (merchant === null) return null;
  const subject = plainText(mail.subject);
  const lines = mailLines(mail.text);
  const sentences = sentencesOf(lines);
  const text = lines.join("\n");
  const received = localDay(Date.parse(mail.receivedAt));
  const isCancelledOrder =
    CANCEL_SUBJECT.test(subject) && CANCELLED_ORDER.test(subject) && !NOT_CANCELLED_ORDER.test(subject);
  const isRefund = REFUND_SUBJECT.test(subject) || isCancelledOrder;
  const surePaidDay = namedDay(lines, isRefund ? REFUND_DATE : PAID_DATE, received);
  const orderDay = isRefund ? null : namedDay(lines, ORDER_DATE, received);
  const paidDay = surePaidDay ?? orderDay;
  const paid = isRefund
    ? refunded(subject, sentences, isCancelledOrder)
    : paidIn(subject, sentences, { hasPaidDay: surePaidDay !== null, hasOrderDay: orderDay !== null });
  const fact: MailFact = {
    id: billingMailId(mail),
    accountId: mail.accountId,
    account: mail.account.slice(0, BILLING_LIMITS.address),
    from: mail.from.address.slice(0, BILLING_LIMITS.address),
    subject: subject.slice(0, BILLING_LIMITS.subject),
    at: mail.receivedAt,
    kind: "payment",
    problem: null,
    service: null,
    date: received,
    amountUsd: null,
    taxUsd: null,
    priceUsd: null,
    references: referencesIn(subject, text),
    plan: null,
    interval: null,
    periodStart: null,
    nextDate: null,
    full: false,
  };

  const notice = isRefund ? undefined : noticeOf(mail, merchant, subject, sentences, paid, fact);
  if (notice !== undefined) return notice;
  if (paid === null) return null;
  if (
    !paid.proven &&
    !RECEIPT_SUBJECT.test(subject) &&
    !/\breceipt\b|\border (?:number|id)\b|\binvoice number\b/iu.test(text)
  )
    return null;

  const items = itemsOf(lines);
  const found = boughtService(merchant, subject, lines, items);
  if (found === null && (merchant === "google" || merchant === "apple")) return null;

  const { read, total, proven } = paid;
  const amount = typeof read === "number" ? read : null;
  const price = amount !== null && total !== null && total > amount ? total : amount;
  const others = (found?.others ?? []).filter((item) => item.usd !== amount && item.usd !== price);
  const service = found?.match.service ?? null;
  const planItems = items.filter((item) => !EXTRA_USAGE.test(item.text));
  const hasExtra = service === "claude" && planItems.length < items.length;
  const itemPlan = service === null ? null : planIn(service, textOf(planItems));
  const isExtra = hasExtra && itemPlan === null;
  const period = isExtra ? NO_PERIOD : periodIn(lines, received);
  const known: MailFact = {
    ...fact,
    kind: isRefund ? "refund" : "payment",
    service,
    date: paidDay ?? received,
    amountUsd: amount === null ? null : isRefund ? -amount : amount,
    taxUsd: price === null ? null : taxOf(lines, price, isRefund),
    priceUsd: isRefund ? null : price,
    plan: service === null || isExtra ? null : (itemPlan ?? planIn(service, subject) ?? planIn(service, text)),
    interval: period.interval,
    periodStart: period.start,
    nextDate: period.next,
    full:
      !PART_PERIOD.test(text) &&
      !isRefund &&
      !hasExtra &&
      period.interval !== null &&
      (price ?? 0) > 0 &&
      !isDiscounted(lines),
  };
  const problem: BillingMailProblem | null = !mail.verified
    ? "sender"
    : read === "foreign"
      ? "currency"
      : amount === null
        ? "amount"
        : found?.match.sure !== true || others.length > 0
          ? "service"
          : proven
            ? null
            : "unproven";
  return problem === null ? known : { ...known, kind: "problem", problem };
}

function isAboutNotice(sentence: string): boolean {
  if (/\bcancell?|\b(?:reactivated|resumed|restored|continues|welcome back)\b/iu.test(sentence)) return true;
  return !/[.!?]$/u.test(sentence) && moneyIn(sentence).length === 0;
}

function noticeOf(
  mail: GmailMail,
  merchant: Merchant,
  subject: string,
  sentences: readonly string[],
  paid: Paid | null,
  fact: MailFact,
): MailFact | null | undefined {
  const text = sentences.join("\n");
  const hasPaid = paid?.proven && paid.read !== null && paid.read !== 0;
  const isCancel = CANCEL_SUBJECT.test(subject)
    ? !NOT_CANCEL_SUBJECT.test(subject) && !CANCEL_UNDONE.test(subject)
    : !hasPaid &&
      !/\breceipt\b/iu.test(subject) &&
      !EARLIER_CANCEL.test(subject) &&
      sentences.some((sentence) => isMet(CANCEL_TEXT, sentence) && !EARLIER_CANCEL.test(sentence));
  const isResume =
    !isCancel && (RESUME_SUBJECT.test(subject) || (CANCEL_SUBJECT.test(subject) && CANCEL_UNDONE.test(subject)));
  if (!isCancel && !isResume) return undefined;
  const service = planService(merchant, serviceIn(merchant, subject) ?? serviceIn(merchant, text));
  if (!mail.verified || service === null) return null;
  const end = isCancel ? datedAfter(sentences, END_DATE, fact.date) : null;
  return {
    ...fact,
    kind: isCancel ? "cancelled" : "resumed",
    service,
    plan: planIn(service, [subject, ...sentences.filter(isAboutNotice)].join("\n")),
    nextDate: end !== null && end >= fact.date ? end : null,
  };
}
