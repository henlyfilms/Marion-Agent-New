import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_PROVIDERS, DEFAULT_PROVIDER_ACCOUNT_ID } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/usage-spend-accounts-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-usage-spend-accounts-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const defaultHome = join(home, ".codex");

process.env.HOME = home;
process.env.CODEX_HOME = defaultHome;
process.env.MARION_CODEX_PATH = fakeCodex;
mkdirSync(defaultHome, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ProviderAccountStore } = await import("../src/backend/agent/provider-account-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const accountType = () => { try { return fs.readFileSync(path.join(process.env.CODEX_HOME, "fake-account-type"), "utf8").trim(); } catch { return "chatgpt"; } };
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const usage = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const breakdown = (input, cached, written, output) => ({ totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: written, outputTokens: output, reasoningOutputTokens: 0 });
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: accountType(), email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const prompts = (/prompts=([0-9,]+)/.exec(JSON.stringify(params.input))?.[1] ?? "1000").split(",").map(Number);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const total = usage.get(params.threadId) ?? { input: 0, cached: 0, written: 0, output: 0, prompt: 0 };
      for (const prompt of prompts) {
        const cached = Math.min(total.prompt, prompt);
        const written = Math.floor((prompt - cached) / 2);
        Object.assign(total, { input: total.input + prompt, cached: total.cached + cached, written: total.written + written, output: total.output + 100, prompt });
        const tokenUsage = { total: breakdown(total.input, total.cached, total.written, total.output), last: breakdown(prompt, cached, written, 100), modelContextWindow: 1000000 };
        write({ method: "thread/tokenUsage/updated", params: { threadId: params.threadId, turnId, tokenUsage } });
      }
      usage.set(params.threadId, total);
      setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 50);
      return;
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface CaseReport {
  name: string;
  defaultAccount: string;
  turnAccount: string;
  billingMode: string | null;
  accountId: string | null;
  expectedMode: string;
  passed: boolean;
}

const report: { cases: CaseReport[]; passed: boolean; error?: string } = { cases: [], passed: false };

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

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const accountsPath = join(userData, "marion-provider-accounts-v1.json");
const accountsRoot = join(userData, "provider-accounts");

async function startApp(defaultType: string) {
  await writeFile(join(defaultHome, "fake-account-type"), defaultType);
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const providerAccounts = new ProviderAccountStore(accountsPath, accountsRoot);
  await runCauseEffect(providerAccounts.load());
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    providerAccounts,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  });
  await runCauseEffect(agents.initialize());
  await waitFor("Codex to be ready", () => agents.getStatus().phase === "ready");
  return { database, agents, providerAccounts };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function addedAccount(app: App, type: string): Promise<string> {
  const account = await runCauseEffect(app.providerAccounts.create("codex"));
  assert.ok(account, "the added account was created");
  await writeFile(join(app.providerAccounts.home(account), "fake-account-type"), type);
  return account.id;
}

async function runCase(
  app: App,
  name: string,
  defaultAccount: string,
  account: { id: string; type: string } | null,
  expectedMode: string,
): Promise<void> {
  const agent = await runCauseEffect(
    app.agents.createAgent(
      {
        name,
        description: `Checks the billing of ${name}.`,
        avatarSeed: name,
        avatarHue: null,
        initialMessage: "prompts=2000",
      },
      account ? (created) => app.agents.updateAgent({ agentId: created.id, providerAccountId: account.id }) : undefined,
    ),
  );
  const row = await waitFor(`${name}: usage record`, () => {
    const reader = new DatabaseSync(app.database.path, { readOnly: true });
    try {
      return reader
        .prepare("SELECT billing_mode, account_id FROM agent_usage_records WHERE agent_id = ? LIMIT 1")
        .get(agent.id);
    } finally {
      reader.close();
    }
  });
  const entry: CaseReport = {
    name,
    defaultAccount,
    turnAccount: account ? account.type : defaultAccount,
    billingMode: typeof row.billing_mode === "string" ? row.billing_mode : null,
    accountId: typeof row.account_id === "string" ? row.account_id : null,
    expectedMode,
    passed: false,
  };
  report.cases.push(entry);
  assert.equal(entry.billingMode, expectedMode, `${name}: billing mode`);
  assert.equal(entry.accountId, account ? account.id : DEFAULT_PROVIDER_ACCOUNT_ID, `${name}: account`);
  entry.passed = true;
  await waitFor(`${name}: idle`, () =>
    app.agents
      .listQueue(agent.id)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function stopApp(app: App): Promise<void> {
  await runCauseEffect(app.agents.stop()).catch(() => {});
  app.database.close();
}

let app: App | null = null;
try {
  app = await startApp("apiKey");
  const plan = { id: await addedAccount(app, "chatgpt"), type: "chatgpt" };
  const keyAccount = { id: await addedAccount(app, "apiKey"), type: "apiKey" };
  await runCase(app, "default-api-key", "apiKey", null, "api");
  await runCase(app, "plan-account-beside-api-key", "apiKey", plan, "subscription");
  await runCase(app, "key-account-beside-api-key", "apiKey", keyAccount, "api");
  await stopApp(app);
  app = await startApp("chatgpt");
  await runCase(app, "default-plan", "chatgpt", null, "subscription");
  await runCase(app, "key-account-beside-plan", "chatgpt", keyAccount, "api");
  await runCase(app, "plan-account-beside-plan", "chatgpt", plan, "subscription");
  report.passed = report.cases.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (app) await stopApp(app);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  for (const entry of report.cases) process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${entry.name}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
