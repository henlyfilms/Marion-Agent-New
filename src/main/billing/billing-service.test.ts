import type { ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BillingOverview, BillingPlanInput } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCauseEffect } from "../../backend/effect-boundary";
import { runBillingCommand } from "./billing-command";
import { mergeColabDays, readClaudePlan, readColabLog, readMachineUse, readModalMonth } from "./billing-readers";
import { BillingService } from "./billing-service";
import { BILLING_FILE, BillingStore, decodeBillingFile } from "./billing-store";

let home: string;
let now: number;
let answer: () => Response;
let modes: string[];
let requests: { url: string; headers: Headers }[];

const claims = {
  "https://api.openai.com/auth": {
    chatgpt_plan_type: "plus",
    chatgpt_subscription_active_start: "2026-11-16T20:00:00Z",
  },
};

function subscription(): Response {
  return Response.json({
    plan_type: "prolite",
    active_start: "2026-12-16T20:00:00Z",
    active_until: "2027-01-16T20:00:00Z",
    billing_period: "monthly",
    billing_currency: "USD",
    will_renew: false,
  });
}

async function command(name: string, script: string): Promise<void> {
  const path = join(home, ".local", "bin", name);
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

const sources = ["claude", "codex"].map((provider) => ({ fingerprint: { provider }, status: "ok" }));

async function open(use: unknown = { buckets: [], sources }) {
  const store = new BillingStore(join(home, BILLING_FILE));
  await Effect.runPromise(store.load());
  const service = new BillingService({
    store,
    home,
    searchPath: async () => ["/usr/bin", "/bin"],
    fetch: async (url, init) => {
      requests.push({ url, headers: new Headers(init.headers) });
      return answer();
    },
    googlePlan: () => null,
    machineUse: async (_since, _until, mode) => {
      modes.push(mode);
      return use;
    },
    now: () => now,
  });
  return { store, service, refresh: () => Effect.runPromise(service.overview(true)) };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "marion-billing-"));
  now = Date.parse("2026-12-22T20:00:00Z");
  answer = () => subscription();
  requests = [];
  modes = [];
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await mkdir(join(home, ".codex"), { recursive: true });
  await mkdir(join(home, ".config", "colab-cli"), { recursive: true });
  await writeFile(
    join(home, ".codex", "auth.json"),
    JSON.stringify({
      tokens: {
        access_token: "secret-access",
        account_id: "account-1",
        id_token: `a.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c`,
      },
    }),
  );
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: {
        organizationType: "claude_max",
        organizationRateLimitTier: "default_claude_max_5x",
        subscriptionCreatedAt: "2026-10-09T20:00:00Z",
      },
    }),
  );
  await writeFile(join(home, ".modal.toml"), "");
  await command(
    "modal",
    `case "$4" in 2026-12) echo 'Warning'; echo '{"metered_cost":"24.36","billed_cost":"3.10"}';; 2026-11) echo '{"metered_cost":"12","billed_cost":"2"}';; *) exit 1;; esac`,
  );
  await writeFile(
    join(home, ".config", "colab-cli", "colab.log"),
    [
      "2026-12-15 10:00:00,000 - DEBUG - Response Body: )]}'",
      '{"currentBalance":200, "consumptionRateHourly":0}',
      "2026-12-15 11:00:00,000 - DEBUG - Response Body: )]}'",
      '{"currentBalance":190.5,"consumptionRateHourly":2.17}',
      "2026-12-15 12:00:00,000 - DEBUG - Response Body: )]}'",
      '{"currentBalance":1190.5,"consumptionRateHourly":0}',
      "",
    ].join("\n"),
  );
});

afterEach(() => rm(home, { recursive: true, force: true }));

describe("billing service", () => {
  it("reads the plans, dates, cloud costs and known periods, and keeps no token", async () => {
    const { refresh } = await open({
      sources,
      buckets: [
        { day: "2026-12-10", provider: "claude", billingKind: "subscription", costUsd: 40 },
        { day: "2026-12-08", provider: "claude", billingKind: "subscription", costUsd: 5 },
        { day: "2026-12-17", provider: "codex", billingKind: "subscription", costUsd: 30 },
        { day: "2026-12-17", provider: "codex", billingKind: "api", costUsd: 2 },
        { day: "2026-11-30", provider: "codex", billingKind: "subscription", costUsd: 900 },
        { day: "2026-12-17", provider: "codex", billingKind: "unknown", costUsd: 7 },
      ],
    });
    const overview = await refresh();
    const [claude, chatgpt, google] = overview.plans;
    expect(claude).toMatchObject({
      name: "Max 5x",
      priceUsd: 100,
      periodStart: "2026-12-09",
      nextDate: "2027-01-09",
      dateSource: "estimated",
      periodValueUsd: 40,
    });
    expect(chatgpt).toMatchObject({
      name: "Pro 5x",
      priceUsd: 100,
      nextDate: "2027-01-16",
      dateSource: "provider",
      renews: false,
      periodValueUsd: 30,
    });
    expect(google).toMatchObject({ state: "signed-out", nextDate: null });
    expect(overview.modal).toMatchObject({ state: "ready", usedUsd: 24.36, billedUsd: 3.1, coveredUsd: 21.26 });
    expect(overview.colab).toMatchObject({ state: "ready", balanceUnits: 1190.5, monthUnits: 9.5 });
    expect(overview.payments.map(({ id, amountUsd, state }) => [id, amountUsd, state])).toEqual([
      ["modal:2026-12", 3.1, "estimated"],
      ["period:chatgpt:2026-12-16", 100, "estimated"],
      ["period:claude:2026-12-09", 100, "estimated"],
      ["modal:2026-11", 2, "confirmed"],
      ["period:chatgpt:2026-11-16", 20, "estimated"],
      ["period:claude:2026-11-09", null, "unknown"],
      ["period:claude:2026-10-09", null, "unknown"],
    ]);
    expect(overview.totals.month).toEqual({ confirmedUsd: 0, estimatedUsd: 203.1, unknownPayments: 0 });
    expect(overview.totals.all).toEqual({ confirmedUsd: 2, estimatedUsd: 223.1, unknownPayments: 2 });
    expect([overview.monthPlanValueUsd, overview.monthApiUseUsd]).toEqual([75, 2]);
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer secret-access");
    expect(await readFile(join(home, BILLING_FILE), "utf8")).not.toMatch(/secret-access|account-1/u);
  });

  it("keeps the last known data when every source fails, and after a restart", async () => {
    const first = await open();
    await first.refresh();
    answer = () => new Response("no", { status: 500 });
    await command("modal", "exit 1");
    await writeFile(join(home, ".claude.json"), "{ broken");
    now += 3_600_000;
    const second = await open();
    const overview = await second.refresh();
    expect(overview.plans.map((plan) => [plan.state, plan.nextDate])).toEqual([
      ["signed-out", "2027-01-09"],
      ["failed", "2027-01-16"],
      ["signed-out", null],
    ]);
    expect(overview.modal).toMatchObject({ state: "failed", usedUsd: 24.36 });
    expect(overview.payments).toHaveLength(7);
  });

  it("replaces an estimate with the payment that the owner confirms, and never counts it twice", async () => {
    const { service, refresh } = await open();
    await refresh();
    const payment = { date: "2026-12-10", amountUsd: 106.25, note: "" };
    const add = () =>
      Effect.runPromise(service.addPayments({ service: "claude", source: "pasted", payments: [payment] }));
    await add();
    const overview = await add();
    expect(overview.payments.filter((entry) => entry.service === "claude" && entry.date >= "2026-12-01")).toEqual([
      { id: expect.any(String), service: "claude", ...payment, state: "confirmed" },
    ]);
    expect(overview.totals.month).toEqual({ confirmedUsd: 106.25, estimatedUsd: 103.1, unknownPayments: 0 });
    const id = overview.payments.find((entry) => entry.amountUsd === 106.25)?.id ?? "";
    const edited = await Effect.runPromise(service.editPayment({ id, service: "claude", ...payment, amountUsd: 0 }));
    expect(edited.totals.month).toEqual({ confirmedUsd: 0, estimatedUsd: 103.1, unknownPayments: 0 });
    const removed = await Effect.runPromise(service.removePayment(id));
    expect(removed.totals.month.estimatedUsd).toBe(203.1);
  });

  it("keeps the plan estimate beside a small extra charge, and tells why an edit is refused", async () => {
    const { service, refresh } = await open();
    await refresh();
    const extra = { date: "2026-12-14", amountUsd: 5, note: "Extra use" };
    const overview = await Effect.runPromise(
      service.addPayments({ service: "claude", source: "typed", payments: [extra] }),
    );
    expect(overview.totals.month).toMatchObject({ confirmedUsd: 5, estimatedUsd: 203.1 });
    await expect(runCauseEffect(service.editPayment({ id: "gone", service: "claude", ...extra }))).rejects.toThrow(
      "no longer in the list",
    );
  });

  it("starts Marion Code for the plan value only when the owner opens the page", async () => {
    const { service } = await open();
    await Effect.runPromise(service.refresh("running"));
    now += 3_600_000;
    await Effect.runPromise(service.overview(true));
    await Effect.runPromise(service.overview(true));
    expect(modes).toEqual(["running", "start"]);
  });

  it("adds two equal payments of one day from one pasted list, but not again", async () => {
    const { service } = await open();
    const payment = { date: "2026-12-01", amountUsd: 9.99, note: "" };
    const add = () =>
      Effect.runPromise(service.addPayments({ service: "colab", source: "pasted", payments: [payment, payment] }));
    await add();
    expect((await add()).totals.all.confirmedUsd).toBe(19.98);
  });

  it("keeps one charge for a month when the plan changes, and starts a new one the next month", async () => {
    const { service, refresh, store } = await open();
    await refresh();
    await Effect.runPromise(
      service.savePlan({
        provider: "claude",
        name: "Max 20x",
        priceUsd: 212.5,
        interval: "month",
        nextDate: "2027-01-12",
      }),
    );
    expect(store.get().periods.filter((period) => period.provider === "claude")).toEqual([
      {
        provider: "claude",
        start: "2026-12-12",
        next: "2027-01-12",
        name: "Max 20x",
        priceUsd: 212.5,
        renews: true,
      },
    ]);
    now = Date.parse("2027-01-13T20:00:00Z");
    const overview = await refresh();
    expect(overview.plans[0]).toMatchObject({ periodStart: "2027-01-12", nextDate: "2027-02-12", dateSource: "user" });
    expect(
      store
        .get()
        .periods.filter((period) => period.provider === "claude")
        .map((period) => period.start),
    ).toEqual(["2026-12-12", "2027-01-12"]);
  });

  it("adds no charge after a plan that does not renew has ended", async () => {
    const { refresh, store } = await open();
    await refresh();
    now = Date.parse("2027-02-20T20:00:00Z");
    answer = () => subscription();
    const overview = await refresh();
    expect(overview.plans[1]).toMatchObject({ nextDate: "2027-01-16", renews: false });
    expect(store.get().periods.filter((period) => period.provider === "chatgpt")).toHaveLength(2);
  });

  it("keeps a copy of a file that it cannot read, and drops only the bad rows of one that it can", async () => {
    await writeFile(join(home, BILLING_FILE), "{ not json");
    await (await open()).refresh();
    expect(await readFile(join(home, `${BILLING_FILE}.unreadable`), "utf8")).toBe("{ not json");
    const good = { id: "a", service: "claude", date: "2026-12-09", amountUsd: 100, note: "", source: "pasted" };
    const decoded = decodeBillingFile({
      version: 1,
      payments: [good, { ...good, date: "2026-02-31" }, { ...good, amountUsd: 1e9 }, null],
    });
    expect(decoded?.payments).toEqual([good]);
  });
});

describe("billing periods", () => {
  const plan = (change: Partial<BillingPlanInput>): BillingPlanInput => ({
    provider: "google",
    name: null,
    priceUsd: null,
    interval: "month",
    nextDate: null,
    ...change,
  });
  const rows = (overview: BillingOverview, service: string) =>
    overview.payments
      .filter((payment) => payment.service === service)
      .map(({ date, amountUsd, state }) => [date, amountUsd, state]);

  it("moves one charge when the owner corrects the billing date", async () => {
    const { service, refresh } = await open();
    await refresh();
    const save = (nextDate: string) => Effect.runPromise(service.savePlan(plan({ name: "AI Pro", nextDate })));
    expect(rows(await save("2027-01-02"), "google")).toEqual([["2026-12-02", 19.99, "estimated"]]);
    expect(rows(await save("2027-01-20"), "google")).toEqual([["2026-12-20", 19.99, "estimated"]]);
    expect(rows(await save("2027-01-02"), "google")).toEqual([["2026-12-02", 19.99, "estimated"]]);
  });

  it("matches pasted payments to the whole period, also on another day of the month", async () => {
    const { service, refresh } = await open();
    await refresh();
    const payments = ["2026-10-20", "2026-11-20", "2026-12-20"].map((date) => ({ date, amountUsd: 106.25, note: "" }));
    const overview = await Effect.runPromise(service.addPayments({ service: "claude", source: "pasted", payments }));
    expect(rows(overview, "claude")).toEqual(payments.map(({ date }) => [date, 106.25, "confirmed"]).toReversed());
  });

  it("uses no monthly price for a yearly plan, and keeps the choice of a year alone", async () => {
    const { service, refresh, store } = await open();
    await refresh();
    const year = await Effect.runPromise(service.savePlan(plan({ provider: "claude", interval: "year" })));
    expect(year.plans[0]).toMatchObject({ interval: "year", priceUsd: null });
    expect(rows(year, "claude")).toEqual([["2026-10-09", null, "unknown"]]);
    const priced = await Effect.runPromise(
      service.savePlan(plan({ provider: "claude", interval: "year", priceUsd: 200, nextDate: "2027-10-09" })),
    );
    expect(rows(priced, "claude")).toEqual([["2026-10-09", 200, "estimated"]]);
    await Effect.runPromise(service.savePlan(plan({ provider: "claude" })));
    expect(store.get().choices.claude).toBeUndefined();
  });

  it("drops the price and date of the owner when the account changes its plan", async () => {
    const { service, refresh } = await open();
    await refresh();
    await Effect.runPromise(service.savePlan(plan({ provider: "claude", priceUsd: 106.25, nextDate: "2027-01-12" })));
    const account = (organizationType: string, organizationRateLimitTier: string) =>
      writeFile(
        join(home, ".claude.json"),
        JSON.stringify({
          oauthAccount: { organizationType, organizationRateLimitTier, subscriptionCreatedAt: "2026-10-09T20:00:00Z" },
        }),
      );
    await account("claude_max", "default_claude_max_20x");
    now += 3_600_000;
    expect((await refresh()).plans[0]).toMatchObject({
      name: "Max 20x",
      priceUsd: 200,
      priceSource: "list",
      choice: null,
    });
    await account("claude_free", "");
    now = Date.parse("2027-03-20T20:00:00Z");
    const free = await refresh();
    expect(free.plans[0]).toMatchObject({ name: "Free", priceUsd: 0, nextDate: null });
    expect(rows(free, "claude").filter(([date]) => String(date) > "2027-01-08")).toEqual([]);
  });

  it("keeps the first charge of a ChatGPT plan that was upgraded during its month", async () => {
    answer = () =>
      Response.json({ plan_type: "plus", active_start: "2026-12-10T20:00:00Z", active_until: "2027-01-10T20:00:00Z" });
    const { refresh } = await open();
    await refresh();
    answer = () =>
      Response.json({
        plan_type: "prolite",
        active_start: "2026-12-20T20:00:00Z",
        active_until: "2027-01-20T20:00:00Z",
      });
    now += 3_600_000;
    expect(rows(await refresh(), "chatgpt")).toEqual([
      ["2026-12-20", 100, "estimated"],
      ["2026-12-10", 20, "estimated"],
      ["2026-11-16", 20, "estimated"],
    ]);
  });

  it("adds the charges of the months in which the app was closed", async () => {
    const { service, refresh } = await open();
    await refresh();
    await Effect.runPromise(service.savePlan(plan({ name: "AI Pro", nextDate: "2027-01-15" })));
    now = Date.parse("2027-03-20T20:00:00Z");
    const later = await refresh();
    expect(rows(later, "google").map(([date]) => date)).toEqual([
      "2027-03-15",
      "2027-02-15",
      "2027-01-15",
      "2026-12-15",
    ]);
    expect(rows(later, "chatgpt").map(([date]) => date)).toEqual(["2026-12-16", "2026-11-16"]);
  });

  it("takes Modal payments off the bill of their month, and never hides the rest", async () => {
    await command(
      "modal",
      `case "$4" in 2026-12) echo '{"metered_cost":"60","billed_cost":"60"}';; 2026-11) echo '{"metered_cost":"50","billed_cost":"50"}';; *) exit 1;; esac`,
    );
    const { service, refresh } = await open();
    await refresh();
    const payments = [
      { date: "2026-12-01", amountUsd: 50, note: "" },
      { date: "2026-12-10", amountUsd: 20, note: "" },
    ];
    const overview = await Effect.runPromise(service.addPayments({ service: "modal", source: "pasted", payments }));
    expect(rows(overview, "modal")).toEqual([
      ["2026-12-22", 40, "estimated"],
      ["2026-12-10", 20, "confirmed"],
      ["2026-12-01", 50, "confirmed"],
    ]);
  });

  it("refuses a payment in the future, counts a refund, and always adds a payment that the owner types", async () => {
    const { service } = await open();
    const add = (date: string, amountUsd: number) =>
      runCauseEffect(
        service.addPayments({ service: "colab", source: "typed", payments: [{ date, amountUsd, note: "" }] }),
      );
    await expect(add("2026-12-30", 9.99)).rejects.toThrow("cannot be in the future");
    await add("2026-12-01", 9.99);
    await add("2026-12-01", 9.99);
    expect((await add("2026-12-02", -9.99)).totals.all.confirmedUsd).toBe(9.99);
    const reopened = await open();
    expect(reopened.service.read().totals.all.confirmedUsd).toBe(9.99);
  });

  it("says at least when a price is not known, names a plan that it could not read, and waits after a longer period", async () => {
    const bucket = { day: "2026-12-17", billingKind: "subscription", records: 3 };
    const { service, refresh } = await open({
      sources: [sources[0], { fingerprint: { provider: "codex" }, status: "ok" }],
      accessRequests: [{ provider: "antigravity" }],
      buckets: [
        { ...bucket, provider: "claude", costUsd: 40, unpricedRecords: 0 },
        { ...bucket, provider: "claude", costUsd: 0, unpricedRecords: 3 },
        { ...bucket, provider: "codex", costUsd: 0, unpricedRecords: 3 },
      ],
    });
    const overview = await refresh();
    expect(overview).toMatchObject({ monthPlanValueUsd: 40, monthValuePartial: true, valueMissing: ["google"] });
    expect(overview.plans.map((entry) => [entry.periodValueUsd, entry.periodValuePartial])).toEqual([
      [40, true],
      [null, false],
      [null, false],
    ]);
    const longer = await Effect.runPromise(
      service.savePlan(plan({ provider: "claude", interval: "year", nextDate: "2027-03-05" })),
    );
    expect(longer.plans[0]?.periodValueUsd).toBeNull();
    expect((await refresh()).plans[0]?.periodValueUsd).toBe(40);
  });

  const readClaude = (organizationType: string, tier: string, subscriptionCreatedAt: string) =>
    writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationType, organizationRateLimitTier: tier, subscriptionCreatedAt } }),
    );
  const paid = (date: string, amountUsd: number) => ({ date, amountUsd, note: "" });

  it("replaces a payment that the owner confirmed with the same payment from the invoice list", async () => {
    const { service, refresh } = await open();
    await refresh();
    const add = (source: "confirmed" | "pasted" | "typed", ...payments: ReturnType<typeof paid>[]) =>
      Effect.runPromise(service.addPayments({ service: "claude", source, payments }));
    await add("confirmed", paid("2026-12-09", 100));
    const list = [paid("2026-12-09", 106.25), paid("2026-11-09", 106.25), paid("2026-12-10", 5)];
    for (let time = 0; time < 2; time += 1)
      expect(rows(await add("pasted", ...list), "claude")).toEqual([
        ["2026-12-10", 5, "confirmed"],
        ["2026-12-09", 106.25, "confirmed"],
        ["2026-11-09", 106.25, "confirmed"],
        ["2026-10-09", null, "unknown"],
      ]);
  });

  it("keeps the estimate beside a small extra payment, but not beside a confirmed one", async () => {
    const { service, refresh } = await open();
    await refresh();
    const add = (source: "confirmed" | "typed", amountUsd: number) =>
      Effect.runPromise(service.addPayments({ service: "claude", source, payments: [paid("2026-12-09", amountUsd)] }));
    expect(rows(await add("typed", 5), "claude").slice(0, 2)).toEqual([
      ["2026-12-09", 5, "confirmed"],
      ["2026-12-09", 100, "estimated"],
    ]);
    expect(rows(await add("confirmed", 3), "claude").slice(0, 3)).toEqual([
      expect.arrayContaining(["2026-12-09", "confirmed"]),
      expect.arrayContaining(["2026-12-09", "confirmed"]),
      ["2026-11-09", null, "unknown"],
    ]);
  });

  it("invents no charge between a cancelled plan and its restart", async () => {
    const { refresh } = await open();
    await refresh();
    await readClaude("claude_free", "", "2026-10-09T20:00:00Z");
    answer = () => Response.json({ plan_type: "free" });
    now = Date.parse("2027-01-25T20:00:00Z");
    await refresh();
    await readClaude("claude_max", "default_claude_max_5x", "2027-04-20T20:00:00Z");
    answer = () =>
      Response.json({ plan_type: "plus", active_start: "2027-04-21T20:00:00Z", active_until: "2027-05-21T20:00:00Z" });
    now = Date.parse("2027-04-25T20:00:00Z");
    const overview = await refresh();
    const dates = (name: string) => rows(overview, name).map(([date]) => date);
    expect(dates("claude")).toEqual(["2027-04-20", "2026-12-09", "2026-11-09", "2026-10-09"]);
    expect(dates("chatgpt")).toEqual(["2027-04-21", "2026-12-16", "2026-11-16"]);
  });

  it("starts again with the date, price and plan of a restart that it did not see", async () => {
    const { service, refresh } = await open();
    await refresh();
    await Effect.runPromise(service.savePlan(plan({ provider: "claude", priceUsd: 106.25, nextDate: "2027-01-12" })));
    now = Date.parse("2027-08-08T20:00:00Z");
    await readClaude("claude_max", "default_claude_max_5x", "2027-06-02T20:00:00Z");
    const overview = await refresh();
    expect(overview.plans[0]).toMatchObject({ nextDate: "2027-09-02", dateSource: "estimated", priceUsd: 106.25 });
    expect(rows(overview, "claude").slice(0, 4)).toEqual([
      ["2027-08-02", 106.25, "estimated"],
      ["2027-07-02", 106.25, "estimated"],
      ["2027-06-02", 106.25, "estimated"],
      ["2026-12-12", 106.25, "estimated"],
    ]);
  });

  it("keeps a typed payment that is not in the pasted list", async () => {
    const { service } = await open();
    const add = (source: "pasted" | "typed", date: string, amountUsd: number, name: "claude" | "modal" = "claude") =>
      Effect.runPromise(service.addPayments({ service: name, source, payments: [paid(date, amountUsd)] }));
    await add("typed", "2026-12-20", 25);
    expect((await add("pasted", "2026-12-09", 20)).totals.all.confirmedUsd).toBe(45);
    await add("typed", "2026-12-01", 50, "modal");
    expect((await add("pasted", "2026-12-02", 53.13, "modal")).totals.all.confirmedUsd).toBe(98.13);
  });

  it("forgets the charge of a wrong plan that the owner corrects on the same day", async () => {
    const { service, refresh } = await open();
    await refresh();
    const save = (change: Partial<BillingPlanInput>) => Effect.runPromise(service.savePlan(plan(change)));
    await save({ name: "AI Pro", nextDate: "2027-01-10" });
    now += 40 * 86_400_000;
    await refresh();
    const before = rows(await refresh(), "google");
    expect(before).toHaveLength(2);
    await save({ name: "AI Pro", interval: "year", priceUsd: 199, nextDate: "2027-06-01" });
    const corrected = await save({ name: "AI Pro", nextDate: "2027-02-10" });
    expect(rows(corrected, "google")).toEqual(before);
  });

  it("replaces a confirmed amount with the real invoice of that day", async () => {
    const { service, refresh } = await open();
    await refresh();
    const add = (source: "confirmed" | "pasted", amountUsd: number) =>
      Effect.runPromise(service.addPayments({ service: "claude", source, payments: [paid("2026-12-09", amountUsd)] }));
    await add("confirmed", 100);
    expect(rows(await add("pasted", 212.5), "claude")[0]).toEqual(["2026-12-09", 212.5, "confirmed"]);
    expect(rows(await add("pasted", 212.5), "claude")[1]?.[0]).toBe("2026-11-09");
  });

  it("keeps the charge of a year when the owner changes to another plan by month", async () => {
    const { service, refresh } = await open();
    await refresh();
    const save = (change: Partial<BillingPlanInput>) => Effect.runPromise(service.savePlan(plan(change)));
    await save({ name: "AI Pro", interval: "year", priceUsd: 199, nextDate: "2027-06-01" });
    now = Date.parse("2027-01-12T20:00:00Z");
    expect(rows(await save({ name: "AI Ultra 5x", nextDate: "2027-02-10" }), "google")).toEqual([
      ["2027-01-10", 100, "estimated"],
      ["2026-06-01", 199, "estimated"],
    ]);
    now = Date.parse("2027-04-12T20:00:00Z");
    expect(rows(await refresh(), "google").map(([, amount]) => amount)).toEqual([100, 100, 100, 100, 199]);
  });

  it("keeps the month that was paid before a ChatGPT plan by year", async () => {
    const chatgpt = (start: string, end: string, period: string) => () =>
      Response.json({ plan_type: "plus", active_start: start, active_until: end, billing_period: period });
    answer = chatgpt("2026-12-10T20:00:00Z", "2027-01-10T20:00:00Z", "monthly");
    const { refresh } = await open();
    await refresh();
    answer = chatgpt("2026-12-20T20:00:00Z", "2027-12-20T20:00:00Z", "yearly");
    now += 3_600_000;
    expect(rows(await refresh(), "chatgpt").map(([date]) => date)).toEqual(["2026-12-20", "2026-12-10", "2026-11-16"]);
  });

  it("refuses a next date that is more than one period away", async () => {
    const { service } = await open();
    const save = (change: Partial<BillingPlanInput>) => runCauseEffect(service.savePlan(plan(change)));
    await expect(save({ nextDate: "2027-03-05" })).rejects.toThrow("too far away");
    await save({ nextDate: "2027-03-05", interval: "year" });
    await save({ nextDate: "2027-01-22" });
    await save({ nextDate: "2026-10-05" });
  });

  it.each([
    ["a late invoice", [paid("2026-12-08", 50)], [["2026-12-22", 10]]],
    ["the bill of the same month", [paid("2026-12-20", 10)], [["2026-11-30", 50]]],
    ["an invoice with tax", [paid("2026-12-01", 53.13)], [["2026-12-22", 10]]],
    ["the last day of the bill", [paid("2026-11-30", 50)], [["2026-12-22", 10]]],
    [
      "a part of the bill",
      [paid("2026-12-02", 20)],
      [
        ["2026-12-22", 10],
        ["2026-11-30", 30],
      ],
    ],
  ] as const)("takes %s off the right Modal month", async (_name, payments, rest) => {
    await command(
      "modal",
      `case "$4" in 2026-12) echo '{"metered_cost":"10","billed_cost":"10"}';; 2026-11) echo '{"metered_cost":"50","billed_cost":"50"}';; *) exit 1;; esac`,
    );
    const { service, refresh } = await open();
    await refresh();
    const overview = await Effect.runPromise(
      service.addPayments({ service: "modal", source: "pasted", payments: [...payments] }),
    );
    const unpaid = overview.payments.filter((payment) => payment.id.startsWith("modal:"));
    expect(unpaid.map(({ date, amountUsd }) => [date, amountUsd])).toEqual(rest);
  });

  it("shows no old use as the use of today, and no known amount for use with no price", async () => {
    const day = { day: "2026-12-17", provider: "claude", records: 3 };
    let use: unknown = {
      sources,
      accessRequests: [],
      buckets: [
        { ...day, billingKind: "subscription", costUsd: 40, unpricedRecords: 0 },
        { ...day, billingKind: "api", costUsd: 0, unpricedRecords: 3 },
      ],
    };
    const store = new BillingStore(join(home, BILLING_FILE));
    await Effect.runPromise(store.load());
    const service = new BillingService({
      store,
      home,
      searchPath: async () => [],
      fetch: async () => answer(),
      googlePlan: () => null,
      machineUse: async () => {
        if (use === null) throw new Error("No answer.");
        return use;
      },
      now: () => now,
    });
    const read = () => Effect.runPromise(service.overview(true));
    expect(await read()).toMatchObject({ monthPlanValueUsd: 40, monthApiUseUsd: null, monthValuePartial: true });
    use = null;
    now += 3_600_000;
    expect(await read()).toMatchObject({ valueState: "failed", monthPlanValueUsd: 40 });
    now += 8 * 86_400_000;
    const later = await read();
    expect(later).toMatchObject({ valueState: "failed", monthPlanValueUsd: null });
    expect(later.plans.map((entry) => entry.periodValueUsd)).toEqual([null, null, null]);
  });

  it("starts no command after the service stops", async () => {
    await command("modal", `echo x >> starts; sleep 0.2; echo '{"metered_cost":"1","billed_cost":"1"}'`);
    const { service, refresh } = await open();
    const reading = refresh();
    await vi.waitFor(() => readFile(join(home, "starts"), "utf8"));
    service.dispose();
    await reading;
    const starts = await readFile(join(home, "starts"), "utf8");
    expect(starts).toBe("x\n");
    expect(service.read().modal.state).toBe("failed");
  });

  it("ends a billing command and its children at the time limit", async () => {
    await command("slow", "sleep 30 & echo $! > child; wait");
    const running = new Set<ChildProcess>();
    await expect(
      runBillingCommand({
        command: join(home, ".local", "bin", "slow"),
        args: [],
        cwd: home,
        env: { PATH: "/usr/bin:/bin" },
        running,
        timeoutMs: 500,
      }),
    ).rejects.toThrow("a timeout");
    const child = Number(await readFile(join(home, "child"), "utf8"));
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
    expect(running.size).toBe(0);
  });
});

describe("billing readers", () => {
  it("reads Colab balances only with a time, and never lowers a saved day", () => {
    const read = readColabLog('{"currentBalance":5,"consumptionRateHourly":0}\nno time');
    expect(read).toEqual({ days: {}, balanceUnits: null, unitsPerHour: null, at: null });
    expect(mergeColabDays({ "2026-12-01": { used: 9, added: 0 } }, { "2026-12-01": { used: 2, added: 4 } })).toEqual({
      "2026-12-01": { used: 9, added: 4 },
    });
  });

  it("refuses Modal answers with no amounts", () => {
    expect(readModalMonth("no json", true)).toBeNull();
    expect(readModalMonth('{"metered_cost":"x","billed_cost":"0"}', true)).toBeNull();
    expect(readModalMonth('{"metered_cost":"1","billed_cost":"0E-8"}', true)?.billedUsd).toBe(0);
  });

  it("names Claude plans and leaves an unknown price empty", () => {
    const plan = (organizationType: string, organizationRateLimitTier: string) =>
      readClaudePlan({ oauthAccount: { organizationType, organizationRateLimitTier } }, "2026-12-22T00:00:00Z");
    expect(plan("claude_max", "default_claude_max_20x")).toMatchObject({ name: "Max 20x", priceUsd: 200 });
    expect(plan("claude_pro", "default_claude_ai")).toMatchObject({ name: "Pro", priceUsd: 20 });
    expect(plan("claude_team", "x")).toMatchObject({ name: "team", priceUsd: null });
    expect(readClaudePlan({}, "2026-12-22T00:00:00Z")).toBeNull();
  });

  it("never shows a value of zero for use that was not read", async () => {
    expect(readMachineUse({}, "2026-12-01")).toBeNull();
    const blocked = await (
      await open({ buckets: [], sources: [], accessRequests: [{ provider: "claude" }] })
    ).refresh();
    expect(blocked).toMatchObject({ valueState: "not-allowed", monthPlanValueUsd: null, monthApiUseUsd: null });
    expect(blocked.plans.map((plan) => plan.periodValueUsd)).toEqual([null, null, null]);
    const failed = await (
      await open({ buckets: [], sources: [{ fingerprint: { provider: "claude" }, status: "failed" }, sources[1]] })
    ).refresh();
    expect(failed.plans.map((plan) => plan.periodValueUsd)).toEqual([null, 0, null]);
  });
});
