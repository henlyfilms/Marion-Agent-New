import type { BillingOverview } from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { describe, expect, it } from "vitest";
import { type BillingFile, emptyBillingFile, type SavedPayment } from "./billing-store";
import { type BillingStates, billingOverview, type MachineUse } from "./billing-summary";

const TODAY = "2026-12-23";
const STATES: BillingStates = {
  value: "ready",
  plans: { claude: "ready", chatgpt: "ready", google: "ready" },
  reports: { "claude-api": "no-key", "openai-api": "no-key" },
  modal: "ready",
  colab: "ready",
  life: "ready",
  mail: { state: "not-set-up", accounts: [], inboxOnly: false, missed: false, readAt: null },
};

function view(
  subscriptions: DynamicRecord[],
  expenses: DynamicRecord[] = [],
  change: Partial<BillingFile> = {},
  use: MachineUse | null = null,
): BillingOverview {
  const answer = { ok: true, version: 1, subscriptions, expenses };
  const life = { readAt: `${TODAY}T18:00:00.000Z`, answer };
  return billingOverview({ ...emptyBillingFile(), life, ...change }, STATES, use, TODAY);
}

const claude = {
  id: "personal:a",
  name: "Claude",
  service: "claude",
  plan: "Max 5x",
  amount_cents: 10_000,
  cycle: "monthly",
  first: "2026-10-31",
  active: true,
};

function own(change: Partial<SavedPayment>): SavedPayment {
  return {
    id: "own",
    service: "claude",
    date: "2026-11-30",
    amountUsd: 108.25,
    note: "",
    source: "typed",
    separate: false,
    ...change,
  };
}

const rows = (overview: BillingOverview) =>
  overview.payments.map(({ service, date, amountUsd }) => [service, date, amountUsd]);
const planOf = (overview: BillingOverview, provider: string) =>
  overview.plans.find((plan) => plan.provider === provider);

describe("charges from Marion Life", () => {
  it("counts each renewal day through today, also at the end of a month", () => {
    const overview = view([claude]);
    expect(rows(overview)).toEqual([
      ["claude", "2026-11-30", 100],
      ["claude", "2026-10-31", 100],
    ]);
    expect(overview.totals).toMatchObject({ monthUsd: 0, yearUsd: 200, allUsd: 200, since: "2026-10-31" });
    expect(planOf(overview, "claude")).toMatchObject({
      name: "Max 5x",
      nameSource: "life",
      priceUsd: 100,
      interval: "month",
      periodStart: "2026-11-30",
      nextDate: "2026-12-31",
      dateSource: "life",
      renews: true,
    });
  });

  it("uses the price of the day, stops at the cancel day, and counts nothing for a paused one", () => {
    const changes = [{ on: "2026-11-15", fromCents: 2_000, toCents: 10_000 }];
    expect(rows(view([{ ...claude, changes }]))).toEqual([
      ["claude", "2026-11-30", 100],
      ["claude", "2026-10-31", 20],
    ]);
    const cancelled = view([{ ...claude, active: false, cancelled_on: "2026-12-10" }]);
    expect(cancelled.totals.allUsd).toBe(200);
    expect(planOf(cancelled, "claude")).toMatchObject({ nextDate: "2026-12-31", renews: false });
    const paused = view([{ ...claude, active: false }]);
    expect(paused.totals.allUsd).toBe(0);
    expect(planOf(paused, "claude")).toMatchObject({ name: null, priceUsd: null, nextDate: null });
  });

  it.each([
    ["weekly", "2026-12-01", 4],
    ["quarterly", "2026-01-31", 4],
    ["yearly", "2024-02-29", 3],
    ["once", "2026-01-31", 1],
    ["monthly", "2027-01-01", 0],
  ])("counts a %s subscription from %s", (cycle, first, count) => {
    expect(view([{ ...claude, cycle, first }]).payments).toHaveLength(count);
  });

  it("sorts names to a service, and leaves out what is not an AI service", () => {
    const expense = (id: string, name: string) => ({
      id: `expense:${id}`,
      name,
      date: "2026-12-01",
      amount_cents: 500,
    });
    const names = [
      "OpenAI API credits",
      "Anthropic Console",
      "Gemini API",
      "ChatGPT Plus",
      "Google Colab Pro",
      "Modal",
    ];
    const overview = view(
      [],
      [...names, "OpenAI", "Google One 100 GB", "Google One AI Premium", "Modal window repair", "Groceries"].map(
        (name, index) => expense(`${index}`, name),
      ),
    );
    expect(overview.payments.map(({ id, service }) => `${id.split(":")[2]} ${service}`).sort()).toEqual(
      [
        "0 openai-api",
        "1 claude-api",
        "2 gemini-api",
        "3 chatgpt",
        "4 colab",
        "5 modal",
        "6 other",
        "8 google",
        "9 modal",
      ].sort(),
    );
  });
});

describe("one payment in more than one place", () => {
  it("shows the typed, pasted or received payment in place of the renewal", () => {
    expect(rows(view([claude], [], { payments: [own({})] }))).toEqual([
      ["claude", "2026-11-30", 108.25],
      ["claude", "2026-10-31", 100],
    ]);
    expect(view([claude], [], { payments: [own({ date: "2026-11-22" })] }).totals.allUsd).toBe(208.25);
    expect(view([claude], [], { payments: [own({ amountUsd: 15 })] }).totals.allUsd).toBe(215);
  });

  it("counts a subscription and its expense one time, and keeps the exact expense", () => {
    const chatgpt = {
      ...claude,
      id: "personal:b",
      name: "ChatGPT",
      service: "chatgpt",
      plan: "Plus",
      amount_cents: 2_000,
    };
    const expense = { id: "expense:1", name: "OpenAI", date: "2026-11-30", amount_cents: 2_160 };
    expect(rows(view([chatgpt], [expense]))).toEqual([
      ["chatgpt", "2026-11-30", 21.6],
      ["chatgpt", "2026-10-31", 20],
    ]);
  });

  it("counts a subscription in Tracking and Accounting one time, but two accounts two times", () => {
    const business = { ...claude, id: "business:a", service: undefined, name: "Claude Max" };
    expect(view([claude, business]).totals.allUsd).toBe(200);
    expect(view([claude, { ...claude, id: "personal:c" }]).totals.allUsd).toBe(400);
  });
});

describe("plans and API use", () => {
  it("lets the choice of the owner and the plan of the provider win", () => {
    const readings = { claude: { readAt: `${TODAY}T18:00:00.000Z`, name: "Max 20x", dates: null } };
    expect(planOf(view([claude], [], { readings }), "claude")).toMatchObject({
      name: "Max 20x",
      nameSource: "provider",
      priceUsd: null,
      nextDate: "2026-12-31",
    });
    const choice = {
      name: null,
      priceUsd: 99,
      interval: "month",
      nextDate: null,
      forPlan: null,
      savedOn: TODAY,
    } as const;
    expect(planOf(view([claude], [], { choices: { claude: choice } }), "claude")).toMatchObject({
      name: "Max 5x",
      priceUsd: 99,
    });
  });

  it("never shows a yearly price as a monthly price", () => {
    const yearly = { ...claude, cycle: "yearly", amount_cents: 20_000 };
    expect(planOf(view([yearly]), "claude")).toMatchObject({ priceUsd: 200, interval: "year" });
    const quarterly = { ...claude, cycle: "quarterly" };
    expect(planOf(view([quarterly]), "claude")).toMatchObject({ priceUsd: null, nextDate: "2027-01-31" });
  });

  it("shows the API use of this Mac apart from the credits", () => {
    const use: MachineUse = {
      since: "2026-12-01",
      rows: [
        { day: "2026-12-05", provider: "claude", kind: "api", usd: 1.5, unpriced: "none" },
        { day: "2026-12-05", provider: "claude", kind: "plan", usd: 90, unpriced: "none" },
      ],
      readProviders: ["claude"],
      partialProviders: [],
      missingProviders: [],
    };
    const { credits, totals } = view([claude], [], {}, use);
    expect(credits.map(({ localMonthUsd }) => localMonthUsd)).toEqual([1.5, null, null]);
    expect(credits[0]).toMatchObject({ usedUsd: null, leftUsd: null });
    expect(totals.creditLeftUsd).toBeNull();
  });

  it("does not show 0 paid when Marion Life has no AI payments", () => {
    expect(view([]).totals).toMatchObject({ monthUsd: null, allUsd: null });
  });
});

describe("payments that Marion Life does not know", () => {
  const personal = {
    ...claude,
    plan: undefined,
    first: "2026-09-08",
    changes: [{ on: "2026-11-23", kind: "upgrade", fromCents: 2_000, toCents: 10_000 }],
  };
  const business = {
    id: "business:a",
    name: "claude",
    amount_cents: 2_000,
    cycle: "monthly",
    first: "2026-09-10",
    active: true,
  };
  const plus = {
    id: "personal:gpt",
    name: "ChatGPT",
    service: "chatgpt",
    amount_cents: 2_000,
    cycle: "monthly",
    first: "2026-10-15",
    active: true,
  };
  const pro = {
    chatgpt: {
      readAt: `${TODAY}T18:00:00.000Z`,
      name: "Pro 5x",
      dates: { readOn: "2026-12-22", start: "2026-12-16", next: "2027-01-16", renews: false },
    },
  };
  const undated = {
    id: "personal:g",
    name: "Gemini Pro",
    service: "other",
    amount_cents: 500,
    cycle: "monthly",
    active: false,
  };
  const checks = (overview: BillingOverview) =>
    overview.warnings.filter(({ kind }) => kind === "price-check" || kind === "not-counted");

  it("counts one plan in Tracking and Accounting one time after a new price in only one of them", () => {
    expect(rows(view([personal, business]))).toEqual([
      ["claude", "2026-12-08", 100],
      ["claude", "2026-11-08", 20],
      ["claude", "2026-10-08", 20],
      ["claude", "2026-09-08", 20],
    ]);
    const earlier = { ...business, first: "2026-07-10" };
    expect(rows(view([personal, earlier])).slice(-2)).toEqual([
      ["claude", "2026-08-10", 20],
      ["claude", "2026-07-10", 20],
    ]);
    const bill = { id: "expense:c", name: "Claude", date: "2026-12-09", amount_cents: 10_800 };
    expect(view([personal, business], [bill]).totals.monthUsd).toBe(108);
  });

  it("asks for the payment of an upgrade until it is there, and shows no old price for the new plan", () => {
    const before = view([plus], [], { readings: pro });
    expect(checks(before)).toEqual([
      { kind: "price-check", provider: "chatgpt", plan: "Pro 5x", priceUsd: 20, date: "2026-12-16" },
    ]);
    expect(planOf(before, "chatgpt")).toMatchObject({ priceUsd: null, nextDate: "2027-01-16", renews: false });
    const paid = own({ service: "chatgpt", date: "2026-12-16", amountUsd: 100 });
    const after = view([plus], [], { readings: pro, payments: [paid] });
    expect(checks(after)).toEqual([]);
    expect(rows(after)).toEqual([
      ["chatgpt", "2026-12-16", 100],
      ["chatgpt", "2026-11-15", 20],
      ["chatgpt", "2026-10-15", 20],
    ]);
    const extra = own({ service: "chatgpt", date: "2026-12-16", amountUsd: 40 });
    expect(view([plus], [], { readings: pro, payments: [extra] }).totals.monthUsd).toBe(60);
  });

  it("does not bring back the copy of a payment that the owner removed", () => {
    const lifeEdits = { "life:personal:a:2026-12-08": { kind: "removed" } } as const;
    expect(rows(view([personal, business], [], { lifeEdits })).map(([, date]) => date)).toEqual([
      "2026-11-08",
      "2026-10-08",
      "2026-09-08",
    ]);
  });

  it("names an entry without dates until its payment is there", () => {
    expect(checks(view([undated]))).toEqual([
      { kind: "not-counted", provider: "google", name: "Gemini Pro", amountUsd: 5 },
    ]);
    const paid = own({ service: "google", date: "2026-11-02", amountUsd: 5 });
    const after = view([undated], [], { payments: [paid] });
    expect(checks(after)).toEqual([]);
    expect(after.totals.allUsd).toBe(5);
  });

  it("knows the Google plans by their everyday names", () => {
    const named = (name: string) =>
      planOf(view([{ ...undated, name, active: true, first: "2026-12-01" }]), "google")?.name;
    expect(["Gemini Pro", "Google AI Max 5x", "Google AI Ultra (20x)"].map(named)).toEqual([
      "AI Pro",
      "AI Ultra 5x",
      "AI Ultra 20x",
    ]);
  });
});
