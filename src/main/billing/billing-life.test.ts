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
