import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { AGENT_PROVIDERS, type AgentModelId, type HostAnalytics, type MarionStatsSummary } from "@marion/contracts/ipc";
import { usageBillingKindOfModel } from "@marion/contracts/usage-pricing";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { usageBillingMode } from "../src/backend/agent/usage-billing";
import type { CustomProviderConfig } from "../src/backend/opencode-config";
import type { ProviderClientContext } from "../src/backend/provider-drivers";

const run = promisify(execFile);
const OUT = resolve(import.meta.dirname, "../.marion-build/usage-spend-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-usage-spend-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeOpenCode = join(root, "opencode");
const priceDirectory = join(userData, "marion-code", "userdata");

process.env.HOME = home;
process.env.MARION_OPENCODE_PATH = fakeOpenCode;
mkdirSync(home, { recursive: true });
mkdirSync(priceDirectory, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { MarionStatsStore } = await import("../src/backend/marion-stats/marion-stats-store");
const { MarionStatsService } = await import("../src/main/marion-stats/marion-stats-service");

const MODELS = {
  subscription: "opencode-go/kimi-k2",
  apiKey: "opencode/zen-coder",
  openRouter: "openrouter/lab/router-model",
  free: "opencode/beam-free",
  customRemote: "spark/agent-model",
  localOllama: "lab/qwen-coder:7b",
};

const FAKE_OPENCODE = `#!/usr/bin/env node
const NL = String.fromCharCode(10);
if (process.argv.includes("--version")) { process.stdout.write("1.19.3" + NL); process.exit(0); }
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const MODELS = ${JSON.stringify(Object.values(MODELS))};
const setup = (sessionId) => ({ sessionId, models: { availableModels: MODELS.map((modelId) => ({ modelId, name: modelId })), currentModelId: MODELS[0] } });
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: setup("ses-" + process.pid + "-" + ++sessions) });
  if (message.method === "session/list") return write({ id: message.id, result: { sessions: [] } });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: setup(params.sessionId) });
  if (message.method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    const match = /tokens=(\\d+),(\\d+),(\\d+)/.exec(text);
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    if (!match) return write({ id: message.id, result: { stopReason: "end_turn" } });
    const [input, cached, output] = match.slice(1).map(Number);
    const cost = /cost=([\\d.]+)/.exec(text);
    if (cost)
      write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", used: input + cached + output, size: 200000, cost: { amount: Number(cost[1]), currency: "USD" } } } });
    return write({ id: message.id, result: { stopReason: "end_turn", usage: {
      inputTokens: input, outputTokens: output, totalTokens: input + cached + output,
      ...(cached > 0 ? { cachedReadTokens: cached } : {}),
    } } });
  }
  write({ id: message.id, result: {} });
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
setInterval(() => {}, 1000);
`;

const CATALOG = {
  "openrouter/lab/router-model": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
  },
  "zen-coder": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6 },
  "kimi-k2": { input_cost_per_token: 0.6e-6, output_cost_per_token: 2.5e-6, cache_read_input_token_cost: 0.15e-6 },
};

interface Turn {
  input: number;
  cached: number;
  output: number;
  sessionCost?: number;
}

interface CaseReport {
  name: string;
  model: string;
  sent: Turn;
  billingMode: string | null;
  accountId: string | null;
  cost: number | null;
  expectedMode: string;
  expectedCost: number | null;
  passed: boolean;
}

const report: {
  cases: CaseReport[];
  rules: { facts: string; mode: string }[];
  spend?: unknown;
  stats?: unknown;
  afterRestart?: unknown;
  override?: unknown;
  passed: boolean;
  error?: string;
} = { cases: [], rules: [], passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

const fakeLocal = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ models: [] }));
});
await new Promise<void>((listening) => fakeLocal.listen(0, "127.0.0.1", listening));
const localAddress = fakeLocal.address();
assert.ok(localAddress && typeof localAddress !== "string", "the fake local server has a port");

const endpoints: CustomProviderConfig[] = [
  {
    id: "spark",
    name: "Spark",
    baseUrl: "https://api.spark.example.test/v1",
    apiKey: "e2e-placeholder",
    models: [{ id: "agent-model", name: "Agent model" }],
    headers: [],
  },
  {
    id: "lab",
    name: "Lab",
    baseUrl: `http://127.0.0.1:${localAddress.port}/v1`,
    apiKey: null,
    models: [{ id: "qwen-coder:7b", name: "Qwen coder" }],
    headers: [],
  },
];
const credentials: ProviderClientContext = {
  apiKey: () => null,
  customProviders: () => endpoints,
  mcpServers: () => [],
};

const message = (turn: Turn) =>
  `tokens=${turn.input},${turn.cached},${turn.output}` +
  (turn.sessionCost === undefined ? "" : ` cost=${turn.sessionCost}`);

function rate(model: keyof typeof CATALOG, turn: Turn): number {
  const entry = CATALOG[model];
  const cachedRate =
    "cache_read_input_token_cost" in entry ? entry.cache_read_input_token_cost : entry.input_cost_per_token;
  return turn.input * entry.input_cost_per_token + turn.cached * cachedRate + turn.output * entry.output_cost_per_token;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function close(left: number | null, right: number | null): boolean {
  if (left === null || right === null) return left === right;
  return Math.abs(left - right) < 1e-9;
}

async function writeCatalog(): Promise<void> {
  await writeFile(
    join(priceDirectory, "usage-model-rates.json"),
    `${JSON.stringify({ fetchedAtMs: Date.now(), document: CATALOG })}\n`,
  );
}

async function openApp() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    credentials,
    preferredProvider: "opencode",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "opencode"),
  });
  await runCauseEffect(agents.initialize());
  const stats = new MarionStatsService({
    store: new MarionStatsStore({ database: store.database }),
    agents: () =>
      Effect.sync(() =>
        agents.listAgents().map((agent) => ({
          id: agent.id,
          name: agent.name,
          title: agent.title,
          avatar: { shape: null, color: null, stemColor: null, glow: false },
        })),
      ),
    linkedAgentId: () => null,
    avatarColor: () => null,
    downloadsDirectory: () => join(root, "downloads"),
  });
  return { database, store, mailbox, agents, stats };
}

type App = Awaited<ReturnType<typeof openApp>>;

function records(app: App, agentId: string) {
  const reader = new DatabaseSync(app.database.path, { readOnly: true });
  try {
    return reader
      .prepare(
        "SELECT billing_mode, account_id, estimated_cost_usd, rate_basis, model FROM agent_usage_records WHERE agent_id = ?",
      )
      .all(agentId);
  } finally {
    reader.close();
  }
}

async function runCase(
  app: App,
  name: string,
  model: AgentModelId,
  turn: Turn,
  expectedMode: string,
  expectedCost: number | null,
): Promise<string> {
  const agent = await runCauseEffect(
    app.agents.createAgent({
      name,
      description: `Checks ${name} usage spend.`,
      avatarSeed: name,
      avatarHue: null,
      provider: "opencode",
      model,
      initialMessage: message(turn),
    }),
  );
  const row = await waitFor(`${name}: usage record`, () => records(app, agent.id)[0]);
  const cost = typeof row.estimated_cost_usd === "number" ? row.estimated_cost_usd : null;
  const entry: CaseReport = {
    name,
    model: String(row.model),
    sent: turn,
    billingMode: typeof row.billing_mode === "string" ? row.billing_mode : null,
    accountId: typeof row.account_id === "string" ? row.account_id : null,
    cost,
    expectedMode,
    expectedCost,
    passed: false,
  };
  report.cases.push(entry);
  assert.equal(entry.billingMode, expectedMode, `${name}: billing mode`);
  assert.ok(close(cost, expectedCost), `${name}: cost ${cost}, expected ${expectedCost}`);
  entry.passed = true;
  await waitFor(`${name}: idle`, () =>
    app.agents
      .listQueue(agent.id)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
  return agent.id;
}

function hostReport(app: App): Promise<HostAnalytics> {
  return runCauseEffect(app.agents.getHostAnalytics({ startDate: today(), endDate: today(), timeZone: "UTC" }));
}

async function statsSummary(app: App): Promise<MarionStatsSummary> {
  return Effect.runPromise(app.stats.summary({ range: "7d", timeZone: "UTC" }));
}

const TURNS = {
  subscription: { input: 4_000, cached: 20_000, output: 600, sessionCost: 0.04 },
  apiKey: { input: 3_000, cached: 0, output: 500, sessionCost: 0.02 },
  openRouter: { input: 10_000, cached: 50_000, output: 1_000 },
  free: { input: 2_000, cached: 0, output: 300 },
  customRemote: { input: 5_000, cached: 0, output: 400 },
  localOllama: { input: 6_000, cached: 0, output: 700 },
} satisfies Record<keyof typeof MODELS, Turn>;

const MARION_CODE = resolve(import.meta.dirname, "../marion-code");
const MARION_CODE_PRICE_CHECK = `
import { readFileSync } from "node:fs";
const [settingsPath, catalog, totals] = process.argv.slice(1);
const { decodeSparseServerSettings } = await import(new URL("packages/contracts/src/settings.ts", process.env.MARION_CODE_ROOT));
const { createOverrideRateTable, parseRateTable, priceUsage } = await import(new URL("packages/shared/src/usagePricing.ts", process.env.MARION_CODE_ROOT));
const settings = decodeSparseServerSettings(JSON.parse(readFileSync(settingsPath, "utf8")));
const priced = priceUsage(parseRateTable(JSON.parse(catalog)), { model: "agent-model", totals: JSON.parse(totals), speed: "standard", reportedCostUsd: null }, createOverrideRateTable(settings.usagePriceOverrides));
process.stdout.write(JSON.stringify(priced.costUsd));
`;

async function marionCodeCost(settingsPath: string, totals: Record<string, number>): Promise<number> {
  const { stdout } = await run(
    process.env.MARION_NODE ?? "node",
    [
      "--input-type=module",
      "-e",
      MARION_CODE_PRICE_CHECK,
      settingsPath,
      JSON.stringify(CATALOG),
      JSON.stringify(totals),
    ],
    {
      cwd: join(MARION_CODE, "apps", "server"),
      env: { ...process.env, MARION_CODE_ROOT: `${pathToFileURL(MARION_CODE).href}/` },
    },
  );
  const value = Number(stdout);
  assert.ok(Number.isFinite(value), "Marion Code returns a price");
  return value;
}

function processed(turn: Turn): number {
  return turn.input + turn.cached + turn.output;
}

let app: App | null = null;
try {
  for (const [facts, expected] of [
    [{ accountType: "apiKey", provider: "codex" }, "api"],
    [{ accountType: "chatgpt", provider: "codex" }, "subscription"],
    [{ accountType: "claude.ai", provider: "claude" }, "subscription"],
    [{ accountType: null, provider: "deepseek" }, "api"],
    [{ accountType: null, provider: "ollama" }, "free"],
    [{ accountType: null, provider: "grok" }, "unknown"],
  ] as const) {
    const mode = usageBillingMode({
      provider: facts.provider,
      model: "lab-model",
      accountType: facts.accountType,
      addedAccount: false,
      ownApiKey: false,
      endpoint: null,
    });
    report.rules.push({ facts: JSON.stringify(facts), mode });
    assert.equal(mode, expected, `billing rule for ${JSON.stringify(facts)}`);
  }
  assert.equal(usageBillingKindOfModel("opencode", MODELS.subscription), "subscription");
  assert.equal(usageBillingKindOfModel("opencode", MODELS.openRouter), "api");
  assert.equal(usageBillingKindOfModel("opencode", MODELS.free), "free");

  await writeFile(fakeOpenCode, FAKE_OPENCODE, { mode: 0o755 });
  await writeCatalog();
  app = await openApp();
  const ids: Record<string, string> = {};
  ids.subscription = await runCase(app, "subscription", MODELS.subscription, TURNS.subscription, "subscription", 0.04);
  ids.apiKey = await runCase(app, "api-key", MODELS.apiKey, TURNS.apiKey, "api", 0.02);
  ids.openRouter = await runCase(
    app,
    "openrouter",
    MODELS.openRouter,
    TURNS.openRouter,
    "api",
    rate("openrouter/lab/router-model", TURNS.openRouter),
  );
  ids.free = await runCase(app, "free", MODELS.free, TURNS.free, "free", null);
  ids.customRemote = await runCase(app, "custom-endpoint", MODELS.customRemote, TURNS.customRemote, "api", null);
  ids.localOllama = await runCase(app, "local-ollama", MODELS.localOllama, TURNS.localOllama, "free", null);

  const first = await hostReport(app);
  const spend = first.spend;
  assert.ok(spend, "the report has a spend read model");
  report.spend = { totals: spend.totals, unpriced: spend.unpriced, providers: spend.providers.length };
  const expectedApi = 0.02 + rate("openrouter/lab/router-model", TURNS.openRouter);
  assert.ok(close(spend.totals.billing.api.costUsd, expectedApi), "API spend is the API key and router cost");
  assert.ok(close(spend.totals.billing.subscription.costUsd, 0.04), "subscription value is kept apart");
  assert.equal(spend.totals.billing.free.records, 2, "free and local turns count as free");
  assert.equal(spend.totals.billing.free.costUsd, 0, "free use has no spend");
  const allTokens = Object.values(TURNS).reduce((sum, turn) => sum + processed(turn), 0);
  assert.equal(spend.totals.processedTokens, allTokens, "processed tokens include cache reads");
  assert.equal(first.totals.processedTokens, allTokens, "the report totals use the same token definition");
  assert.equal(
    spend.totals.cachedTokens,
    TURNS.subscription.cached + TURNS.openRouter.cached,
    "cached tokens are counted apart",
  );
  assert.equal(spend.totals.unpricedRecords, 3, "free, custom and local turns without a price stay unpriced");
  assert.deepEqual(
    spend.unpriced.map((row) => row.model).sort(),
    [MODELS.customRemote, MODELS.free, MODELS.localOllama].sort(),
    "the unpriced models are named",
  );
  assert.ok(spend.totals.cacheSavingsUsd > 0, "cache savings are reported");
  assert.ok(spend.hours.length > 0, "a short range has hourly rows");
  assert.equal(spend.agents.length, 6, "spend is split by agent");

  const stats = await statsSummary(app);
  report.stats = stats.totals;
  assert.equal(stats.totals.tokens.total, allTokens, "Stats count processed tokens with cache reads");
  assert.ok(stats.totals.spend, "Stats has spend");
  assert.ok(close(stats.totals.spend.apiCostUsd, expectedApi), "Stats shows API spend");
  assert.ok(close(stats.totals.spend.subscriptionValueUsd, 0.04), "Stats shows subscription value apart");
  assert.equal(stats.totals.spend.cachedTokens, TURNS.subscription.cached + TURNS.openRouter.cached);

  await runCauseEffect(app.agents.stop());
  app.database.close();
  app = await openApp();
  const reopened = await hostReport(app);
  report.afterRestart = reopened.spend?.totals;
  assert.deepEqual(reopened.spend?.totals, spend.totals, "the spend is the same after a restart");
  const reopenedStats = await statsSummary(app);
  assert.deepEqual(reopenedStats.totals.spend, stats.totals.spend, "Stats spend is the same after a restart");

  const override = { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 };
  const settingsPath = join(priceDirectory, "settings.json");
  await writeFile(settingsPath, `${JSON.stringify({ usagePriceOverrides: { "agent-model": override } }, null, 2)}\n`);
  await new Promise((done) => setTimeout(done, 5_100));
  const overridden = await hostReport(app);
  const custom = overridden.spend?.models.find((row) => row.model === MODELS.customRemote);
  const agentCost = (TURNS.customRemote.input * 1 + TURNS.customRemote.output * 2) / 1_000_000;
  assert.ok(custom && close(custom.costUsd, agentCost), "Marion Agent uses the owner's price from Marion Code");
  const codeCost = await marionCodeCost(settingsPath, {
    uncachedInputTokens: TURNS.customRemote.input,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: TURNS.customRemote.output,
  });
  assert.ok(close(codeCost, agentCost), `both apps price the model the same: ${codeCost} and ${agentCost}`);
  report.override = { agentCost, codeCost, customCost: custom?.costUsd ?? null };
  const second = await runCase(
    app,
    "custom-endpoint-priced",
    MODELS.customRemote,
    TURNS.customRemote,
    "api",
    agentCost,
  );
  assert.ok(second, "a new turn saves the owner's price");

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (app) {
    await runCauseEffect(app.agents.stop()).catch(() => {});
    app.database.close();
  }
  fakeLocal.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
