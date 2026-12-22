import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { HostAnalytics, HostAnalyticsInput } from "@marion/contracts/ipc";
import type { ProviderVisibilityRow } from "@marion/contracts/provider-visibility";
import { type UsagePanelFigures, type UsagePanelPeriod, usagePanelPeriodDays } from "@marion/contracts/usage-panel";
import { usagePanelReport, usagePanelSince } from "@marion/ui/features/usage/usage-panel-model";
import { usageShownResult } from "@marion/ui/features/usage/usage-visibility";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MarionDatabase } from "../src/backend/marion-database";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".marion-build/usage-panels-e2e");
const DAY_MS = 86_400_000;
const DAYS = 60;
const TIME_ZONE = "UTC";
const RECENT_STEP_MS = 40 * 60 * 1000;
const CODE_SCRIPT = join(ROOT, "marion-code/scripts/usage-panel-figures.ts");

type Billing = "api" | "subscription" | "free" | "unknown";

interface Use {
  name: string;
  provider: string;
  model: string;
  billing: Billing;
  shownAs: Billing;
  cost: number | null;
  tokens: { uncachedInput: number; cachedInput: number; cacheCreation: number; output: number };
}

const USES: Use[] = [
  {
    name: "subscription",
    provider: "claude",
    model: "claude-opus-5-5",
    billing: "subscription",
    shownAs: "subscription",
    cost: 0.8,
    tokens: { uncachedInput: 1_200, cachedInput: 40_000, cacheCreation: 300, output: 800 },
  },
  {
    name: "api",
    provider: "codex",
    model: "gpt-5.5",
    billing: "api",
    shownAs: "api",
    cost: 0.5,
    tokens: { uncachedInput: 2_000, cachedInput: 12_000, cacheCreation: 0, output: 1_500 },
  },
  {
    name: "free",
    provider: "opencode",
    model: "opencode/beam-free",
    billing: "free",
    shownAs: "free",
    cost: 0,
    tokens: { uncachedInput: 900, cachedInput: 3_000, cacheCreation: 0, output: 400 },
  },
  {
    name: "unlabelled pay per use",
    provider: "opencode",
    model: "opencode/zen-coder",
    billing: "unknown",
    shownAs: "api",
    cost: 0.3,
    tokens: { uncachedInput: 700, cachedInput: 2_000, cacheCreation: 100, output: 300 },
  },
  {
    name: "unknown router",
    provider: "opencode",
    model: "acme/coder",
    billing: "unknown",
    shownAs: "unknown",
    cost: 0.2,
    tokens: { uncachedInput: 600, cachedInput: 1_000, cacheCreation: 0, output: 200 },
  },
  {
    name: "unlabelled plan use",
    provider: "codex",
    model: "gpt-6-sol",
    billing: "unknown",
    shownAs: "subscription",
    cost: 0.7,
    tokens: { uncachedInput: 800, cachedInput: 4_000, cacheCreation: 0, output: 500 },
  },
  {
    name: "unpriced and hidden",
    provider: "grok",
    model: "grok-lab-unpriced",
    billing: "api",
    shownAs: "api",
    cost: null,
    tokens: { uncachedInput: 1_100, cachedInput: 5_000, cacheCreation: 0, output: 600 },
  },
];

const HIDDEN: ProviderVisibilityRow[] = [{ id: "grok", off: true }];
const COMPARED_PERIODS: UsagePanelPeriod[] = ["7d", "30d", "90d", "1y"];
const FIGURES: (keyof UsagePanelFigures)[] = [
  "apiSpendUsd",
  "subscriptionValueUsd",
  "processedTokens",
  "cachedTokens",
  "uncachedTokens",
  "outputTokens",
  "freeTokens",
  "unknownTokens",
  "unpricedTokens",
];

interface Seeded {
  day: string;
  at: string;
  use: Use;
  agent: string;
  session: string;
}

interface Report {
  seeded: { days: number; records: number };
  comparisons: { period: string; providers: string; figures: Record<string, { agent: number; code: number }> }[];
  controls: { control: string; from: string; to: string; changed: string[] }[];
  checks: string[];
  passed: boolean;
  error?: string;
}

const report: Report = { seeded: { days: DAYS, records: 0 }, comparisons: [], controls: [], checks: [], passed: false };

function dayOf(offset: number, now: number): string {
  return new Date(now - offset * DAY_MS).toISOString().slice(0, 10);
}

function seed(database: MarionDatabase, now: number): Seeded[] {
  const db = database.connection;
  const insert = db.prepare(
    `INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, recorded_at, billing_mode, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const seeded: Seeded[] = [];
  const put = (id: string, at: string, use: Use, agent: string) => {
    insert.run(
      agent,
      `r-${id}`,
      `s-${id}`,
      `t-${id}`,
      use.provider,
      use.model,
      at,
      JSON.stringify(use.tokens),
      use.cost,
      "list",
      at,
      use.billing,
      null,
    );
    seeded.push({ day: at.slice(0, 10), at, use, agent, session: `s-${id}` });
  };
  db.exec("BEGIN");
  for (let offset = 0; offset < DAYS; offset++) {
    const day = dayOf(offset, now);
    USES.forEach((use, index) => {
      if (offset % (index + 2) === 1) return;
      const agent = offset % 2 === 0 ? "agent-a" : "agent-b";
      put(`${offset}-${index}`, `${day}T${String(10 + index).padStart(2, "0")}:15:00.000Z`, use, agent);
    });
  }
  USES.forEach((use, index) => {
    put(`recent-${index}`, new Date(now - (index + 1) * RECENT_STEP_MS).toISOString(), use, "agent-a");
    put(`old-${index}`, new Date(now - DAY_MS - (index + 1) * RECENT_STEP_MS).toISOString(), use, "agent-b");
  });
  db.exec("COMMIT");
  return seeded;
}

function codeOutput(value: unknown): Record<string, number>[] {
  assert.ok(Array.isArray(value), "Marion Code gave no list of figures");
  return value.map((entry) => {
    assert.ok(typeof entry === "object" && entry !== null, "Marion Code gave a bad entry");
    const figures = Object.fromEntries(Object.entries(entry));
    return Object.fromEntries(
      FIGURES.map((key) => {
        const number = figures[key];
        assert.ok(typeof number === "number", `Marion Code has no ${key}`);
        return [key, number];
      }),
    );
  });
}

interface CodeQuery {
  since: string;
  until: string;
  sinceTime?: string;
  hidden: string[];
}

function codeFigures(rows: Seeded[], queries: CodeQuery[]): Record<string, number>[] {
  const input = JSON.stringify({
    readAt: new Date().toISOString(),
    rows: rows.map((row) => ({
      day: row.day,
      at: row.at,
      provider: row.use.provider,
      model: row.use.model,
      billing: row.use.billing,
      cost: row.use.cost,
      tokens: row.use.tokens,
    })),
    queries,
  });
  const output = execFileSync("bun", [CODE_SCRIPT, input], {
    cwd: join(ROOT, "marion-code/scripts"),
    encoding: "utf8",
  });
  const parsed = codeOutput(JSON.parse(output));
  assert.equal(parsed.length, queries.length, "Marion Code gave no figures");
  return parsed;
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function compare(
  label: string,
  agent: UsagePanelFigures,
  code: Record<string, number> | undefined,
  providers: string,
): void {
  assert.ok(code, `${label}: Marion Code gave no figures`);
  const figures: Record<string, { agent: number; code: number }> = {};
  for (const key of FIGURES) {
    const left = agent[key];
    const right = code[key];
    assert.equal(typeof left, "number", `${label}: ${key} is missing in Marion Agent`);
    const a = round(Number(left));
    const c = round(Number(right));
    figures[key] = { agent: a, code: c };
    assert.equal(a, c, `${label}: ${key} differs. Marion Agent ${a}, Marion Code ${c}`);
  }
  report.comparisons.push({ period: label, providers, figures });
}

function changed(before: UsagePanelFigures, after: UsagePanelFigures): string[] {
  return FIGURES.filter((key) => round(Number(before[key])) !== round(Number(after[key])));
}

function noCostBoxGone(): void {
  const catalog = readFileSync(join(ROOT, "packages/i18n/src/messages/en/usage.ts"), "utf8");
  assert.ok(!catalog.includes("usage.noCost."), "the No cost estimate box text is still in the catalog");
  const panel = readFileSync(join(ROOT, "packages/ui/src/features/usage/AgentUsageReport.tsx"), "utf8");
  assert.ok(!panel.includes("usage.noCost."), "the Marion Agent report still has a No cost estimate box");
  const page = readFileSync(join(ROOT, "marion-code/apps/web/src/components/usage/UsagePage.tsx"), "utf8");
  assert.ok(!page.includes("No cost estimate"), "the Marion Code page still has a No cost estimate box");
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "marion-usage-panels-"));
  const database = new MarionDatabase(join(root, "profile"));
  const now = Date.now();
  try {
    await runCauseEffect(database.initialize());
    const rows = seed(database, now);
    report.seeded.records = rows.length;
    const until = dayOf(0, now);
    const recent = usagePanelSince(now);
    const read = (period: UsagePanelPeriod, agentId?: string): HostAnalytics => {
      const days = usagePanelPeriodDays(period);
      const input: HostAnalyticsInput = {
        startDate: dayOf(period === "24h" ? 1 : days - 1, now),
        endDate: until,
        timeZone: TIME_ZONE,
        ...(period === "24h" ? { since: recent } : {}),
        ...(agentId === undefined ? {} : { agentId }),
      };
      return usageShownResult(database.usage.readHost(input), HIDDEN);
    };
    const agentFigures = (period: UsagePanelPeriod, providers: ReadonlySet<string> | null, agentId?: string) =>
      usagePanelReport({ result: read(period, agentId), providers, period, metric: "cost", now }).figures;

    const thirty = dayOf(29, now);
    const code = codeFigures(rows, [
      ...COMPARED_PERIODS.map((period) => ({
        since: dayOf(usagePanelPeriodDays(period) - 1, now),
        until,
        hidden: [],
      })),
      { since: thirty, until, hidden: ["codex"] },
      { since: dayOf(1, now), until, sinceTime: recent, hidden: [] },
      { since: dayOf(1, now), until, sinceTime: recent, hidden: ["codex"] },
    ]);
    COMPARED_PERIODS.forEach((period, index) => {
      compare(period, agentFigures(period, null), code[index], "all");
    });
    report.checks.push(
      "both panels show the same API spend, subscription value and token figures for 7d, 30d, 90d, 1y",
    );

    const allShown = read("30d");
    const withoutCodex = new Set(
      usagePanelReport({
        result: allShown,
        providers: null,
        period: "30d",
        metric: "cost",
        now,
      }).providerOptions.filter((provider) => provider !== "codex"),
    );
    compare("30d", agentFigures("30d", withoutCodex), code[COMPARED_PERIODS.length], "no codex");
    report.checks.push("a provider filter gives the same figures in both panels");

    const day = read("24h");
    const dayWithoutCodex = new Set(
      usagePanelReport({ result: day, providers: null, period: "24h", metric: "cost", now }).providerOptions.filter(
        (provider) => provider !== "codex",
      ),
    );
    const dayAll = agentFigures("24h", null);
    const dayFiltered = agentFigures("24h", dayWithoutCodex);
    compare("24h", dayAll, code[COMPARED_PERIODS.length + 1], "all");
    compare("24h", dayFiltered, code[COMPARED_PERIODS.length + 2], "no codex");
    const recentRows = rows.filter((row) => row.at >= recent);
    assert.equal(
      round(dayAll.apiSpendUsd),
      round(recentRows.filter((row) => row.use.shownAs === "api").reduce((sum, row) => sum + (row.use.cost ?? 0), 0)),
      "24h API spend covers only the rolling 24 hours",
    );
    const hourly = usagePanelReport({ result: day, providers: dayWithoutCodex, period: "24h", metric: "cost", now });
    assert.ok(hourly.pointProviders.length > 1, "the 24h chart draws one series per provider");
    assert.ok(!hourly.pointProviders.includes("codex"), "the 24h chart follows the provider filter");
    assert.ok(
      !hourly.models.some((row) => row.provider === "codex"),
      "the 24h model table follows the provider filter",
    );
    report.checks.push("24h: both panels agree for all providers and with a provider filter; rows cover 24 hours");

    const full = agentFigures("30d", null);
    assert.ok(full.apiSpendUsd > 0, "API spend must be above zero");
    assert.ok(full.subscriptionValueUsd > 0, "subscription value must be above zero");
    assert.ok(full.freeTokens > 0, "free use must show as tokens");
    assert.ok(full.unknownTokens > 0, "use with no known billing must show");
    assert.ok(full.unpricedTokens > 0 && full.unpricedShare > 0, "unpriced use must show its share");
    const subscriptionOnly = rows
      .filter((row) => row.day >= thirty && row.use.shownAs === "subscription")
      .reduce((sum, row) => sum + (row.use.cost ?? 0), 0);
    assert.equal(round(full.subscriptionValueUsd), round(subscriptionOnly), "subscription value counts only plan use");
    const apiOnly = rows
      .filter((row) => row.day >= thirty && row.use.shownAs === "api")
      .reduce((sum, row) => sum + (row.use.cost ?? 0), 0);
    assert.equal(
      round(full.apiSpendUsd),
      round(apiOnly),
      "API spend counts only API use; free and unknown are not spend",
    );
    report.checks.push("free and unknown use are visible and never counted as spend; unpriced use has a share");

    const hiddenRows = usagePanelReport({
      result: allShown,
      providers: null,
      period: "30d",
      metric: "cost",
      now,
    }).providers;
    assert.ok(
      hiddenRows.some((row) => row.provider === "other"),
      "the hidden provider must stay in the totals as the hidden-or-off row",
    );
    report.checks.push("the hidden provider is in the totals as one hidden-or-off row");

    const control = (name: string, from: string, to: string, before: UsagePanelFigures, after: UsagePanelFigures) => {
      const moved = changed(before, after);
      report.controls.push({ control: name, from, to, changed: moved });
      assert.ok(moved.length > 0, `${name}: changing ${from} to ${to} must change the figures`);
    };
    const periods: UsagePanelPeriod[] = ["24h", "7d", "30d", "90d", "1y"];
    for (let index = 1; index < periods.length; index++) {
      const from = periods[index - 1];
      const to = periods[index];
      if (from === undefined || to === undefined) continue;
      if (to === "1y") continue;
      control("Period", from, to, agentFigures(from, null), agentFigures(to, null));
    }
    control("Providers", "All providers", "No Codex", full, agentFigures("30d", withoutCodex));
    control("Providers at 24h", "All providers", "No Codex", dayAll, dayFiltered);
    control("Agent", "All agents", "agent-a", full, agentFigures("30d", null, "agent-a"));
    report.checks.push("period, provider and agent each change the figures");

    const emptyDatabase = new MarionDatabase(join(root, "empty"));
    await runCauseEffect(emptyDatabase.initialize());
    const none = usagePanelReport({
      result: emptyDatabase.usage.readHost({ startDate: thirty, endDate: until, timeZone: TIME_ZONE }),
      providers: null,
      period: "30d",
      metric: "cost",
      now,
    });
    assert.ok(none.empty, "a profile with no use must show the empty state");
    assert.equal(none.figures.apiSpendUsd, 0);
    emptyDatabase.close();
    report.checks.push("a profile with no use shows the empty state with $0.00");

    noCostBoxGone();
    report.checks.push("no No cost estimate box in either panel");
    report.passed = true;
  } catch (error) {
    report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    database.close();
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await rm(root, { recursive: true, force: true });
  }
}

await main();
process.stdout.write(`usage panels e2e passed: ${report.checks.length} checks. Report: ${join(OUT, "report.json")}\n`);
