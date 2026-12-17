import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_PROVIDERS, decodeUsageTokens, defaultProviderModel, type UsageTokens } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";

const OUT = resolve(import.meta.dirname, "../.marion-build/usage-spend-claude-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-usage-spend-claude-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const sessionsDir = join(root, "claude-sessions");
const spawnLog = join(root, "claude-spawns.jsonl");
const claudeExecutable = join(root, "claude");
const CLAUDE_MODEL = defaultProviderModel("claude");
const USAGE_MODEL = `${CLAUDE_MODEL}[1m]`;
const UNCACHED = 10_000;
const FIVE_MINUTE_WRITE = 20_000;
const HOUR_WRITE = 30_000;
const CACHE_WRITE = FIVE_MINUTE_WRITE + HOUR_WRITE;
const OUTPUT = 2_000;

process.env.HOME = home;
process.env.MARION_CLAUDE_PATH = claudeExecutable;
mkdirSync(home, { recursive: true });
mkdirSync(sessionsDir, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { estimateUsageCost } = await import("../src/backend/agent/usage-pricing");

const STAND_IN_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.302 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const resume = option("--resume");
const sessionId = resume ?? option("--session-id") ?? randomUUID();
fs.appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ pid: process.pid, resume, sessionId }) + "\\n");
const file = join(${JSON.stringify(sessionsDir)}, sessionId + ".json");
const empty = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 };
const total = resume && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { ...empty };
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let requests = 0;
const turn = (message) => {
  const prompts = (/usage-prompts=([0-9,]+)/.exec(JSON.stringify(message))?.[1] ?? "100").split(",").map(Number);
  prompts.forEach((prompt, index) => {
    const id = "msg_" + process.pid + "_" + (++requests);
    const usage = { input_tokens: ${UNCACHED}, cache_read_input_tokens: prompt, output_tokens: ${OUTPUT},
      cache_creation_input_tokens: ${CACHE_WRITE},
      cache_creation: { ephemeral_5m_input_tokens: ${FIVE_MINUTE_WRITE}, ephemeral_1h_input_tokens: ${HOUR_WRITE} } };
    const last = index === prompts.length - 1;
    const content = last ? [{ type: "text", text: "Done." }] : [{ type: "tool_use", id: "tool_" + id, name: "Read", input: {} }];
    for (const copy of [{ ...usage, output_tokens: 1 }, usage])
      write({ type: "assistant", message: { id, type: "message", role: "assistant", model: ${JSON.stringify(CLAUDE_MODEL)},
        content, stop_reason: null, usage: copy }, parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
    total.inputTokens += usage.input_tokens;
    total.cacheReadInputTokens += usage.cache_read_input_tokens;
    total.cacheCreationInputTokens += usage.cache_creation_input_tokens ?? 0;
    total.outputTokens += usage.output_tokens;
    total.costUSD += 0.5;
  });
  fs.writeFileSync(file, JSON.stringify(total));
  write({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: sessionId, uuid: randomUUID(),
    duration_ms: 1, duration_api_ms: 1, num_turns: prompts.length, total_cost_usd: total.costUSD,
    usage: { input_tokens: 0, output_tokens: 0 }, permission_denials: [],
    modelUsage: { ${JSON.stringify(USAGE_MODEL)}: { ...total, costBasis: "unknown", webSearchRequests: 0, contextWindow: 200000, maxOutputTokens: 32000 } } });
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request")
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "user") turn(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

class ClaudeStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "claude";
  readonly contextCompaction = "native";
  readonly #real: InstanceType<typeof ClaudeAgentClient>;
  readonly readHistory: ReadProviderHistory;

  constructor(cli: ClaudeCliInfo) {
    super();
    this.#real = new ClaudeAgentClient(cli);
    this.readHistory = this.#real.readHistory;
    this.#real.on("notification", (notification) => this.emit("notification", notification));
    this.#real.on("request", (request) => this.emit("request", request));
    this.#real.on("diagnostic", (message) => this.emit("diagnostic", message));
    this.#real.on("exit", (error) => this.emit("exit", error));
  }

  get running(): boolean {
    return this.#real.running;
  }

  start(): void {
    this.#real.start();
  }

  stop() {
    return this.#real.stop();
  }

  canReleaseProcess = () => this.#real.canReleaseProcess();

  releaseThread(externalThreadId: string) {
    return this.#real.releaseThread(externalThreadId);
  }

  releaseIdleThreads() {
    return this.#real.releaseIdleThreads();
  }

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
    if (!this.#real.running) return this.#real.request(method, params, decoder, timeoutMs);
    switch (method) {
      case "account/read":
        return providerSync(() => decoder({ account: { type: "claude", email: "claude@example.com" } }));
      case "account/rateLimits/read":
        return providerSync(() => decoder({ rateLimits: null, rateLimitsByLimitId: null }));
      case "model/list":
        return providerSync(() => decoder({ data: [{ model: CLAUDE_MODEL, displayName: "Claude" }] }));
      default:
        return this.#real.request(method, params, decoder, timeoutMs);
    }
  }

  notify(): void {
    this.#real.notify();
  }

  respond(id: RequestId, result: unknown): void {
    this.#real.respond(id, result);
  }

  respondError(id: RequestId, error: Parameters<AgentClient["respondError"]>[1]): void {
    this.#real.respondError(id, error);
  }
}

const report: {
  model: string;
  recorded?: UsageTokens;
  cost?: number | null;
  expectedCost?: number | null;
  unsplitCost?: number | null;
  passed: boolean;
  error?: string;
} = { model: USAGE_MODEL, passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

await writeFile(claudeExecutable, STAND_IN_CLAUDE, { mode: 0o755 });
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const claudeClients: ClaudeStandIn[] = [];
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "claude",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
  clientFactory: (_provider, cli) => {
    const client = new ClaudeStandIn(cli);
    claudeClients.push(client);
    return client;
  },
});
let connection: DatabaseSync | null = null;
const sqlite = () => {
  connection ??= new DatabaseSync(database.path);
  return connection;
};
const closeReader = () => connection?.close();

function turnsOf(agentId: string): string[] {
  return sqlite()
    .prepare(
      "SELECT turn_id FROM agent_usage_activity WHERE kind = 'turn' AND agent_id = ? ORDER BY occurred_at, rowid",
    )
    .all(agentId)
    .map((row) => String(row.turn_id));
}

function records(turnId: string): { tokens: UsageTokens; cost: number | null }[] {
  return sqlite()
    .prepare("SELECT tokens_json, estimated_cost_usd FROM agent_usage_records WHERE turn_id = ? AND model = ?")
    .all(turnId, USAGE_MODEL)
    .map((row) => ({
      tokens: decodeUsageTokens(JSON.parse(String(row.tokens_json))),
      cost: typeof row.estimated_cost_usd === "number" ? row.estimated_cost_usd : null,
    }));
}

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Hour cache writes",
      description: "Checks the price of one hour cache writes.",
      avatarSeed: "hour-cache-writes",
      avatarHue: null,
      initialMessage: "usage-prompts=4000",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  const turnId = await waitFor("the turn to report usage", () => {
    const id = turnsOf(agent.id)[0];
    return id && records(id).length > 0 && id;
  });
  const [row] = records(turnId);
  assert.ok(row, "the turn has a usage record");
  report.recorded = row.tokens;
  report.cost = row.cost;
  const tokens = { uncachedInput: UNCACHED, cachedInput: 4000, cacheCreation: CACHE_WRITE, output: OUTPUT };
  assert.deepEqual(row.tokens, tokens, "the record has the turn's tokens");
  report.expectedCost = estimateUsageCost(
    "claude",
    USAGE_MODEL,
    tokens,
    null,
    null,
    undefined,
    undefined,
    HOUR_WRITE,
  ).cost;
  report.unsplitCost = estimateUsageCost("claude", USAGE_MODEL, tokens, null).cost;
  const fiveMinuteCost = estimateUsageCost("claude", USAGE_MODEL, tokens, null, null, undefined, undefined, 0).cost;
  assert.ok(report.expectedCost !== null && report.unsplitCost !== null && fiveMinuteCost !== null);
  assert.ok(row.cost !== null && Math.abs(row.cost - report.expectedCost) < 1e-9, "the estimate uses the split");
  assert.ok(report.expectedCost < report.unsplitCost, "five minute writes cost less than one hour writes");
  assert.ok(report.expectedCost > fiveMinuteCost, "one hour writes cost more than five minute writes");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  closeReader();
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
