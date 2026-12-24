import {
  BILLING_API_PROVIDERS,
  BILLING_PLAN_PROVIDERS,
  type BillingPayment,
  type BillingService,
  billingDayDistance,
} from "@marion/contracts/ipc";
import { isOneOf } from "@marion/contracts/runtime-values";
import { LIFE_PAYMENT_PREFIX, type LifeCharge, leastPlanPayment, lifeBilling, lifeCharges } from "./billing-life";
import type { MailFact } from "./billing-mails";
import type { BillingFile, MailEdit, SavedPayment } from "./billing-store";

const SAME_PAYMENT_DAYS = 2;
const OWN_PAYMENT_DAYS = 3;
const RENEWAL_DAYS = 10;
const TYPED_LEAST_SHARE = 0.7;
const TYPED_MOST_SHARE = 1.35;
const API_TAX_MOST_SHARE = 1.13;

export interface ReceiptPayment {
  id: string;
  mailIds: string[];
  service: BillingService;
  date: string;
  at: string;
  amountUsd: number;
  taxUsd: number | null;
  priceUsd: number;
  note: string;
  references: string[];
  plan: string | null;
  interval: MailFact["interval"];
  periodStart: string | null;
  nextDate: string | null;
  full: boolean;
  edited: boolean;
}

interface Group {
  mails: MailFact[];
  payment: ReceiptPayment;
}

function mailShape(mail: MailFact): string {
  return `${mail.accountId} ${mail.from} ${mail.subject.replace(/\S*\d\S*/gu, "#")}`;
}

function isWithoutTax(mail: MailFact, whole: MailFact): boolean {
  if (mail.taxUsd !== null || !whole.taxUsd || mail.amountUsd === null || whole.amountUsd === null) return false;
  return (
    mail.kind === "payment" &&
    mail.references.length === 0 &&
    Math.round((mail.amountUsd + whole.taxUsd) * 100) === Math.round(whole.amountUsd * 100)
  );
}

function isNextRefund(group: Group, mail: MailFact, groups: readonly Group[]): boolean {
  if (!group.mails.some((known) => mailShape(known) === mailShape(mail))) return false;
  const related = groups.filter(({ payment }) =>
    payment.references.some((reference) => mail.references.includes(reference)),
  );
  const paid = related.filter(({ payment }) => payment.amountUsd > 0);
  if (paid.length === 0) return true;
  const rest = related.reduce((sum, { payment }) => sum + payment.amountUsd, mail.amountUsd ?? 0);
  return Math.round(rest * 100) >= 0;
}

function isSamePayment(group: Group, mail: MailFact, groups: readonly Group[]): boolean {
  const [first] = group.mails;
  if (!first || first.kind !== mail.kind || first.service !== mail.service) return false;
  const isSameAmount = group.mails.some((known) => known.amountUsd === mail.amountUsd);
  if (!isSameAmount && !group.mails.some((known) => isWithoutTax(known, mail) || isWithoutTax(mail, known)))
    return false;
  const isNear = billingDayDistance(first.date, mail.date) <= SAME_PAYMENT_DAYS;
  if (group.mails.some((known) => known.references.some((reference) => mail.references.includes(reference))))
    return isNear || mail.kind !== "refund" || !isNextRefund(group, mail, groups);
  if (!isNear || group.mails.some((known) => mailShape(known) === mailShape(mail))) return false;
  if (isOneOf(BILLING_PLAN_PROVIDERS, mail.service) && group.mails.every((known) => known.from !== mail.from))
    return true;
  return mail.references.length === 0 || group.mails.some((known) => known.references.length === 0);
}

function receiptOf(mail: MailFact, service: BillingService, amountUsd: number): ReceiptPayment {
  return {
    id: mail.id,
    mailIds: [mail.id],
    service,
    date: mail.date,
    at: mail.at,
    amountUsd,
    taxUsd: mail.taxUsd,
    priceUsd: mail.priceUsd ?? amountUsd,
    note: mail.plan ?? "",
    references: mail.references,
    plan: mail.plan,
    interval: mail.interval,
    periodStart: mail.periodStart,
    nextDate: mail.nextDate,
    full: mail.full,
    edited: false,
  };
}

function joined(known: ReceiptPayment, next: ReceiptPayment): ReceiptPayment {
  const { amountUsd, priceUsd } = next.amountUsd > known.amountUsd ? next : known;
  return {
    ...known,
    mailIds: [...known.mailIds, ...next.mailIds],
    amountUsd,
    priceUsd,
    taxUsd: known.taxUsd ?? next.taxUsd,
    note: known.note || next.note,
    references: [...new Set([...known.references, ...next.references])],
    plan: known.plan ?? next.plan,
    interval: known.interval ?? next.interval,
    periodStart: known.periodStart ?? next.periodStart,
    nextDate: known.nextDate ?? next.nextDate,
    full: known.full || next.full,
  };
}

type PaymentEdit = Extract<MailEdit, { kind: "payment" }>;

function answered(mail: MailFact, edit: PaymentEdit): MailFact {
  const { service, amountUsd, date } = edit;
  const isSame = amountUsd === mail.amountUsd && service === mail.service;
  return {
    ...mail,
    kind: amountUsd < 0 ? "refund" : "payment",
    problem: null,
    service,
    amountUsd,
    date,
    taxUsd: isSame ? mail.taxUsd : null,
    priceUsd: isSame ? mail.priceUsd : null,
  };
}

function edited(payment: ReceiptPayment, edit: PaymentEdit): ReceiptPayment {
  const { service, amountUsd, date, note } = edit;
  const isSame = amountUsd === payment.amountUsd && service === payment.service;
  return {
    ...payment,
    service,
    amountUsd,
    date,
    note,
    taxUsd: isSame ? payment.taxUsd : null,
    priceUsd: isSame ? payment.priceUsd : amountUsd,
    edited: true,
  };
}

function withRefundTax(group: Group, groups: readonly Group[]): ReceiptPayment {
  const { payment, mails } = group;
  if (payment.amountUsd >= 0 || payment.taxUsd !== null) return payment;
  const references = new Set(mails.flatMap((mail) => mail.references));
  const original = groups.find(
    (known) =>
      known.payment.service === payment.service &&
      known.payment.amountUsd === -payment.amountUsd &&
      known.mails.some((mail) => mail.references.some((reference) => references.has(reference))),
  );
  return { ...payment, taxUsd: original?.payment.taxUsd ?? null };
}

export function receiptPayments(file: Pick<BillingFile, "mails" | "mailEdits">): ReceiptPayment[] {
  const groups: Group[] = [];
  for (const source of file.mails.toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) {
    const edit = file.mailEdits[source.id];
    const mail = source.kind === "problem" && edit?.kind === "payment" ? answered(source, edit) : source;
    if (mail.kind === "problem" || mail.kind === "cancelled" || mail.kind === "resumed") continue;
    if (mail.service === null || mail.amountUsd === null) continue;
    const payment = receiptOf(mail, mail.service, mail.amountUsd);
    const group = groups.find((known) => isSamePayment(known, mail, groups));
    if (group) {
      group.mails.push(mail);
      group.payment = joined(group.payment, payment);
    } else groups.push({ mails: [mail], payment });
  }
  return groups.flatMap((group) => {
    const edits = group.mails.flatMap((mail) => file.mailEdits[mail.id] ?? []);
    const payment = withRefundTax(group, groups);
    const edit = edits.find((entry) => entry.kind === "payment");
    if (edit) return [edited(payment, edit)];
    return edits.length > 0 ? [] : [payment];
  });
}

function coversOwn(
  receipt: Pick<ReceiptPayment, "service" | "date" | "amountUsd" | "taxUsd">,
  own: Pick<SavedPayment, "service" | "date" | "amountUsd" | "source">,
  days = OWN_PAYMENT_DAYS,
): boolean {
  if (billingDayDistance(receipt.date, own.date) > days) return false;
  if (receipt.service !== own.service) return own.service === "other" && receipt.amountUsd === own.amountUsd;
  if (receipt.amountUsd === own.amountUsd) return true;
  if (isOneOf(BILLING_API_PROVIDERS, own.service)) {
    const { amountUsd, taxUsd } = receipt;
    if (own.source !== "typed" || own.amountUsd <= 0) return false;
    return taxUsd === null
      ? amountUsd > own.amountUsd && amountUsd <= own.amountUsd * API_TAX_MOST_SHARE
      : Math.round((own.amountUsd + taxUsd) * 100) === Math.round(amountUsd * 100);
  }
  return (
    own.source === "typed" &&
    own.service !== "other" &&
    own.amountUsd > 0 &&
    receipt.amountUsd >= own.amountUsd * TYPED_LEAST_SHARE &&
    receipt.amountUsd <= own.amountUsd * TYPED_MOST_SHARE
  );
}

export function coveringReceipts(
  payments: readonly SavedPayment[],
  receipts: readonly ReceiptPayment[],
): Map<SavedPayment, ReceiptPayment> {
  const left = [...receipts];
  const covering = new Map<SavedPayment, ReceiptPayment>();
  const exact = payments.toSorted(
    (a, b) =>
      Number(a.service === "other") - Number(b.service === "other") ||
      Number(isExact(b, receipts)) - Number(isExact(a, receipts)) ||
      a.date.localeCompare(b.date),
  );
  for (const own of exact) {
    if (own.separate) continue;
    const match = left
      .filter((receipt) => coversOwn(receipt, own))
      .toSorted(
        (a, b) =>
          Number(b.amountUsd === own.amountUsd) - Number(a.amountUsd === own.amountUsd) ||
          billingDayDistance(a.date, own.date) - billingDayDistance(b.date, own.date),
      )[0];
    if (!match) continue;
    left.splice(left.indexOf(match), 1);
    covering.set(own, match);
  }
  return covering;
}

export function uncoveredPayments(
  payments: readonly SavedPayment[],
  receipts: readonly ReceiptPayment[],
): SavedPayment[] {
  const covering = coveringReceipts(payments, receipts);
  return payments.filter((own) => !covering.has(own));
}

function isExact(own: SavedPayment, receipts: readonly ReceiptPayment[]): boolean {
  return receipts.some((receipt) => receipt.amountUsd === own.amountUsd && coversOwn(receipt, own));
}

export const MAIL_PAYMENT_PREFIX = "mail:";

export interface KnownPayment extends BillingPayment {
  at: string | null;
}

function coversCharge(payment: KnownPayment, likely: BillingService | null, charge: LifeCharge): boolean {
  const isSameUnnamed =
    payment.service === "other" && (payment.amountUsd === charge.amountUsd || likely === charge.service);
  const shown = isSameUnnamed ? { ...payment, service: charge.service } : payment;
  const days = charge.renews ? RENEWAL_DAYS : OWN_PAYMENT_DAYS;
  return [charge.service, ...(charge.likely === null ? [] : [charge.likely])].some((service) =>
    coversOwn(shown, { ...charge, service, source: "typed" }, days),
  );
}

function isUpgradePayment(payment: KnownPayment, charge: LifeCharge, file: BillingFile): boolean {
  if (!charge.renews || payment.source === "life" || payment.service !== charge.service) return false;
  if (!isOneOf(BILLING_PLAN_PROVIDERS, charge.service)) return false;
  const least = leastPlanPayment(file.readings[charge.service]?.name ?? null);
  return (
    least !== null &&
    charge.amountUsd < least &&
    payment.amountUsd >= least &&
    billingDayDistance(payment.date, charge.date) <= OWN_PAYMENT_DAYS
  );
}

type ChargedSubscriptions = Map<string, Set<string>>;

function isPairedCharge(
  payment: KnownPayment,
  charge: LifeCharge,
  owners: ChargedSubscriptions,
  pairs: ReadonlySet<string>,
): boolean {
  if (billingDayDistance(payment.date, charge.date) > RENEWAL_DAYS) return false;
  return [...(owners.get(payment.id) ?? [])].some((owner) => pairs.has(`${charge.subscription}|${owner}`));
}

function addOwner(owners: ChargedSubscriptions, paymentId: string, subscription: string | null): void {
  if (subscription === null) return;
  owners.set(paymentId, new Set([...(owners.get(paymentId) ?? []), subscription]));
}

function withLifePayments(known: readonly KnownPayment[], file: BillingFile, today: string): KnownPayment[] {
  const payments = [...known];
  const likely = new Map<string, BillingService>();
  const owners: ChargedSubscriptions = new Map();
  for (const charges of lifeCharges(lifeBilling(file.life), today)) {
    const free = new Set(payments);
    const pairs = new Set<string>();
    const left: LifeCharge[] = [];
    for (const charge of charges) {
      const [match] = [...free]
        .filter(
          (payment) =>
            coversCharge(payment, likely.get(payment.id) ?? null, charge) || isUpgradePayment(payment, charge, file),
        )
        .toSorted((a, b) => billingDayDistance(a.date, charge.date) - billingDayDistance(b.date, charge.date));
      if (match) {
        free.delete(match);
        for (const owner of owners.get(match.id) ?? []) pairs.add(`${charge.subscription}|${owner}`);
        addOwner(owners, match.id, charge.subscription);
        if (match.service === "other" && charge.service !== "other")
          payments[payments.indexOf(match)] = { ...match, service: charge.service };
        continue;
      }
      left.push(charge);
    }
    const added: KnownPayment[] = [];
    for (const charge of left) {
      const same = [...free].find((payment) => isPairedCharge(payment, charge, owners, pairs));
      if (same) {
        free.delete(same);
        continue;
      }
      const id = `${LIFE_PAYMENT_PREFIX}${charge.id}`;
      addOwner(owners, id, charge.subscription);
      if (charge.likely !== null) likely.set(id, charge.likely);
      const { service, date, amountUsd, note } = charge;
      added.push({ id, service, date, amountUsd, taxUsd: null, note, source: "life", at: null });
    }
    payments.push(...added);
  }
  return payments.flatMap((payment) => {
    const edit = payment.source === "life" ? file.lifeEdits[payment.id] : undefined;
    if (edit === undefined) return [payment];
    if (edit.kind === "removed") return [];
    const { service, date, amountUsd, note } = edit;
    return [{ ...payment, service, date, amountUsd, note, source: "typed" }];
  });
}

export function billingPayments(file: BillingFile, today: string): KnownPayment[] {
  const receipts = receiptPayments(file);
  const own = uncoveredPayments(file.payments, receipts).map(
    ({ separate: _separate, ...payment }): KnownPayment => ({ ...payment, taxUsd: null, at: null }),
  );
  const read = receipts.map(
    (receipt): KnownPayment => ({
      id: `${MAIL_PAYMENT_PREFIX}${receipt.id}`,
      service: receipt.service,
      date: receipt.date,
      amountUsd: receipt.amountUsd,
      taxUsd: receipt.taxUsd,
      note: receipt.note,
      source: receipt.edited ? "typed" : "receipt",
      at: receipt.at,
    }),
  );
  return withLifePayments([...own, ...read], file, today).sort(
    (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  );
}
