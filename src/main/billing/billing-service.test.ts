import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../../backend/effect-boundary";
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
    const add = () => Effect.runPromise(service.addPayments({ service: "claude", payments: [payment] }));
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
    const overview = await Effect.runPromise(service.addPayments({ service: "claude", payments: [extra] }));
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
    const add = () => Effect.runPromise(service.addPayments({ service: "colab", payments: [payment, payment] }));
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
      { provider: "claude", start: "2026-12-12", name: "Max 20x", priceUsd: 212.5 },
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
    const overview = await refresh();
    expect(overview.plans[1]).toMatchObject({ nextDate: "2027-01-16", renews: false });
    expect(store.get().periods.filter((period) => period.provider === "chatgpt")).toHaveLength(2);
  });

  it("keeps a copy of a file that it cannot read, and drops only the bad rows of one that it can", async () => {
    await writeFile(join(home, BILLING_FILE), "{ not json");
    await (await open()).refresh();
    expect(await readFile(join(home, `${BILLING_FILE}.unreadable`), "utf8")).toBe("{ not json");
    const good = { id: "a", service: "claude", date: "2026-12-09", amountUsd: 100, note: "" };
    const decoded = decodeBillingFile({
      version: 1,
      payments: [good, { ...good, date: "2026-02-31" }, { ...good, amountUsd: -1 }, null],
    });
    expect(decoded?.payments).toEqual([good]);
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
    expect(readMachineUse({})).toBeNull();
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
