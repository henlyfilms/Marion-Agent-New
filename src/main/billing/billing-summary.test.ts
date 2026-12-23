import { type BillingOverview, billingDayDistance } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import type { MailFact } from "./billing-mails";
import { receiptPayments } from "./billing-payments";
import { type BillingFile, emptyBillingFile, type SavedPayment } from "./billing-store";
import { type BillingStates, billingOverview, type MachineUse } from "./billing-summary";

const TODAY = "2026-12-22";
const STATES: BillingStates = {
  value: "ready",
  plans: { claude: "ready", chatgpt: "ready", google: "ready" },
  reports: { "claude-api": "ready", "openai-api": "ready" },
  modal: "ready",
  colab: "ready",
  life: "ready",
  mail: {
    state: "ready",
    accounts: ["owner@example.com"],
    inboxOnly: false,
    missed: false,
    readAt: `${TODAY}T20:00:00.000Z`,
  },
};

let count = 0;
function fact(change: Partial<MailFact>): MailFact {
  count += 1;
  const date = change.date ?? "2026-12-09";
  return {
    id: `mail-${count}`,
    accountId: "one",
    account: "owner@example.com",
    from: "billing@anthropic.com",
    subject: `Your receipt #${count}`,
    at: `${date}T20:00:00.000Z`,
    kind: "payment",
    problem: null,
    service: "claude",
    date,
    amountUsd: 108.25,
    taxUsd: 8.25,
    priceUsd: null,
    references: [`REF-${count}`],
    plan: "Max 5x",
    interval: "month",
    periodStart: date,
    nextDate: null,
    full: true,
    ...change,
  };
}

function own(change: Partial<SavedPayment>): SavedPayment {
  count += 1;
  return {
    id: `own-${count}`,
    service: "claude",
    date: "2026-12-09",
    amountUsd: 100,
    note: "",
    source: "typed",
    separate: false,
    ...change,
  };
}

function view(change: Partial<BillingFile>, states: Partial<BillingStates> = {}, today = TODAY): BillingOverview {
  return billingOverview({ ...emptyBillingFile(), ...change }, { ...STATES, ...states }, null, today);
}

const planOf = (overview: BillingOverview, provider: string) =>
  overview.plans.find((plan) => plan.provider === provider);
const creditOf = (overview: BillingOverview, provider: string) =>
  overview.credits.find((credit) => credit.provider === provider);

describe("the use of a plan", () => {
  const use: MachineUse = {
    since: "2026-12-01",
    rows: [
      { day: "2026-12-06", provider: "google", kind: "plan", usd: 26.19, unpriced: "none" },
      { day: "2026-12-22", provider: "google", kind: "plan", usd: 112.59, unpriced: "none" },
      { day: "2026-12-05", provider: "claude", kind: "plan", usd: 226, unpriced: "none" },
      { day: "2026-12-21", provider: "claude", kind: "plan", usd: 50, unpriced: "none" },
    ],
    readProviders: ["claude", "google"],
    partialProviders: [],
    missingProviders: [],
  };
  const overview = billingOverview(
    { ...emptyBillingFile(), mails: [fact({ nextDate: "2027-01-09" })] },
    STATES,
    use,
    TODAY,
  );

  it("counts from the start of the month while the billing date is not known", () => {
    expect(planOf(overview, "google")).toMatchObject({
      periodStart: null,
      periodValueUsd: 138.78,
      periodValueSince: "2026-12-01",
    });
  });

  it("counts from the last payment, and shows nothing for use that was not read", () => {
    expect(planOf(overview, "claude")).toMatchObject({ periodValueUsd: 50, periodValueSince: "2026-12-09" });
    expect(planOf(overview, "chatgpt")).toMatchObject({ periodValueUsd: null, periodValueSince: null });
  });
});

describe("payments from receipts", () => {
  it("counts one payment that arrives in two mails one time, and two equal payments two times", () => {
    const funded = { service: "openai-api", amountUsd: 5, taxUsd: null, plan: null } as const;
    const mails = [
      fact({ ...funded, from: "noreply@tm.openai.com", subject: "Your account has been funded", references: [] }),
      fact({ ...funded, from: "receipts@stripe.com", references: ["INV-1"], taxUsd: 0.41 }),
      fact({ ...funded, from: "receipts@stripe.com", references: ["INV-1", "REC-1"] }),
    ];
    expect(view({ mails }).payments.map(({ amountUsd, taxUsd }) => [amountUsd, taxUsd])).toEqual([[5, 0.41]]);
    const twice = [...mails, fact({ ...funded, from: "receipts@stripe.com", references: ["INV-2"] })];
    expect(view({ mails: twice }).totals.allUsd).toBe(10);
    const plain = { ...funded, from: "noreply@tm.openai.com", references: [] };
    const topUps = [fact({ ...plain, subject: "Funded" }), fact({ ...plain, subject: "Funded" })];
    expect(view({ mails: topUps }).totals.allUsd).toBe(10);
  });

  it("shows the receipt in place of the payment that the owner typed or pasted", () => {
    const mails = [fact({ amountUsd: 99.14 })];
    const payments = [own({ amountUsd: 100, date: "2026-12-08" }), own({ amountUsd: 30 })];
    expect(view({ mails, payments }).totals.allUsd).toBe(129.14);
    expect(view({ mails, payments: [own({ amountUsd: 99.14, source: "pasted" })] }).totals.allUsd).toBe(99.14);
    expect(view({ mails, payments: [own({ amountUsd: 99.14, separate: true })] }).totals.allUsd).toBe(198.28);
  });

  it("keeps the edits and removals of the owner for all copies of a mail", () => {
    const mails = [fact({ references: ["A"] }), fact({ references: ["A"] })];
    const [first = "", second = ""] = mails.map((mail) => mail.id);
    expect(receiptPayments({ mails, mailEdits: {} })).toHaveLength(1);
    const removed = { [first]: { kind: "removed" }, [second]: { kind: "removed" } } as const;
    expect(view({ mails, mailEdits: removed }).payments).toEqual([]);
    const edit = { kind: "payment", service: "claude", date: "2026-12-10", amountUsd: 50, note: "mine" } as const;
    const edited = view({ mails, mailEdits: { [first]: edit, [second]: { kind: "removed" } } });
    expect(edited.payments).toMatchObject([{ amountUsd: 50, date: "2026-12-10", note: "mine", source: "typed" }]);
  });

  it("keeps an edit or a removal when a copy of the mail arrives later", () => {
    const mails = [fact({ references: ["A"] }), fact({ references: ["A"], accountId: "two" })];
    const [first = "", second = ""] = mails.map((mail) => mail.id);
    const edit = { kind: "payment", service: "claude", date: "2026-12-10", amountUsd: 50, note: "" } as const;
    for (const id of [first, second]) {
      expect(view({ mails, mailEdits: { [id]: { kind: "removed" } } }).payments).toEqual([]);
      expect(view({ mails, mailEdits: { [id]: edit } }).payments).toMatchObject([{ amountUsd: 50 }]);
    }
    const unclear = fact({ kind: "problem", problem: "unproven", amountUsd: 50, references: ["B"] });
    const real = fact({ amountUsd: 50, date: "2026-12-10", references: ["B"] });
    expect(view({ mails: [unclear, real], mailEdits: { [unclear.id]: edit } }).totals.allUsd).toBe(50);
  });

  it("counts a notice that two mailboxes got one time", () => {
    const funded: Partial<MailFact> = {
      service: "openai-api",
      amountUsd: 15,
      taxUsd: null,
      references: [],
      subject: "Funded",
    };
    expect(view({ mails: [fact(funded), fact({ ...funded, accountId: "two" })] }).totals.allUsd).toBe(15);
  });

  it("joins an API credit notice without tax and its receipt with tax", () => {
    const notice: Partial<MailFact> = {
      service: "openai-api",
      amountUsd: 15,
      taxUsd: null,
      references: [],
      subject: "Funded",
    };
    const receipt = { service: "openai-api", amountUsd: 16.24, taxUsd: 1.24 } as const;
    for (const mails of [
      [fact(notice), fact(receipt)],
      [fact(receipt), fact(notice)],
    ])
      expect(view({ mails }).payments).toMatchObject([{ amountUsd: 16.24, taxUsd: 1.24 }]);
    const two = [fact({ ...notice, amountUsd: 10 }), fact(receipt)];
    expect(view({ mails: two }).totals.allUsd).toBe(26.24);
  });

  it("covers an older payment under Other when the exact receipt arrives", () => {
    const mails = [fact({ service: "claude-api", amountUsd: 27.06 })];
    expect(view({ mails, payments: [own({ service: "other", amountUsd: 27.06 })] }).totals.allUsd).toBe(27.06);
    expect(view({ mails, payments: [own({ service: "other", amountUsd: 27 })] }).totals.allUsd).toBe(54.06);
    const both = [own({ service: "other", amountUsd: 27.06 }), own({ service: "claude-api", amountUsd: 27.06 })];
    expect(view({ mails, payments: both }).payments.map((payment) => payment.service)).toEqual(["claude-api", "other"]);
  });

  it("shows no amount for a month or year that the receipts were not read for", () => {
    const mails = [fact({ date: "2026-12-09" })];
    const mail: BillingStates["mail"] = {
      state: "failed",
      accounts: ["a@b.c"],
      inboxOnly: false,
      missed: false,
      readAt: "2026-12-22T20:00:00.000Z",
    };
    const next = view({ mails }, { mail }, "2027-01-05");
    expect(next.totals).toMatchObject({ monthUsd: null, yearUsd: null, allUsd: 108.25 });
    expect(next.months[0]).toMatchObject({ month: "2027-01", paidUsd: null });
    const read = view({ mails }, { mail: { ...mail, readAt: "2027-01-02T20:00:00.000Z" } }, "2027-01-05");
    expect(read.totals).toMatchObject({ monthUsd: 0, yearUsd: 0 });
    const inbox = view({ mails }, { mail: { ...mail, state: "ready", inboxOnly: true } });
    expect(inbox.totals).toMatchObject({ monthUsd: 108.25, allUsd: 108.25 });
    expect(inbox.months.map((month) => month.paidUsd).slice(0, 2)).not.toContain(0);
    const missed = view({ mails: [] }, { mail: { ...mail, state: "ready", missed: true } });
    expect(missed.totals).toMatchObject({ monthUsd: null, yearUsd: null });
    expect(missed.receipts).toMatchObject({ missed: true });
    expect(inbox.receipts).toMatchObject({ inboxOnly: true, readAt: mail.readAt });
    const none = view(
      {},
      { mail: { state: "not-set-up", accounts: [], inboxOnly: false, missed: false, readAt: null } },
    );
    expect(none.totals).toMatchObject({ monthUsd: null, yearUsd: null, allUsd: null });
    expect(none.credits.map((credit) => credit.boughtUsd)).toEqual([null, null, null]);
  });

  it("adds month, year and total from real payments only, with refunds", () => {
    const mails = [
      fact({ date: "2026-12-09" }),
      fact({ date: "2026-11-09" }),
      fact({ date: "2025-11-09", amountUsd: 21.65 }),
      fact({ date: "2026-12-10", kind: "refund", amountUsd: -8.25, plan: null }),
    ];
    const overview = view({
      mails,
      readings: { claude: { readAt: "2026-12-22T00:00:00Z", name: "Pro", dates: null } },
    });
    expect(overview.totals).toMatchObject({ monthUsd: 100, yearUsd: 208.25, allUsd: 229.9, since: "2025-11-09" });
    expect(overview.months[0]).toMatchObject({ month: "2026-12", paidUsd: 100 });
    expect(overview.months.at(-1)).toMatchObject({ month: "2025-11", paidUsd: 21.65 });
    expect(view({}).totals).toMatchObject({ allUsd: 0, since: null, creditLeftUsd: null });
  });

  it("lists mails to check until the owner answers or the real receipt is there", () => {
    const problem = fact({ kind: "problem", problem: "service", amountUsd: 5, service: "gemini-api" });
    expect(view({ mails: [problem] })).toMatchObject({
      totals: { allUsd: 0 },
      receipts: { unread: [{ amountUsd: 5 }] },
    });
    const edit = { kind: "payment", service: "colab", date: "2026-12-09", amountUsd: 5, note: "" } as const;
    const answered = view({ mails: [problem], mailEdits: { [problem.id]: edit } });
    expect(answered).toMatchObject({ totals: { allUsd: 5 }, receipts: { unread: [] } });
    expect(view({ mails: [problem], mailEdits: { [problem.id]: { kind: "removed" } } }).receipts.unread).toEqual([]);
    const real = fact({ amountUsd: 5, service: "gemini-api", references: problem.references });
    expect(view({ mails: [problem, real] })).toMatchObject({ totals: { allUsd: 5 }, receipts: { unread: [] } });
    const other = view({ mails: [problem, fact({ amountUsd: 5, service: "gemini-api" })] });
    expect(other.receipts.unread).toHaveLength(1);
  });

  it("counts one purchase that two senders or two texts tell about", () => {
    const net = fact({ service: "chatgpt", amountUsd: 20, taxUsd: null, references: [], from: "noreply@openai.com" });
    const gross = fact({ service: "chatgpt", amountUsd: 21.65, taxUsd: 1.65, from: "invoice@stripe.com" });
    expect(view({ mails: [net, gross] }).totals.allUsd).toBe(21.65);
    const google = { service: "google", amountUsd: 19.99, taxUsd: null } as const;
    const shop = fact({ ...google, from: "googleplay-noreply@google.com" });
    expect(view({ mails: [shop, fact({ ...google, from: "payments@google.com" })] }).totals.allUsd).toBe(19.99);
    expect(view({ mails: [shop, fact({ ...google, from: shop.from })] }).totals.allUsd).toBe(39.98);
  });

  it("counts two equal refunds of one receipt on different days", () => {
    const refund: Partial<MailFact> = { kind: "refund", amountUsd: -5, taxUsd: null, references: ["R-1"] };
    const mails = [fact({ ...refund, date: "2026-12-10" }), fact({ ...refund, date: "2026-12-15" })];
    expect(view({ mails }).totals.allUsd).toBe(-10);
    const copies = [fact({ ...refund, date: "2026-12-10" }), fact({ ...refund, date: "2026-12-11" })];
    expect(view({ mails: copies }).totals.allUsd).toBe(-5);
    const paid = fact({ amountUsd: 21.65, references: ["R-1"], date: "2026-12-09" });
    const whole = { ...refund, amountUsd: -21.65 };
    const sent = fact({ ...whole, date: "2026-12-10" });
    const done = fact({ ...whole, date: "2026-12-15", subject: "Your refund has been completed" });
    expect(view({ mails: [paid, sent, done] }).totals.allUsd).toBe(0);
    expect(view({ mails: [paid, sent, fact({ ...whole, date: "2026-12-15" })] }).totals.allUsd).toBe(0);
    expect(view({ mails: [paid, ...mails] }).totals.allUsd).toBe(11.65);
  });

  it("covers a typed API purchase only when the tax explains the difference", () => {
    const receipt = fact({ service: "claude-api", amountUsd: 19.49, taxUsd: 1.49 });
    const total = (amountUsd: number, mail = receipt) =>
      view({ mails: [mail], payments: [own({ service: "claude-api", amountUsd })] }).totals.allUsd;
    expect(total(18)).toBe(19.49);
    expect(total(15)).toBe(34.49);
    expect(total(18, { ...receipt, taxUsd: null })).toBe(19.49);
  });
});

describe("plans", () => {
  it("shows what was paid, and the regular price only from a receipt for a whole period", () => {
    const upgrade = fact({
      service: "google",
      plan: "AI Ultra 5x",
      amountUsd: 99.14,
      date: "2026-12-08",
      nextDate: "2027-01-08",
      full: false,
    });
    expect(planOf(view({ mails: [upgrade] }), "google")).toMatchObject({
      name: "AI Ultra 5x",
      nameSource: "receipt",
      priceUsd: null,
      lastPaidUsd: 99.14,
      nextDate: "2027-01-08",
      dateSource: "receipt",
      renews: true,
    });
    const whole = { ...upgrade, full: true };
    expect(planOf(view({ mails: [whole] }), "google")).toMatchObject({ priceUsd: 99.14 });
  });

  it("does not take the payment of an upgrade inside a paid month as the monthly price", () => {
    const google = { service: "google", from: "googleplay-noreply@google.com" } as const;
    const mails = [
      fact({ ...google, date: "2026-12-01", plan: "AI Pro", amountUsd: 21.65, nextDate: "2027-01-01" }),
      fact({ ...google, date: "2026-12-10", plan: "AI Max 5x", amountUsd: 99.14 }),
    ];
    const upgraded = view({ mails });
    expect(planOf(upgraded, "google")).toMatchObject({ name: "AI Max 5x", priceUsd: null, lastPaidUsd: 99.14 });
    expect(upgraded.totals.yearUsd).toBe(120.79);
    expect(upgraded.warnings).toMatchObject([
      { change: "plan", from: "AI Pro", to: "AI Max 5x" },
      { change: "started", to: "AI Pro" },
    ]);
    const renewal = fact({ ...google, date: "2027-01-10", plan: "AI Max 5x", amountUsd: 108.25 });
    const renewed = view({ mails: [...mails, renewal] }, {}, "2027-01-11");
    expect(planOf(renewed, "google")).toMatchObject({ priceUsd: 108.25 });
    expect(renewed.warnings.some((warning) => warning.kind === "changed" && warning.change === "price")).toBe(false);
  });

  it("invents nothing when nothing is known", () => {
    const overview = view(
      {},
      { mail: { state: "not-set-up", accounts: [], inboxOnly: false, missed: false, readAt: null } },
    );
    for (const plan of overview.plans)
      expect(plan).toMatchObject({ name: null, priceUsd: null, lastPaidUsd: null, nextDate: null, dateSource: null });
    expect(overview.payments).toEqual([]);
    expect(overview.warnings).toEqual([]);
  });

  it("keeps the exact dates that 0.86 saved, until a newer receipt", () => {
    const dates = { readOn: TODAY, start: "2026-12-16", next: "2027-01-16", renews: false };
    const readings = { chatgpt: { readAt: `${TODAY}T10:00:00Z`, name: "Pro 5x", dates } };
    expect(planOf(view({ readings }), "chatgpt")).toMatchObject({
      nextDate: "2027-01-16",
      dateSource: "provider",
      dateReadOn: TODAY,
      renews: false,
    });
    const mails = [fact({ service: "chatgpt", plan: "Pro", date: "2027-01-16", nextDate: "2027-02-16" })];
    expect(planOf(view({ readings, mails }, {}, "2027-01-20"), "chatgpt")).toMatchObject({
      name: "Pro 5x",
      nextDate: "2027-02-16",
      dateSource: "receipt",
      renews: true,
    });
  });

  it("follows a cancel, a restart and the end of the plan", () => {
    const paid = fact({ nextDate: "2026-12-28", date: "2026-11-28" });
    const cancel = fact({ kind: "cancelled", amountUsd: null, date: "2026-12-20", nextDate: null });
    const cancelled = view({ mails: [paid, cancel] });
    expect(planOf(cancelled, "claude")).toMatchObject({ renews: false, nextDate: "2026-12-28" });
    expect(cancelled.warnings.map((warning) => warning.kind)).toEqual(["ends-soon", "changed", "changed"]);
    const resumed = fact({ kind: "resumed", amountUsd: null, date: "2026-12-21", nextDate: null });
    expect(planOf(view({ mails: [paid, cancel, resumed] }), "claude")).toMatchObject({ renews: true });
    const again = fact({ date: "2026-12-21", nextDate: "2027-01-21" });
    expect(planOf(view({ mails: [paid, cancel, again] }), "claude")).toMatchObject({
      renews: true,
      nextDate: "2027-01-21",
    });
  });

  it("notices a switch, an upgrade and a new price", () => {
    const mails = [
      fact({ plan: "Pro", amountUsd: 21.65, date: "2026-11-01", nextDate: "2026-12-01" }),
      fact({ plan: "Pro", amountUsd: 23.82, date: "2026-12-01", nextDate: "2027-01-01" }),
      fact({ plan: "Max 5x", amountUsd: 71.5, date: "2026-12-20", nextDate: "2027-01-01", full: false }),
    ];
    const changes = view({ mails }).warnings.filter((warning) => warning.kind === "changed");
    expect(changes).toMatchObject([
      { change: "plan", from: "Pro", to: "Max 5x", date: "2026-12-20" },
      { change: "price", from: "$21.65", to: "$23.82", date: "2026-12-01" },
    ]);
    const seen = {
      kind: "changed",
      provider: "claude",
      date: TODAY,
      change: "plan",
      from: "Pro",
      to: "Max 5x",
    } as const;
    expect(view({ mails, changes: [seen] }).warnings.filter((warning) => warning.kind === "changed")).toHaveLength(2);
    expect(view({ changes: [seen] }).warnings).toEqual([seen]);
  });

  it("warns seven days before a renewal, and when a receipt does not arrive", () => {
    const paid = fact({ date: "2026-11-29", nextDate: "2026-12-29" });
    expect(view({ mails: [paid] }).warnings[0]).toEqual({
      kind: "renews-soon",
      provider: "claude",
      date: "2026-12-29",
      amountUsd: 108.25,
    });
    expect(view({ mails: [paid] }, {}, "2026-12-21").warnings.map((warning) => warning.kind)).toEqual(["changed"]);
    const late = view({ mails: [paid] }, {}, "2027-01-03");
    expect(late.warnings).toEqual([{ kind: "no-receipt", provider: "claude", date: "2026-12-29" }]);
    expect(
      view(
        { mails: [paid] },
        { mail: { state: "failed", accounts: [], inboxOnly: false, missed: false, readAt: null } },
        "2027-01-03",
      ).warnings,
    ).toEqual([]);
  });

  it("uses the plan of the owner until the account or a newer receipt says something else", () => {
    const choice = { name: "AI Max 5x", priceUsd: 99.14, nextDate: "2027-01-08", interval: "month" } as const;
    const choices = { google: { ...choice, forPlan: null, savedOn: "2026-12-10" } };
    expect(planOf(view({ choices }), "google")).toMatchObject({
      name: "AI Max 5x",
      nameSource: "user",
      priceUsd: 99.14,
      nextDate: "2027-01-08",
      dateSource: "user",
    });
    const mails = [
      fact({ service: "google", plan: "AI Pro", amountUsd: 21.65, date: "2026-12-20", nextDate: "2027-01-20" }),
    ];
    expect(planOf(view({ choices, mails }), "google")).toMatchObject({
      name: "AI Pro",
      nameSource: "receipt",
      priceUsd: 21.65,
      nextDate: "2027-01-20",
    });
    expect(planOf(view({ choices }, {}, "2027-02-20"), "google")).toMatchObject({ nextDate: null, dateSource: null });
  });

  it("keeps the choice of the owner when the account is read for the first time", () => {
    const choice = { name: "Max 20x", priceUsd: 216.5, nextDate: null, interval: "month" } as const;
    const choices = { claude: { ...choice, forPlan: null, savedOn: "2026-12-10" } };
    const readings = { claude: { readAt: `${TODAY}T10:00:00Z`, name: "Max 5x", dates: null } };
    expect(planOf(view({ choices, readings }), "claude")).toMatchObject({ name: "Max 20x", nameSource: "user" });
  });

  it("takes the price before an applied balance and the date from the receipt that has one", () => {
    const paid = fact({ amountUsd: 88.25, priceUsd: 108.25, nextDate: "2027-01-09" });
    const later = fact({ date: "2026-12-15", plan: "Max 5x", interval: null, full: false, nextDate: null });
    expect(planOf(view({ mails: [paid, later] }), "claude")).toMatchObject({
      priceUsd: 108.25,
      nextDate: "2027-01-09",
      dateSource: "receipt",
    });
    expect(view({ mails: [paid] }).totals.allUsd).toBe(88.25);
  });

  it("shows a free plan with no price to pay and no date", () => {
    const readings = { claude: { readAt: `${TODAY}T10:00:00Z`, name: "Free", dates: null } };
    const mails = [fact({ date: "2026-10-09", nextDate: "2026-11-09" })];
    const overview = view({ readings, mails });
    expect(planOf(overview, "claude")).toMatchObject({ name: "Free", priceUsd: 0, nextDate: null, renews: false });
    expect(overview.warnings).toEqual([]);
  });
});

describe("plan notices and names", () => {
  const PRO = { plan: "Pro", amountUsd: 21.65, date: "2026-12-09", nextDate: "2027-01-09" } as const;
  const MAX = { plan: "Max 5x", date: "2026-12-15", nextDate: "2027-01-15" } as const;

  it.each([
    ["after", "2026-12-15T20:01:00.000Z"],
    ["before", "2026-12-15T19:59:00.000Z"],
  ])("keeps the new plan when the cancel of the old one comes %s its receipt", (_name, at) => {
    const cancel = fact({ kind: "cancelled", amountUsd: null, plan: "Pro", date: "2026-12-15", at });
    const overview = view({ mails: [fact(PRO), fact(MAX), cancel] });
    expect(planOf(overview, "claude")).toMatchObject({ name: "Max 5x", renews: true, nextDate: "2027-01-15" });
    expect(overview.warnings).toMatchObject([{ change: "plan", to: "Max 5x" }, { change: "started" }]);
    const real = fact({ ...cancel, id: "real", plan: "Max" });
    expect(planOf(view({ mails: [fact(PRO), fact(MAX), real] }), "claude")?.renews).toBe(at < "2026-12-15T20:00");
  });

  it("believes a cancel that ends with the paid period", () => {
    const cancel = fact({
      kind: "cancelled",
      amountUsd: null,
      plan: "Pro",
      date: "2026-12-20",
      nextDate: MAX.nextDate,
    });
    expect(planOf(view({ mails: [fact(MAX), cancel] }), "claude")).toMatchObject({ renews: false });
  });

  it("keeps an upgrade when the old plan ends on the same day", () => {
    const pro = fact({ plan: "Pro", amountUsd: 21.65, date: "2026-12-09", nextDate: "2027-01-09" });
    const max = fact({ ...MAX, date: "2026-12-20", nextDate: "2027-01-09", full: false });
    const cancel = fact({
      kind: "cancelled",
      amountUsd: null,
      plan: "Pro",
      date: "2026-12-20",
      nextDate: "2027-01-09",
    });
    const overview = view({ mails: [pro, max, cancel] });
    expect(planOf(overview, "claude")).toMatchObject({ name: "Max 5x", renews: true });
    expect(overview.warnings.filter((warning) => warning.kind === "ends-soon")).toEqual([]);
  });

  it("takes the plan of a new receipt before an old name of the account", () => {
    const reading = { readAt: `${TODAY}T18:00:00.000Z`, name: "Pro", dates: null };
    const named = (nameSince: string | null, today = TODAY) =>
      planOf(
        view({ mails: [fact(PRO), fact(MAX)], readings: { claude: { ...reading, nameSince } } }, {}, today),
        "claude",
      )?.name;
    expect(named(null)).toBe("Max 5x");
    expect(named("2026-12-10")).toBe("Max 5x");
    expect(named("2026-12-20")).toBe("Pro");
    expect(named(null, "2027-01-20")).toBe("Pro");
    const old = fact({ service: "google", plan: "AI Pro", amountUsd: 19.99, date: "2026-03-05" });
    const readings = { google: { ...reading, name: "Free" } };
    expect(planOf(view({ mails: [old], readings }), "google")).toMatchObject({ name: "Free", priceUsd: 0 });
  });
});

describe("API credits", () => {
  const bought = (service: MailFact["service"], amountUsd: number, taxUsd: number, date: string) =>
    fact({ service, amountUsd, taxUsd, date, plan: null, full: false });
  const report = (days: Record<string, number>, since = "2026-01-01") => ({
    readAt: `${TODAY}T12:00:00.000Z`,
    since,
    days,
  });

  it("takes the reported use from the credits, without the tax", () => {
    const overview = view({
      mails: [bought("claude-api", 27.06, 2.06, "2026-11-03"), bought("claude-api", 10.83, 0.83, "2026-12-03")],
      reports: { "claude-api": report({ "2026-11-05": 12.345678, "2026-12-05": 3.1 }) },
    });
    expect(creditOf(overview, "claude-api")).toMatchObject({
      boughtUsd: 35,
      usedUsd: 15.45,
      monthUsedUsd: 3.1,
      leftUsd: 19.55,
      leftSource: "calculated",
    });
    expect(overview.totals).toMatchObject({
      allUsd: 37.89,
      creditLeftUsd: 19.55,
      creditMissing: ["openai-api", "gemini-api"],
    });
    expect(overview.months[0]).toMatchObject({ month: "2026-12", paidUsd: 10.83, apiUsedUsd: 3.1 });
  });

  it("does not work out credits from purchases that are not complete", () => {
    const mails = [bought("claude-api", 25, 0, "2025-12-25")];
    const reports = { "claude-api": report({ "2026-12-05": 3 }) };
    expect(creditOf(view({ mails, reports }), "claude-api")).toMatchObject({ usedUsd: 3, leftUsd: null });
    const recent = [bought("claude-api", 25, 0, "2026-11-25")];
    expect(creditOf(view({ mails: recent, reports }), "claude-api")).toMatchObject({ leftUsd: 22 });
    const closed = view(
      { mails: recent, reports },
      { mail: { state: "failed", accounts: [], inboxOnly: false, missed: false, readAt: null } },
    );
    expect(creditOf(closed, "claude-api")).toMatchObject({ leftUsd: null });
    const over = { "claude-api": report({ "2026-12-05": 30 }) };
    expect(creditOf(view({ mails: recent, reports: over }), "claude-api")).toMatchObject({
      usedUsd: 30,
      leftUsd: null,
    });
  });

  it("shows the credit of the last day that the receipts were read", () => {
    const mails = [bought("claude-api", 25, 0, "2026-11-25")];
    const reports = { "claude-api": report({ "2026-12-05": 3, "2026-12-21": 4 }) };
    const mail: BillingStates["mail"] = {
      state: "failed",
      accounts: [],
      inboxOnly: false,
      missed: false,
      readAt: "2026-12-10T20:00:00.000Z",
    };
    expect(creditOf(view({ mails, reports }, { mail }), "claude-api")).toMatchObject({
      usedUsd: 7,
      leftUsd: 22,
      leftReadOn: "2026-12-10",
    });
  });

  it("gives no amount left when a purchase, its tax or a free credit is not clear", () => {
    const paid = bought("claude-api", 27.06, 2.06, "2026-12-03");
    const left = (mails: MailFact[], days: Record<string, number>) =>
      creditOf(view({ mails, reports: { "claude-api": report(days) } }), "claude-api");
    expect(left([paid], { "2026-12-12": 22 })).toMatchObject({ leftUsd: 3 });
    const open = fact({ ...paid, id: "open", kind: "problem", problem: "sender", date: "2026-12-10" });
    const pending = view({ mails: [paid, open], reports: { "claude-api": report({ "2026-12-12": 22 }) } });
    expect(creditOf(pending, "claude-api")).toMatchObject({ leftUsd: null, boughtUsd: 25 });
    expect(pending.warnings).toEqual([]);
    const later = bought("claude-api", 25, 0, "2026-12-15");
    const reports = { "claude-api": { ...report({ "2026-12-05": 20 }), readAt: "2026-12-08T00:00:00.000Z" } };
    const early = view({ mails: [paid, later], reports });
    expect(creditOf(early, "claude-api")).toMatchObject({ leftUsd: 5, boughtUsd: 50 });
    expect(
      view({
        mails: [paid, later],
        reports: { "claude-api": { ...reports["claude-api"], days: { "2026-12-05": 24 } } },
      }).warnings,
    ).toEqual([]);
    expect(creditOf(view({ mails: [later], reports }), "claude-api")).toMatchObject({ leftUsd: null });
    expect(left([paid], { "2026-06-01": 5 })).toMatchObject({ leftUsd: null, usedUsd: 5 });
    expect(left([{ ...paid, taxUsd: null }], {})).toMatchObject({ leftUsd: null, boughtUsd: null, paidUsd: 27.06 });
  });

  it("keeps a typed balance with its date when later facts are not clear", () => {
    const at = "2026-12-10T20:03:00.000Z";
    const typed = (mails: MailFact[], days: Record<string, number>, balance = { usd: 4, dayUsd: 1 }) =>
      view({
        mails,
        reports: { "claude-api": report(days) },
        balances: { "claude-api": { ...balance, on: "2026-12-10", at } },
      });
    const dated = { leftUsd: 4, leftReadOn: "2026-12-10", leftFollowsUse: false };
    const late = { ...bought("claude-api", 27.06, 2.06, "2026-12-10"), at: "2026-12-10T20:05:00.000Z" };
    const unclear = typed([late], { "2026-12-10": 1, "2026-12-11": 3 });
    expect(creditOf(unclear, "claude-api")).toMatchObject(dated);
    expect(unclear.warnings).toEqual([]);
    const noTax = { ...bought("claude-api", 27.06, 0, "2026-12-12"), taxUsd: null };
    expect(creditOf(typed([noTax], { "2026-12-10": 1 }), "claude-api")).toMatchObject(dated);
    expect(creditOf(typed([], { "2026-12-10": 21, "2026-12-11": 3 }), "claude-api")).toMatchObject(dated);
    expect(creditOf(typed([], { "2026-12-10": 1, "2026-12-11": 3 }), "claude-api")).toMatchObject({
      leftUsd: 1,
      leftFollowsUse: true,
    });
  });

  it("takes a refund from the credit without its tax", () => {
    const paid = fact({ service: "claude-api", amountUsd: 27.06, taxUsd: 2.06, plan: null, references: ["R-1"] });
    const refund = { ...paid, kind: "refund", amountUsd: -27.06, taxUsd: null, date: "2026-12-12" } as const;
    const overview = view({ mails: [paid, fact({ ...refund, id: "refund" })] });
    expect(creditOf(overview, "claude-api")).toMatchObject({ boughtUsd: 0 });
    expect(overview.totals.allUsd).toBe(0);
  });

  it("adds a purchase that comes after the balance on the same day", () => {
    const mails = [
      fact({ service: "openai-api", amountUsd: 5, taxUsd: 0, plan: null, at: "2026-12-20T15:00:00.000Z" }),
      fact({ service: "openai-api", amountUsd: 10, taxUsd: 0, plan: null, at: "2026-12-20T23:00:00.000Z" }),
    ].map((mail) => ({ ...mail, date: "2026-12-20" }));
    const balances = { "openai-api": { usd: 6, dayUsd: null, on: "2026-12-20", at: "2026-12-20T21:00:00.000Z" } };
    expect(creditOf(view({ mails, balances }), "openai-api")).toMatchObject({ leftUsd: 16 });
  });

  it("follows a balance that the owner typed", () => {
    const mails = [bought("openai-api", 15, 0, "2026-12-01"), bought("openai-api", 10, 0, "2026-12-21")];
    const balances = {
      "openai-api": { usd: 9, dayUsd: 1, on: "2026-12-20", at: "2026-12-20T21:00:00.000Z" },
      "gemini-api": { usd: 4.5, dayUsd: null, on: "2026-12-20", at: "2026-12-20T21:00:00.000Z" },
    };
    const plain = view({ mails, balances });
    expect(creditOf(plain, "openai-api")).toMatchObject({
      leftUsd: 19,
      usedUsd: 6,
      leftSource: "typed",
      leftFollowsUse: false,
    });
    expect(creditOf(plain, "gemini-api")).toMatchObject({
      report: "no-report",
      boughtUsd: 0,
      usedUsd: null,
      leftUsd: 4.5,
    });
    expect(plain.warnings).toEqual([{ kind: "low-credit", provider: "gemini-api", leftUsd: 4.5 }]);
    const reports = { "openai-api": report({ "2026-12-20": 1, "2026-12-21": 2.5 }) };
    const followed = view({ mails, balances, reports });
    expect(creditOf(followed, "openai-api")).toMatchObject({ leftUsd: 16.5, usedUsd: 3.5, leftFollowsUse: true });
    expect(followed.totals).toMatchObject({ creditLeftUsd: 21, creditMissing: ["claude-api"] });
  });
});

it("counts every payment exactly one time for random receipts, copies and typed payments", () => {
  let state = 7;
  const pick = (from: number, to: number) => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
    return from + (state % (to - from + 1));
  };
  for (let run = 0; run < 400; run += 1) {
    const mails: MailFact[] = [];
    const payments: SavedPayment[] = [];
    let cents = 0;
    let day = "2026-01-05";
    for (let index = 0; index < 12; index += 1) {
      day = new Date(Date.parse(day) + pick(8, 28) * 86_400_000).toISOString().slice(0, 10);
      if (day > TODAY) break;
      const amount = pick(500, 20_000);
      cents += amount;
      const real = { amountUsd: amount / 100, date: day, references: [`R-${run}-${index}`] };
      mails.push(fact(real));
      if (pick(0, 1)) mails.push(fact({ ...real, from: "other@stripe.com" }));
      if (pick(0, 1)) mails.push(fact({ ...real, from: "note@openai.com", subject: "Paid", references: [] }));
      if (pick(0, 1))
        payments.push(own({ amountUsd: amount / 100, date: day, source: pick(0, 1) ? "typed" : "pasted" }));
    }
    const overview = view({ mails, payments });
    expect(Math.round((overview.totals.allUsd ?? 0) * 100), `run ${run}`).toBe(cents);
    const months = overview.months.reduce((sum, month) => sum + Math.round((month.paidUsd ?? 0) * 100), 0);
    expect(months).toBe(cents);
    const dates = overview.payments.map((payment) => payment.date);
    expect(dates.every((date, index) => index === 0 || billingDayDistance(date, dates[index - 1] ?? date) >= 8)).toBe(
      true,
    );
  }
});
