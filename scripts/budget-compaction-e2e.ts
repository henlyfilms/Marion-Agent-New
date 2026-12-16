import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentContextState, defaultProviderModel } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { HANDOFF_SUMMARY_SECTIONS } from "../src/backend/agent/handoff-history";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, AgentProvider, DiagnosticOrigin } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";

const OUT = resolve(import.meta.dirname, "../.marion-build/budget-compaction-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-budget-compaction-"));
const home = join(root, "home");
const WINDOW = 1_000_000;
const LARGE_TOKENS = 410_000;
const SMALL_TOKENS = 20_000;
const NATIVE_AFTER_TOKENS = 30_000;
const LARGE = "LARGE-CONTEXT-MARKER";
const SMALL = "SMALL-CONTEXT-MARKER";
const NATIVE = "NATIVE-COMPACT-MARKER";
const QUIET_WAIT_MS = 1_500;
const CLAUDE_MODEL = defaultProviderModel("claude");

const logs = {
  codex: join(root, "codex.jsonl"),
  antigravity: join(root, "antigravity.jsonl"),
  claude: join(root, "claude.jsonl"),
};
const executables = {
  codex: join(root, "codex"),
  antigravity: join(root, "antigravity", "1.5.15", "bin", "antigravity"),
  claude: join(root, "claude"),
};

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
process.env.MARION_CODEX_PATH = executables.codex;
process.env.MARION_ANTIGRAVITY_PATH = executables.antigravity;
process.env.MARION_CLAUDE_PATH = executables.claude;
mkdirSync(join(home, ".claude", "projects", "stand-in"), { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const LARGE_TEST = `const isLarge = (text) => text.lastIndexOf(${JSON.stringify(LARGE)}) > text.lastIndexOf(${JSON.stringify(SMALL)});`;

const FAKE_CODEX = `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(${JSON.stringify(logs.codex)}, JSON.stringify(entry) + "\\n");
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
${LARGE_TEST}
let threads = 0;
let turns = 0;
const usage = (threadId, turnId, used) =>
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { totalTokens: used }, last: { totalTokens: used }, modelContextWindow: ${WINDOW} } } });
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = JSON.stringify(params.input ?? params);
      log({ event: "prompt", large: isLarge(text) });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      usage(params.threadId, turnId, isLarge(text) ? ${LARGE_TOKENS} : ${SMALL_TOKENS});
      setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 30);
      return;
    }
    case "thread/compact/start": {
      log({ event: "compact" });
      const turnId = "compact-turn-" + (++turns);
      const item = { type: "contextCompaction", id: "compact-item-" + turnId };
      write({ id: message.id, result: {} });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      write({ method: "item/started", params: { threadId: params.threadId, turnId, item } });
      setTimeout(() => {
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
        usage(params.threadId, turnId, ${SMALL_TOKENS});
      }, 30);
      return;
    }
    case "turn/interrupt": return write({ id: message.id, result: {} });
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
let buffer = "";
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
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

const CHECKPOINT = HANDOFF_SUMMARY_SECTIONS.map(
  (section) =>
    `## ${section}\nThe fake provider writes this checkpoint line so that the section has enough text in it.`,
).join("\n\n");

const FAKE_ANTIGRAVITY = `#!${process.execPath}
const fs = require("node:fs");
const NL = String.fromCharCode(10);
if (process.argv[2] === "--version") { process.stdout.write("1.5.15" + NL); process.exit(0); }
const log = (entry) => fs.appendFileSync(${JSON.stringify(logs.antigravity)}, JSON.stringify(entry) + NL);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const models = { availableModels: [{ modelId: "gemini-flash", name: "gemini-flash" }], currentModelId: "gemini-flash" };
${LARGE_TEST}
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") {
    const sessionId = "agy-" + process.pid + "-" + ++sessions;
    const counted = "_meta" in params && !String(params.cwd ?? "").includes("marion-profile-");
    log({ event: "session", sessionId, counted });
    return write({ id: message.id, result: { sessionId, models } });
  }
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: { sessionId: params.sessionId, models } });
  if (message.method === "session/prompt") {
    const text = JSON.stringify(params.prompt ?? []);
    const summary = text.includes("You write a checkpoint");
    const large = !summary && isLarge(text);
    log({ event: summary ? "summary" : "prompt", sessionId: params.sessionId, large });
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", used: large ? ${LARGE_TOKENS} : ${SMALL_TOKENS}, size: ${WINDOW} } } });
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: summary ? ${JSON.stringify(CHECKPOINT)} : "Done." } } } });
    return write({ id: message.id, result: { stopReason: "end_turn" } });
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

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.329 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const transcript = join(${JSON.stringify(join(home, ".claude", "projects", "stand-in"))}, sessionId + ".jsonl");
const log = (entry) => fs.appendFileSync(${JSON.stringify(logs.claude)}, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
${LARGE_TEST}
let parentUuid = null;
let contextTokens = ${SMALL_TOKENS};
const save = (entry) => {
  fs.appendFileSync(transcript, JSON.stringify({ ...entry, parentUuid, sessionId, timestamp: new Date().toISOString(), isSidechain: false }) + "\\n");
  parentUuid = entry.uuid;
};
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });
const result = (message, text) =>
  write(frame({ type: "result", subtype: "success", is_error: false, result: text, uuid: randomUUID(),
    user_message_uuid: message.uuid, user_message_uuids: [message.uuid], terminal_reason: "completed",
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    permission_denials: [] }));
const compact = (trigger) => {
  write(frame({ type: "system", subtype: "status", status: "compacting", uuid: randomUUID() }));
  write(frame({ type: "system", subtype: "compact_boundary", uuid: randomUUID(),
    compact_metadata: { trigger, pre_tokens: contextTokens } }));
  write(frame({ type: "system", subtype: "status", status: null, compact_result: "success", uuid: randomUUID() }));
};
const turn = (message) => {
  const text = typeof message.message.content === "string" ? message.message.content : JSON.stringify(message.message);
  if (text === "/compact") {
    log({ event: "compact" });
    compact("manual");
    contextTokens = ${SMALL_TOKENS};
    result(message, "Compacted.");
    return;
  }
  log({ event: "prompt", large: isLarge(text), native: text.includes(${JSON.stringify(NATIVE)}) });
  save({ type: "user", uuid: message.uuid, message: message.message });
  if (text.includes(${JSON.stringify(NATIVE)})) {
    log({ event: "nativeCompact" });
    compact("auto");
  }
  contextTokens = text.includes(${JSON.stringify(NATIVE)}) ? ${NATIVE_AFTER_TOKENS} : isLarge(text) ? ${LARGE_TOKENS} : ${SMALL_TOKENS};
  const uuid = randomUUID();
  const reply = { id: "msg_" + uuid, type: "message", role: "assistant", model: ${JSON.stringify(CLAUDE_MODEL)},
    content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
  save({ type: "assistant", uuid, message: reply });
  // The usage arrives during the turn, so the budget compaction starts when the turn ends.
  write(frame({ type: "assistant", uuid, message: reply, user_message_uuid: message.uuid,
    context_usage: { total_tokens: contextTokens, raw_max_tokens: ${WINDOW} } }));
  result(message, "Done.");
};
const controlResponse = (request) =>
  request.subtype === "get_context_usage" ? { totalTokens: contextTokens, rawMaxTokens: ${WINDOW}, categories: [] } : {};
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
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id,
        response: controlResponse(message.request ?? {}) } });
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

/** The real Claude client, with the account reads that the stand-in process does not answer. */
class ClaudeStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "claude";
  readonly contextCompaction = "native";
  readonly compactsOnDemand = true;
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

  holdsBackgroundWork(externalThreadId: string) {
    return this.#real.holdsBackgroundWork(externalThreadId);
  }

  releaseThread(externalThreadId: string) {
    return this.#real.releaseThread(externalThreadId);
  }

  releaseIdleThreads() {
    return this.#real.releaseIdleThreads();
  }

  promptCacheTtlMs(externalThreadId: string) {
    return this.#real.promptCacheTtlMs(externalThreadId);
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

interface LogEntry {
  event: "prompt" | "summary" | "compact" | "session" | "nativeCompact";
  large?: boolean;
  sessionId?: string;
  counted?: boolean;
}

const readLog = (path: string): LogEntry[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const count = (path: string, event: LogEntry["event"]) => readLog(path).filter((entry) => entry.event === event).length;

interface CaseReport {
  provider: AgentProvider;
  autoCompactAtSmall?: number | null;
  compactionsAfterSmall?: number;
  compactionsAfterQuiet?: number;
  compactionsAfterRegrowth?: number;
  compactionsAfterRestart?: number;
  advisories: string[];
  compaction?: AgentContextState["compaction"];
  nativeCompactions?: number;
  compactionsAfterNative?: number;
  errors: string[];
}

const report: { cases: CaseReport[]; passed: boolean; failures: string[]; error?: string } = {
  cases: [],
  passed: false,
  failures: [],
};

const compactions: Record<"codex" | "antigravity" | "claude", () => number> = {
  codex: () => count(logs.codex, "compact"),
  claude: () => count(logs.claude, "compact"),
  antigravity: () => {
    const entries = readLog(logs.antigravity);
    const first = entries.findIndex((entry) => entry.event === "prompt");
    return first < 0
      ? 0
      : entries.slice(first).filter((entry) => entry.event === "session" && entry.counted === true).length;
  },
};

const ADVISORY_CODES: ReadonlySet<string> = new Set(["context_rotation_recommended", "context_review_recommended"]);

function startService(provider: "codex" | "antigravity" | "claude", entry: CaseReport) {
  const userData = join(root, `user-data-${provider}`);
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: provider,
    offProviders: AGENT_PROVIDERS.filter((candidate) => candidate !== provider),
    cacheExpiryCompaction: () => false,
    ...(provider === "claude" ? { clientFactory: (_provider, cli) => new ClaudeStandIn(cli) } : {}),
  });
  agents.on("event", (event) => {
    if (event.type !== "error") return;
    if (ADVISORY_CODES.has(event.code ?? "")) entry.advisories.push(event.code ?? "");
    else entry.errors.push(event.message);
  });
  return { agents, database };
}

async function runCase(provider: "codex" | "antigravity" | "claude", model: string): Promise<void> {
  const entry: CaseReport = { provider, errors: [], advisories: [] };
  report.cases.push(entry);
  const fail = (message: string) => report.failures.push(`${provider}: ${message}`);
  let { agents, database } = startService(provider, entry);
  const compacted = compactions[provider];
  try {
    await runCauseEffect(agents.initialize());
    const agent = await runCauseEffect(
      agents.createAgent({
        name: `Budget ${provider}`,
        description: "Checks the per-bot compaction threshold.",
        avatarSeed: `budget-${provider}`,
        avatarHue: null,
        initialMessage: `First message. ${SMALL}`,
        provider,
        model,
      }),
    );
    const idle = () =>
      !agents
        .listQueue(agent.id)
        .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));
    const state = () => agents.getRuntimeSnapshot().contextStates?.find((item) => item.agentId === agent.id);
    const runTurn = async (text: string) => {
      await runCauseEffect(agents.sendMessage({ agentId: agent.id, text }));
      await waitFor(`the message "${text}" to end`, () => {
        const found = agents.listQueue(agent.id).deliveries.find((item) => item.text === text);
        return found?.status === "completed" && idle();
      });
    };
    const usage = (tokens: number) =>
      waitFor(`${tokens} used tokens`, () => state()?.usage?.usedTokens === tokens && state()?.usage).catch((error) => {
        throw new Error(`${error.message} ${JSON.stringify({ state: state(), log: readLog(logs[provider]) })}`);
      });

    await waitFor("the first turn to end", () => idle() && state()?.usage);
    entry.autoCompactAtSmall = (await usage(SMALL_TOKENS)).autoCompactAt;
    entry.compactionsAfterSmall = compacted();
    if (entry.autoCompactAtSmall !== 0.4) fail(`the meter compacts at ${entry.autoCompactAtSmall}, not 0.4.`);
    if (entry.compactionsAfterSmall !== 0) fail("a session under the per-bot threshold was compacted.");

    await runTurn(`Grow the context. ${LARGE}`);
    entry.compaction = await waitFor("the budget compaction", () => {
      const compaction = state()?.compaction;
      return compacted() === 1 && compaction?.status === "completed" && idle() ? compaction : null;
    });
    await runTurn(`Next message. ${SMALL}`);
    await new Promise((done) => setTimeout(done, QUIET_WAIT_MS));
    entry.compactionsAfterQuiet = compacted();
    if (entry.compactionsAfterQuiet !== 1)
      fail(`${LARGE_TOKENS} tokens of a 1M window gave ${entry.compactionsAfterQuiet} compactions, not 1.`);
    if (entry.compaction.reason !== undefined) fail(`the compaction reason is ${entry.compaction.reason}.`);
    if (provider !== "antigravity" && entry.compaction.beforeTokens !== LARGE_TOKENS)
      fail(`the compaction started at ${entry.compaction.beforeTokens} tokens, not ${LARGE_TOKENS}.`);

    await runTurn(`Grow again. ${LARGE}`);
    await new Promise((done) => setTimeout(done, QUIET_WAIT_MS));
    entry.compactionsAfterRegrowth = compacted();
    if (entry.compactionsAfterRegrowth !== 2)
      fail(`regrowth past the threshold gave ${entry.compactionsAfterRegrowth} Marion compactions, not 2.`);

    if (provider !== "antigravity") {
      await runCauseEffect(agents.stop());
      database.close();
      ({ agents, database } = startService(provider, entry));
      await runCauseEffect(agents.initialize());
      await waitFor("the restarted service to be idle", () => idle());
      await runTurn(`After the restart. ${LARGE}`);
      await new Promise((done) => setTimeout(done, QUIET_WAIT_MS));
      entry.compactionsAfterRestart = compacted();
      if (entry.compactionsAfterRestart !== 3)
        fail(`after a restart Marion compacted ${entry.compactionsAfterRestart} times in all, not 3.`);
    }

    if (provider === "claude") {
      await runTurn(`Claude compacts by itself. ${NATIVE}`);
      await usage(NATIVE_AFTER_TOKENS);
      await runTurn(`After the native compaction. ${SMALL}`);
      await new Promise((done) => setTimeout(done, QUIET_WAIT_MS));
      entry.nativeCompactions = count(logs.claude, "nativeCompact");
      entry.compactionsAfterNative = compacted();
      if (entry.nativeCompactions !== 1) fail(`Claude compacted by itself ${entry.nativeCompactions} times, not 1.`);
      if (entry.compactionsAfterNative !== entry.compactionsAfterRestart)
        fail(
          `Marion compacted ${entry.compactionsAfterNative} times in all, not ${entry.compactionsAfterRestart}, after Claude compacted by itself.`,
        );
    }
    if (entry.errors.length > 0) fail(`errors: ${JSON.stringify(entry.errors)}.`);
  } finally {
    await runCauseEffect(agents.stop()).catch(() => {});
    database.close();
  }
}

try {
  await mkdir(join(root, "antigravity", "1.5.15", "bin"), { recursive: true });
  await writeFile(executables.codex, FAKE_CODEX, { mode: 0o755 });
  await writeFile(executables.antigravity, FAKE_ANTIGRAVITY, { mode: 0o755 });
  await writeFile(executables.claude, FAKE_CLAUDE, { mode: 0o755 });
  if (!process.env.ONLY || process.env.ONLY === "codex") await runCase("codex", "gpt-5.5");
  if (!process.env.ONLY || process.env.ONLY === "antigravity") await runCase("antigravity", "gemini-flash");
  await runCase("claude", CLAUDE_MODEL);
  report.passed = report.failures.length === 0;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
