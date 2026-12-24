import type { ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BillingKeyProvider, BillingPlanInput } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCauseEffect } from "../../backend/effect-boundary";
import { GmailFailure } from "../../backend/gmail/gmail-failure";
import type { GmailMail, GmailSearch } from "../../backend/gmail/gmail-mail";
import { decodeBillingOverview } from "../../preload/billing-decoding";
import { runBillingCommand } from "./billing-command";
import { BILLING_MAIL_QUERIES } from "./billing-mails";
import {
  mergeColabDays,
  readChatgptPlan,
  readClaudePlan,
  readColabLog,
  readGooglePlan,
  readMachineUse,
  readModalMonth,
} from "./billing-readers";
import { BillingService } from "./billing-service";
import { BILLING_FILE, BillingStore, decodeBillingFile } from "./billing-store";

const CLAUDE_KEY = "sk-ant-admin01-test";
const OPENAI_KEY = "sk-admin-test";

let home: string;
let now: number;
let answer: (url: URL) => Response;
let requests: { url: URL; headers: Headers }[];
let searches: GmailSearch[];
let inbox: Record<string, GmailMail[] | GmailFailure>;
let inboxOnly: boolean;
let isMissing: boolean;
let olderMails: GmailMail[];
let keys: Map<BillingKeyProvider, string>;
let findMails: ((query: string) => GmailMail[]) | null;
let waitFor: Promise<void> | null;
let life: (() => Effect.Effect<unknown, { readonly kind: string }>) | null;
let planTypes: Record<"chatgpt" | "google", string | null>;

async function command(name: string, script: string): Promise<void> {
  const path = join(home, ".local", "bin", name);
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

const sources = ["claude", "codex"].map((provider) => ({ fingerprint: { provider }, status: "ok" }));

function receipt(change: Partial<GmailMail>): GmailMail {
  return {
    accountId: "one",
    account: "one@example.com",
    uid: 1,
    messageId: "<one@example>",
    from: { address: "billing@mail.anthropic.com", name: "Anthropic" },
    subject: "Your receipt from Anthropic, PBC #1000-0001",
    receivedAt: "2026-12-09T20:00:00.000Z",
    verified: true,
    text: "Paid December 9, 2026\nReceipt number 1000-0001\nDec 9, 2026 – Jan 9, 2027\nMax plan - 5x\nQty 1\t$100.00\nSubtotal\t$100.00\nTax\t$8.25\nTotal\t$108.25\nAmount paid\t$108.25",
    ...change,
  };
}

async function open(use: unknown = { buckets: [], sources }) {
  const store = new BillingStore(join(home, BILLING_FILE));
  await Effect.runPromise(store.load());
  const service = new BillingService({
    store,
    home,
    searchPath: async () => ["/usr/bin", "/bin"],
    fetch: async (url, init) => {
      requests.push({ url: new URL(url), headers: new Headers(init.headers) });
      await waitFor;
      return answer(new URL(url));
    },
    accountPlan: (provider) => (planTypes[provider] === null ? null : { planType: planTypes[provider] }),
    mail: {
      accounts: () => Object.keys(inbox).map((id) => ({ id, address: `${id}@example.com`, inboxOnly })),
      search: (input) => {
        searches.push(input);
        if (isMissing) input.onMissed?.(1);
        if (findMails) return Effect.succeed(findMails(input.query));
        const mails = input.query.includes(" before:") ? olderMails : (inbox[input.accountId] ?? []);
        if (mails instanceof GmailFailure) return Effect.fail(mails);
        return Effect.succeed(input.query.startsWith(BILLING_MAIL_QUERIES[0]) ? mails : []);
      },
    },
    life: { isOn: () => life !== null, read: () => (life ? life() : Effect.fail({ kind: "refused" })) },
    keys: {
      get: (provider) => keys.get(provider) ?? null,
      set: async (provider, key) => {
        if (key === null) keys.delete(provider);
        else keys.set(provider, key);
      },
    },
    machineUse: async () => {
      if (use === null) throw new Error("No answer.");
      return use;
    },
    now: () => now,
  });
  const refresh = async () => {
    const overview = await Effect.runPromise(service.overview(true));
    expect(decodeBillingOverview(structuredClone(overview))).toEqual(overview);
    return overview;
  };
  return { store, service, refresh };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "marion-billing-"));
  now = Date.parse("2026-12-22T20:00:00Z");
  answer = () => new Response("no", { status: 500 });
  requests = [];
  searches = [];
  inbox = {};
  inboxOnly = false;
  isMissing = false;
  olderMails = [];
  findMails = null;
  waitFor = null;
  life = null;
  keys = new Map();
  planTypes = { chatgpt: "prolite", google: null };
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await mkdir(join(home, ".config", "colab-cli"), { recursive: true });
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

const claudeCosts = (url: URL) =>
  Response.json({
    data:
      url.searchParams.get("starting_at")?.startsWith("2026-12") === true
        ? [
            { starting_at: "2026-12-05T00:00:00Z", cost: { currency: "USD", amount: "310.500000" } },
            { starting_at: "2026-12-06T00:00:00Z", cost: { currency: "USD", amount: "89.500000" } },
          ]
        : [],
    has_more: false,
    next_page: null,
    data_refreshed_at: "2026-12-22T16:00:00Z",
  });

describe("billing service", () => {
  it("reads nothing until the page asks, and calls no page of a provider", async () => {
    const { service, refresh } = await open();
    expect(service.read().receipts.state).toBe("not-set-up");
    await Effect.runPromise(service.overview(false));
    expect([requests, searches]).toEqual([[], []]);
    await refresh();
    expect([requests, searches]).toEqual([[], []]);
    expect("startBackgroundReads" in service).toBe(false);
  });

  it("reads plans, receipts and cloud costs, and never estimates a payment", async () => {
    inbox = { one: [receipt({})] };
    const { refresh } = await open({
      sources,
      buckets: [
        { day: "2026-12-10", provider: "claude", billingKind: "subscription", costUsd: 40 },
        { day: "2026-12-08", provider: "claude", billingKind: "subscription", costUsd: 5 },
        { day: "2026-12-17", provider: "codex", billingKind: "subscription", costUsd: 30 },
      ],
    });
    const overview = await refresh();
    const [claude, chatgpt, google] = overview.plans;
    expect(claude).toMatchObject({
      name: "Max 5x",
      priceUsd: 108.25,
      nextDate: "2027-01-09",
      dateSource: "receipt",
      periodValueUsd: 40,
    });
    expect(chatgpt).toMatchObject({ name: "Pro 5x", nameSource: "provider", priceUsd: null, nextDate: null });
    expect(google).toMatchObject({ state: "signed-out", name: null, nextDate: null });
    expect(overview.modal).toMatchObject({ state: "ready", usedUsd: 24.36, billedUsd: 3.1, coveredUsd: 21.26 });
    expect(overview.colab).toMatchObject({ state: "ready", balanceUnits: 1190.5, monthUnits: 9.5 });
    expect(overview.payments).toMatchObject([
      { service: "claude", amountUsd: 108.25, taxUsd: 8.25, source: "receipt" },
    ]);
    expect(overview.totals).toMatchObject({ monthUsd: 108.25, yearUsd: 108.25, allUsd: 108.25 });
    expect(overview.receipts).toMatchObject({ state: "ready", accounts: ["one@example.com"], unread: [] });
    expect(overview.monthPlanValueUsd).toBe(75);
  });

  it("keeps the last exact data when every source fails, and after a restart", async () => {
    inbox = { one: [receipt({})] };
    keys.set("claude-api", CLAUDE_KEY);
    answer = claudeCosts;
    await (await open()).refresh();
    inbox = { one: new GmailFailure({ reason: "unreachable", message: "offline" }) };
    answer = () => new Response("no", { status: 500 });
    await command("modal", "exit 1");
    await writeFile(join(home, ".claude.json"), "{ broken");
    planTypes = { chatgpt: null, google: null };
    now += 3_600_000;
    const overview = await (await open()).refresh();
    expect(overview.plans.map((plan) => [plan.state, plan.name])).toEqual([
      ["signed-out", "Max 5x"],
      ["signed-out", "Pro 5x"],
      ["signed-out", null],
    ]);
    expect(overview.modal).toMatchObject({ state: "failed", usedUsd: 24.36 });
    expect(overview.receipts).toMatchObject({ state: "failed", readAt: "2026-12-22T20:00:00.000Z" });
    expect(overview.credits[0]).toMatchObject({ report: "failed", readAt: "2026-12-22T16:00:00.000Z", usedUsd: 4 });
    expect(overview.totals.allUsd).toBe(108.25);
  });

  it("reads each mailbox one time, then only new mail, and shows a refused one", async () => {
    inbox = { one: [receipt({})], two: [receipt({ accountId: "two" })] };
    const { refresh, service } = await open();
    expect((await refresh()).payments).toHaveLength(1);
    expect(searches).toHaveLength(2 * BILLING_MAIL_QUERIES.length);
    expect(searches.some((search) => search.query.includes("after:"))).toBe(false);
    searches = [];
    now += 120_000;
    inbox = {
      one: [
        receipt({
          messageId: "<b>",
          subject: "Your receipt #1000-0002",
          receivedAt: "2026-12-22T20:01:00.000Z",
          text: "Claude Pro\nAmount paid\t$5.00",
        }),
      ],
      two: new GmailFailure({ reason: "refused", message: "no" }),
    };
    const next = await refresh();
    expect(searches.every((search) => / after:\d{10}/u.test(search.query))).toBe(true);
    expect(next.receipts.state).toBe("refused");
    expect(next.totals.allUsd).toBe(113.25);
    inbox = {};
    expect(service.read()).toMatchObject({ receipts: { state: "not-set-up" }, totals: { allUsd: 113.25 } });
  });

  it("asks for the repair when the saved Gmail password cannot be read", async () => {
    inbox = { one: new GmailFailure({ reason: "no-password", message: "no" }) };
    const { refresh } = await open();
    expect((await refresh()).receipts.state).toBe("refused");
  });

  it("reads the full mailbox again after Gmail showed only the Inbox", async () => {
    inbox = { one: [receipt({})] };
    inboxOnly = true;
    const { refresh } = await open();
    const partial = await refresh();
    expect(partial.receipts).toMatchObject({ state: "ready", inboxOnly: true });
    expect(partial.totals.allUsd).toBe(108.25);
    now += 120_000;
    searches = [];
    inboxOnly = false;
    expect((await refresh()).receipts.inboxOnly).toBe(false);
    expect(searches.some((search) => search.query.includes("after:"))).toBe(false);
    now += 120_000;
    searches = [];
    await refresh();
    expect(searches.every((search) => search.query.includes("after:"))).toBe(true);
  });

  it("says when Gmail did not give a mail, and reads the full mailbox again", async () => {
    inbox = { one: [] };
    isMissing = true;
    const { refresh } = await open();
    expect(await refresh()).toMatchObject({
      receipts: { state: "ready", missed: true },
      totals: { monthUsd: null, yearUsd: null },
    });
    now += 120_000;
    searches = [];
    isMissing = false;
    inbox = { one: [receipt({})] };
    expect(await refresh()).toMatchObject({ receipts: { missed: false }, totals: { allUsd: 108.25 } });
    expect(searches.some((search) => search.query.includes("after:"))).toBe(false);
  });

  it("reads a mailbox with more than one page", async () => {
    const mail = { subject: "Sign in", text: "code", receivedAt: "2026-06-01T00:00:00.000Z" };
    inbox = { one: Array.from({ length: 1_000 }, (_, index) => receipt({ ...mail, messageId: `<${index}>` })) };
    olderMails = [receipt({ receivedAt: "2026-05-09T20:00:00.000Z", text: "Claude Pro\nAmount paid\t$21.65" })];
    expect((await (await open()).refresh()).payments).toMatchObject([{ date: "2026-05-09", amountUsd: 21.65 }]);
    expect(searches.filter((search) => / after:\d+ before:\d+$/u.test(search.query))).toHaveLength(1);
  });

  it("reads every mail of a full mailbox when an old import is on the first page", async () => {
    const days = Array.from({ length: 2_500 }, (_, index) => Date.parse("2026-01-01T00:00:00Z") + index * 3_600_000);
    const mails = days.map((at, index) =>
      receipt({
        messageId: `<${index}>`,
        subject: index % 500 === 0 ? `Your receipt #9000-${index}000` : "Sign in",
        receivedAt: new Date(at).toISOString(),
        text: index % 500 === 0 ? "Claude Pro\nAmount paid\t$20.00" : "code",
      }),
    );
    const old = receipt({ messageId: "<old>", subject: "Sign in", text: "", receivedAt: "2012-01-01T00:00:00.000Z" });
    findMails = (query) => {
      const from = Number(/ after:(\d+)/u.exec(query)?.[1] ?? 0) * 1000;
      const to = Number(/ before:(\d+)/u.exec(query)?.[1] ?? 1e12) * 1000;
      const isIn = (mail: GmailMail) => Date.parse(mail.receivedAt) >= from && Date.parse(mail.receivedAt) < to;
      return [old, ...mails.toReversed()].filter(isIn).slice(0, 1_000);
    };
    inbox = { one: [] };
    expect((await (await open()).refresh()).payments).toHaveLength(5);
  });

  it("does not show an account as read before its first read, and reads a new account at once", async () => {
    inbox = { one: [] };
    const { service, refresh } = await open();
    expect(service.read()).toMatchObject({ receipts: { state: "unread" }, totals: { yearUsd: null } });
    expect((await refresh()).totals.yearUsd).toBe(0);
    inbox = { one: [], two: [receipt({ accountId: "two" })] };
    expect(service.read()).toMatchObject({ receipts: { state: "unread", readAt: null }, totals: { yearUsd: null } });
    expect((await refresh()).totals.yearUsd).toBe(108.25);
  });

  it("keeps a good receipt when another account has a forged copy with the same id", async () => {
    inbox = { one: [receipt({})] };
    const { refresh } = await open();
    await refresh();
    inbox = { one: [], two: [receipt({ accountId: "two", verified: false })] };
    expect((await refresh()).payments).toMatchObject([{ amountUsd: 108.25 }]);
    now += 120_000;
    inbox = { one: [], two: [receipt({ accountId: "two", subject: "Hello", text: "" })] };
    expect((await refresh()).payments).toHaveLength(1);
  });

  it("takes a readable copy from another account in place of an unclear one", async () => {
    inbox = { one: [receipt({ verified: false })], two: [receipt({ accountId: "two" })] };
    expect(await (await open()).refresh()).toMatchObject({
      payments: [{ amountUsd: 108.25 }],
      receipts: { unread: [] },
    });
  });

  it("refreshes after the clock goes back", async () => {
    const { refresh } = await open();
    inbox = { one: [] };
    await refresh();
    now -= 86_400_000;
    searches = [];
    await refresh();
    expect(searches).not.toEqual([]);
  });

  it("does not take a missing Claude report as no use", async () => {
    const empty = () => Response.json({ data: [], has_more: false, next_page: null, data_refreshed_at: null });
    answer = empty;
    const { refresh, service } = await open();
    const save = (key: string) => runCauseEffect(service.saveKey({ provider: "claude-api", key }));
    expect((await save(CLAUDE_KEY)).credits[0]).toMatchObject({ report: "no-data", usedUsd: null, readAt: null });
    now += 120_000;
    expect((await refresh()).credits[0]).toMatchObject({ report: "no-data", usedUsd: null });
    answer = claudeCosts;
    now += 120_000;
    expect((await refresh()).credits[0]).toMatchObject({ report: "ready", usedUsd: 4 });
    answer = empty;
    now += 120_000;
    const later = await refresh();
    expect(later.credits[0]).toMatchObject({ usedUsd: 4, readAt: "2026-12-22T16:00:00.000Z" });
    expect((await save("sk-ant-admin01-other")).credits[0]).toMatchObject({ report: "no-data", usedUsd: null });
  });

  it("keeps the state of a new key when the read with the old key ends late", async () => {
    keys.set("openai-api", OPENAI_KEY);
    const { refresh, service } = await open();
    let refuse = () => {};
    answer = () => new Response("no", { status: 401 });
    const held = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    waitFor = held;
    const reading = refresh();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    waitFor = null;
    answer = () => Response.json({ data: [], has_more: false });
    await runCauseEffect(service.saveKey({ provider: "openai-api", key: "sk-admin-new" }));
    answer = () => new Response("no", { status: 401 });
    refuse();
    await reading;
    expect(service.read().credits[1]).toMatchObject({ report: "ready" });
  });

  it("edits, removes and answers receipts, and a new read does not bring them back", async () => {
    const unclear = receipt({
      messageId: "<c>",
      subject: "Your receipt",
      text: "Claude Pro\nThank you for your payment",
    });
    inbox = { one: [receipt({}), unclear] };
    const { refresh, service } = await open();
    const first = await refresh();
    const [payment] = first.payments;
    const [mail] = first.receipts.unread;
    if (!payment || !mail) throw new Error("The receipts are missing.");
    const input = { service: "claude", date: "2026-12-09", amountUsd: 99.14, note: "" } as const;
    expect((await runCauseEffect(service.editPayment({ id: payment.id, ...input }))).totals.allUsd).toBe(99.14);
    const { service: name, ...paid } = input;
    const answered = await runCauseEffect(
      service.addPayments({ service: name, source: "typed", payments: [{ ...paid, amountUsd: 20 }], mailId: mail.id }),
    );
    expect(answered).toMatchObject({ totals: { allUsd: 119.14 }, receipts: { unread: [] } });
    await runCauseEffect(service.removePayment(payment.id));
    now += 120_000;
    expect((await refresh()).totals.allUsd).toBe(20);
    expect((await runCauseEffect(service.ignoreMail(mail.id))).totals.allUsd).toBe(0);
    await expect(runCauseEffect(service.editPayment({ id: "mail:none", ...input }))).rejects.toThrow("no longer");
  });

  it("changes or removes a payment together with the typed one that it covers", async () => {
    const { refresh, service } = await open();
    const payments = [{ date: "2026-12-09", amountUsd: 100, note: "" }];
    await runCauseEffect(service.addPayments({ service: "claude", source: "typed", payments }));
    inbox = { one: [receipt({})] };
    const [payment] = (await refresh()).payments;
    if (!payment) throw new Error("The receipt is missing.");
    const { id } = payment;
    const change = { id, service: "claude", date: "2026-12-01", amountUsd: 40, note: "" } as const;
    expect((await runCauseEffect(service.editPayment(change))).totals.allUsd).toBe(40);
    expect((await runCauseEffect(service.removePayment(id))).payments).toEqual([]);
    const again = await runCauseEffect(service.addPayments({ service: "claude", source: "typed", payments }));
    expect(again.totals.allUsd).toBe(100);
  });

  it("reads the official Claude costs with the key, in spans of 31 days", async () => {
    answer = claudeCosts;
    const { refresh, service } = await open();
    const saved = await runCauseEffect(service.saveKey({ provider: "claude-api", key: CLAUDE_KEY }));
    expect(saved.credits[0]).toMatchObject({ report: "ready", usedUsd: 4, monthUsedUsd: 4 });
    expect(requests.every(({ url }) => url.origin === "https://api.anthropic.com")).toBe(true);
    expect(requests[0]?.headers.get("x-api-key")).toBe(CLAUDE_KEY);
    for (const { url } of requests) {
      const span =
        Date.parse(url.searchParams.get("ending_at") ?? "") - Date.parse(url.searchParams.get("starting_at") ?? "");
      expect(span).toBeLessThanOrEqual(31 * 86_400_000);
    }
    expect(requests[0]?.url.searchParams.get("starting_at")).toBe("2026-01-01T00:00:00Z");
    expect(requests.at(-1)?.url.searchParams.get("ending_at")).toBe("2026-12-23T00:00:00Z");
    requests = [];
    expect((await refresh()).credits[0]).toMatchObject({ usedUsd: 4 });
    expect(requests.length).toBeLessThan(4);
    expect(await readFile(join(home, BILLING_FILE), "utf8")).not.toContain(CLAUDE_KEY);
  });

  it("reads the official OpenAI costs over all pages", async () => {
    const dayAt = Date.parse("2026-12-05T00:00:00Z") / 1000;
    const bucket = (at: number, value: number | string) => ({
      start_time: at,
      results: [{ amount: { value, currency: "usd" } }],
    });
    answer = (url) =>
      url.searchParams.has("page")
        ? Response.json({ data: [bucket(dayAt, 1.25)], has_more: false })
        : Response.json({ data: [bucket(dayAt - 86_400, "0.5")], has_more: true, next_page: "p2" });
    const { service } = await open();
    const overview = await runCauseEffect(service.saveKey({ provider: "openai-api", key: OPENAI_KEY }));
    expect(overview.credits[1]).toMatchObject({ report: "ready", usedUsd: 1.75 });
    expect(requests.map(({ url }) => url.searchParams.get("page"))).toEqual([null, "p2"]);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${OPENAI_KEY}`);
  });

  it("refuses a key that is no Admin key or that the provider refuses, and keeps the old one", async () => {
    const { service, refresh } = await open();
    const save = (key: string | null) => runCauseEffect(service.saveKey({ provider: "claude-api", key }));
    await expect(save("sk-ant-api03-x")).rejects.toThrow("not a Claude Admin key");
    expect(requests).toEqual([]);
    answer = claudeCosts;
    await save(CLAUDE_KEY);
    answer = () => new Response("no", { status: 401 });
    await expect(save("sk-ant-admin01-other")).rejects.toThrow("refused this key");
    expect(keys.get("claude-api")).toBe(CLAUDE_KEY);
    expect((await refresh()).credits[0]).toMatchObject({ report: "refused", usedUsd: 4 });
    expect((await save(null)).credits[0]).toMatchObject({ report: "no-key", usedUsd: 4 });
  });

  it("reads whole days when the provider refuses a range that ends in the future", async () => {
    answer = (url) =>
      url.searchParams.get("ending_at") === "2026-12-23T00:00:00Z"
        ? new Response("no", { status: 400 })
        : claudeCosts(url);
    const { service } = await open();
    const overview = await runCauseEffect(service.saveKey({ provider: "claude-api", key: CLAUDE_KEY }));
    expect(overview.credits[0]).toMatchObject({
      report: "ready",
      usedUsd: 4,
      readAt: "2026-12-22T00:00:00.000Z",
    });
  });

  it("does not claim costs for a time that the provider gave no data for", async () => {
    answer = (url) => {
      const isEarly = (url.searchParams.get("starting_at") ?? "") < "2026-05-01";
      return isEarly
        ? Response.json({ data: [], has_more: false, next_page: null, data_refreshed_at: null })
        : claudeCosts(url);
    };
    const { refresh, service, store } = await open();
    await runCauseEffect(service.saveKey({ provider: "claude-api", key: CLAUDE_KEY }));
    const since = store.get().reports["claude-api"]?.since;
    expect(since).toBe("2026-05-05");
    now += 120_000;
    await refresh();
    expect(store.get().reports["claude-api"]?.since).toBe(since);
  });

  it("takes the new name of the account only from the day that it changes", async () => {
    const { refresh, store } = await open();
    await refresh();
    expect(store.get().readings.chatgpt?.nameSince).toBeNull();
    planTypes.chatgpt = "plus";
    now += 86_400_000;
    await refresh();
    now += 86_400_000;
    await refresh();
    expect(store.get().readings.chatgpt).toMatchObject({ name: "Plus", nameSince: "2026-12-23" });
  });

  it("notices a plan that changes in the account", async () => {
    const { refresh } = await open();
    await refresh();
    planTypes.chatgpt = "plus";
    now += 86_400_000;
    const changed = await refresh();
    expect(changed.plans[1]).toMatchObject({ name: "Plus" });
    expect(changed.warnings).toMatchObject([{ kind: "changed", provider: "chatgpt", from: "Pro 5x", to: "Plus" }]);
    planTypes.chatgpt = "free";
    now += 86_400_000;
    expect((await refresh()).warnings[0]).toMatchObject({ change: "cancelled", from: "Plus" });
  });

  it("saves balances and the bots that can read billing", async () => {
    const { service } = await open();
    const saved = await runCauseEffect(service.saveBalance({ provider: "gemini-api", balanceUsd: 4.2 }));
    expect(saved.credits[2]).toMatchObject({ leftUsd: 4.2, leftReadOn: "2026-12-22" });
    expect(service.isAgentAllowed("bot")).toBe(false);
    expect((await runCauseEffect(service.setAgents(["bot"]))).agentIds).toEqual(["bot"]);
    const reopened = (await open()).service;
    expect(reopened.isAgentAllowed("bot")).toBe(true);
    const cleared = await runCauseEffect(reopened.saveBalance({ provider: "gemini-api", balanceUsd: null }));
    expect(cleared.credits[2]).toMatchObject({ leftUsd: null });
  });

  it("keeps the payments, dates and Colab days that 0.86 saved", () => {
    const decoded = decodeBillingFile({
      version: 1,
      payments: [{ id: "a", service: "claude", date: "2026-12-09", amountUsd: 100, note: "", source: "confirmed" }],
      periods: [{ provider: "claude", start: "2026-11-09", next: "2026-12-09", name: "Pro", priceUsd: 20 }],
      readings: {
        chatgpt: {
          readAt: "2026-12-22T10:00:00Z",
          name: "Pro 5x",
          priceUsd: 100,
          periodStart: "2026-12-16",
          nextDate: "2027-01-16",
          exact: true,
          renews: false,
        },
        claude: { readAt: "2026-12-22T10:00:00Z", name: "Max 5x", firstDate: "2026-07-08", exact: false },
      },
      colab: { days: { "2026-12-15": { used: 9.5, added: 1000 } } },
    });
    expect(decoded?.payments).toMatchObject([{ amountUsd: 100, source: "typed" }]);
    expect(decoded?.readings.chatgpt?.dates).toMatchObject({ next: "2027-01-16", renews: false });
    expect(decoded?.readings.claude).toMatchObject({ name: "Max 5x", dates: null });
    expect(decoded?.colab.days).toEqual({ "2026-12-15": { used: 9.5, added: 1000 } });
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
    expect(decoded?.payments).toEqual([{ ...good, separate: false }]);
  });

  it("refuses a payment in the future, counts a refund, and always adds a payment that the owner types", async () => {
    inbox = { one: [receipt({})] };
    const { service, refresh } = await open();
    await refresh();
    const add = (date: string, amountUsd: number, source: "typed" | "pasted" = "typed") =>
      runCauseEffect(service.addPayments({ service: "claude", source, payments: [{ date, amountUsd, note: "" }] }));
    await expect(add("2026-12-30", 9.99)).rejects.toThrow("cannot be in the future");
    expect((await add("2026-12-09", 108.25, "pasted")).totals.allUsd).toBe(108.25);
    expect((await add("2026-12-09", 108.25)).totals.allUsd).toBe(216.5);
    expect((await add("2026-12-10", -8.25)).totals.allUsd).toBe(208.25);
    expect((await open()).service.read().totals.allUsd).toBe(208.25);
  });

  it("refuses a next date that is more than one period away", async () => {
    const { service } = await open();
    const plan: BillingPlanInput = {
      provider: "google",
      name: null,
      priceUsd: null,
      interval: "month",
      nextDate: null,
    };
    const save = (change: Partial<BillingPlanInput>) => runCauseEffect(service.savePlan({ ...plan, ...change }));
    await expect(save({ nextDate: "2027-03-05" })).rejects.toThrow("too far away");
    await save({ nextDate: "2027-03-05", interval: "year" });
    const saved = await save({ nextDate: "2027-01-22", name: "Google AI max 5x" });
    expect(saved.plans[2]).toMatchObject({ name: "Google AI max 5x", nextDate: "2027-01-22", dateSource: "user" });
    expect((await save({})).plans[2]).toMatchObject({ name: null, choice: null });
  });

  it("shows no old use as the use of today", async () => {
    const day = { day: "2026-12-17", provider: "claude", records: 3, billingKind: "subscription", costUsd: 40 };
    const use: { sources: typeof sources; buckets: (typeof day)[] } | null = { sources, buckets: [day] };
    const { refresh } = await open(use);
    expect(await refresh()).toMatchObject({ monthPlanValueUsd: 40, monthValuePartial: false });
    now += 8 * 86_400_000;
    expect((await open(null)).service.read()).toMatchObject({ monthPlanValueUsd: null, valueState: "unread" });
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

  it("names the plans of each account", () => {
    const plan = (organizationType: string, organizationRateLimitTier: string) =>
      readClaudePlan({ oauthAccount: { organizationType, organizationRateLimitTier } });
    expect(plan("claude_max", "default_claude_max_20x")).toBe("Max 20x");
    expect(plan("claude_pro", "default_claude_ai")).toBe("Pro");
    expect(plan("claude_team", "x")).toBe("team");
    expect(readClaudePlan({})).toBeNull();
    expect(["prolite", "pro", "unknown", null].map(readChatgptPlan)).toEqual(["Pro 5x", "Pro 20x", null, null]);
    expect(["Google AI Ultra", "", null].map(readGooglePlan)).toEqual(["AI Ultra", null, null]);
  });

  it("never shows a value of zero for use that was not read", async () => {
    expect(readMachineUse({}, "2026-12-01")).toBeNull();
    const blocked = await (
      await open({ buckets: [], sources: [], accessRequests: [{ provider: "claude" }] })
    ).refresh();
    expect(blocked).toMatchObject({ valueState: "not-allowed", monthPlanValueUsd: null });
    expect(blocked.plans.map((plan) => plan.periodValueUsd)).toEqual([null, null, null]);
    const failed = await (
      await open({ buckets: [], sources: [{ fingerprint: { provider: "claude" }, status: "failed" }, sources[1]] })
    ).refresh();
    expect(failed.plans.map(({ provider, periodValueUsd }) => [provider, periodValueUsd])).toEqual([
      ["claude", null],
      ["chatgpt", 0],
      ["google", null],
    ]);
  });
});

describe("Marion Life", () => {
  const answer = {
    ok: true,
    version: 1,
    subscriptions: [
      {
        id: "personal:a",
        name: "Claude Max 5x",
        amount_cents: 10_000,
        cycle: "monthly",
        first: "2026-11-09",
        active: true,
      },
    ],
    expenses: [],
  };

  it("reads the payments, keeps them for a failed read, and forgets them when the link goes off", async () => {
    life = () => Effect.succeed(answer);
    const { service, refresh, store } = await open();
    const read = await refresh();
    expect(read.life).toMatchObject({ state: "ready", found: 1 });
    expect(read.totals).toMatchObject({ monthUsd: 100, allUsd: 200 });
    life = () => Effect.fail({ kind: "failed" });
    now += 60_000;
    const failed = await refresh();
    expect(failed.life.state).toBe("failed");
    expect(failed.totals.allUsd).toBe(200);
    const saved = JSON.parse(await readFile(join(home, BILLING_FILE), "utf8"));
    expect(decodeBillingFile(saved)?.life).toEqual(store.get().life);
    life = null;
    expect(service.read().totals.allUsd).toBeNull();
    const off = await refresh();
    expect(off.life).toEqual({ state: "not-set-up", readAt: null, found: 0 });
    expect(store.get().life).toBeNull();
  });

  it.each([
    ["missing-tool", "needs-update"],
    ["refused", "refused"],
    ["uncertain", "failed"],
  ])("shows the %s answer as %s", async (kind, state) => {
    life = () => Effect.fail({ kind });
    const { refresh } = await open();
    expect((await refresh()).life.state).toBe(state);
  });

  it("refuses an answer that is not payments, and an edit of a payment that is not there", async () => {
    life = () => Effect.succeed({ error: "failed" });
    const { refresh, service } = await open();
    expect((await refresh()).life.state).toBe("failed");
    const id = "life:personal:a:2026-12-09";
    const edit = { id, service: "claude", date: "2026-12-09", amountUsd: 5, note: "" } as const;
    await expect(Effect.runPromise(service.editPayment(edit))).rejects.toThrow();
    await expect(Effect.runPromise(service.removePayment(id))).rejects.toThrow();
  });

  it("keeps the edits and removals of Marion Life payments after the next read and a restart", async () => {
    life = () => Effect.succeed(answer);
    const { refresh, service } = await open();
    const [latest, first] = (await refresh()).payments;
    if (!latest || !first) throw new Error("The payments are missing.");
    const edit = { id: latest.id, service: "claude", date: latest.date, amountUsd: 108.25, note: "tax" } as const;
    expect((await Effect.runPromise(service.editPayment(edit))).payments[0]).toMatchObject({
      id: latest.id,
      amountUsd: 108.25,
      source: "typed",
    });
    expect((await Effect.runPromise(service.removePayment(first.id))).totals.allUsd).toBe(108.25);
    now += 60_000;
    expect((await refresh()).totals.allUsd).toBe(108.25);
    const saved = decodeBillingFile(JSON.parse(await readFile(join(home, BILLING_FILE), "utf8")));
    expect(saved?.lifeEdits).toEqual({
      [latest.id]: { kind: "payment", service: "claude", date: latest.date, amountUsd: 108.25, note: "tax" },
      [first.id]: { kind: "removed" },
    });
    await Effect.runPromise(service.removePayment(latest.id));
    expect(service.read().payments).toEqual([]);
  });
});
