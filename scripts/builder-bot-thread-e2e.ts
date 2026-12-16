import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentProviderId, type ConversationWorkRun } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { AgentCliInfo, ClaudeCliInfo } from "../src/backend/cli";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";

const REPOSITORY = resolve(import.meta.dirname, "..");
const OUT = join(REPOSITORY, ".marion-build", "builder-bot-thread-e2e");
const FAKES = join(REPOSITORY, "scripts", "builder-thread-fakes");
const root = mkdtempSync(join(tmpdir(), "marion-builder-bot-thread-"));
const home = join(root, "home");
const bin = join(root, "bin");
const userData = join(root, "user-data");
const fakeHost = join(root, "host-fakes");
const releaseFile = join(root, "release-hold");
const claudeConfig = join(home, ".claude");
const agyPath = join(root, "antigravity", "1.5.15", "bin", "antigravity");
for (const folder of [home, bin, userData, fakeHost, dirname(agyPath), join(claudeConfig, "projects")])
  mkdirSync(folder, { recursive: true });

process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = claudeConfig;
process.env.CODEX_HOME = join(home, ".codex");
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.MARION_CLAUDE_PATH = join(fakeHost, "claude");
process.env.MARION_CODEX_PATH = join(fakeHost, "codex");
process.env.MARION_ANTIGRAVITY_PATH = agyPath;

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { NO_PROVIDER_CREDENTIALS, requireProviderDriver } = await import("../src/backend/provider-drivers");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { MarionCodeClient } = await import("../src/main/marion-code/marion-code-client");
const { MarionCodeService, nodeMarionCodeSpawner } = await import("../src/main/marion-code/marion-code-service");
const { SelfBuildSessions } = await import("../src/main/marion-code/self-build-sessions");

const EDIT_PATTERN = '/EDIT:([^\\s"\\\\]+)/u';
const SHELL_PATTERN = '/SHELL:([^\\s"\\\\]+)/u';
const HOLD_RELEASE = JSON.stringify(releaseFile);

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) { process.stdout.write("2.1.329 (Claude Code)\\n"); process.exit(0); }
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const folder = join(${JSON.stringify(join(claudeConfig, "projects"))}, process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(folder, { recursive: true });
const transcript = join(folder, sessionId + ".jsonl");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let parentUuid = null;
const save = (entry) => {
  fs.appendFileSync(transcript, JSON.stringify({ ...entry, parentUuid, sessionId, cwd: process.cwd(), timestamp: new Date().toISOString(), isSidechain: false }) + "\\n");
  parentUuid = entry.uuid;
};
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });
const assistant = (message, content) => {
  const uuid = randomUUID();
  const reply = { id: "msg_" + uuid, type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
  save({ type: "assistant", uuid, message: reply });
  write(frame({ type: "assistant", uuid, message: reply, user_message_uuid: message.uuid }));
};
const turn = (message) => {
  const text = JSON.stringify(message.message);
  save({ type: "user", uuid: message.uuid, message: message.message });
  const edit = ${EDIT_PATTERN}.exec(text)?.[1];
  if (edit) {
    assistant(message, [{ type: "tool_use", id: "toolu_edit", name: "Edit", input: { file_path: edit, old_string: "a", new_string: "b" } }]);
    fs.writeFileSync(edit, "changed by the Claude bot\\n");
    const uuid = randomUUID();
    const result = { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_edit", content: "Edited." }] };
    save({ type: "user", uuid, message: result });
    write(frame({ type: "user", uuid, message: result }));
  }
  const answer = edit ? "I changed the file." : "Hello.";
  assistant(message, [{ type: "text", text: answer }]);
  write(frame({ type: "result", subtype: "success", is_error: false, result: answer, uuid: randomUUID(), user_message_uuid: message.uuid, user_message_uuids: [message.uuid], terminal_reason: "completed", duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [] }));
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
    if (message.type === "control_request") write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "user") turn(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

const FAKE_CODEX = `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "codex-thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const threadId = params.threadId;
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      const edit = ${EDIT_PATTERN}.exec(text)?.[1];
      setTimeout(() => {
        if (edit) {
          const item = { type: "fileChange", id: "patch-" + turnId, changes: [{ path: edit, kind: { type: "update" }, diff: "" }], status: "inProgress" };
          write({ method: "item/started", params: { threadId, turnId, item } });
          fs.writeFileSync(edit, "changed by the Codex bot\\n");
          write({ method: "item/completed", params: { threadId, turnId, item: { ...item, status: "completed" } } });
        }
        const reply = { type: "agentMessage", id: "message-" + turnId, text: edit ? "I changed the file." : "Hello.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId, turnId, item: reply } });
        write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      }, 20);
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

const FAKE_AGY = `#!${process.execPath}
const fs = require("node:fs");
const NL = String.fromCharCode(10);
if (process.argv.includes("--version")) { process.stdout.write("1.5.15" + NL); process.exit(0); }
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const models = { availableModels: [{ modelId: "gemini-4-neon", name: "gemini-4-neon" }], currentModelId: "gemini-4-neon" };
let sessions = 0;
const update = (sessionId, value) => write({ method: "session/update", params: { sessionId, update: value } });
const finish = (message, sessionId, text) => {
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  write({ id: message.id, result: { stopReason: "end_turn" } });
};
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: { sessionId: "agy-" + process.pid + "-" + ++sessions, models } });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: { sessionId: params.sessionId, models } });
  if (message.method === "session/prompt") {
    const text = (params.prompt ?? []).map((block) => block.text ?? "").join("");
    const shell = ${SHELL_PATTERN}.exec(text)?.[1];
    if (shell) {
      const toolCallId = "shell-" + Date.now();
      const command = "cd " + shell + " && printf 'shell change' > src/app.txt";
      update(params.sessionId, { sessionUpdate: "tool_call", toolCallId, title: command, kind: "execute", status: "in_progress", rawInput: { command } });
      fs.writeFileSync(shell + "/src/app.txt", "shell change");
      update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput: { exitCode: 0 } });
      return finish(message, params.sessionId, "I ran the command.");
    }
    const edit = ${EDIT_PATTERN}.exec(text)?.[1];
    if (!edit) return finish(message, params.sessionId, "Hello.");
    const toolCallId = "edit-" + Date.now();
    update(params.sessionId, { sessionUpdate: "tool_call", toolCallId, title: "Edit " + edit, kind: "edit", status: "pending", locations: [{ path: edit }], rawInput: { file_path: edit } });
    fs.writeFileSync(edit, "changed by the Antigravity bot" + NL);
    update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    if (!text.includes("HOLD")) return finish(message, params.sessionId, "I changed the file.");
    const wait = setInterval(() => {
      if (!fs.existsSync(${HOLD_RELEASE})) return;
      clearInterval(wait);
      finish(message, params.sessionId, "I changed the file.");
    }, 50);
    return;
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

writeFileSync(join(fakeHost, "claude"), FAKE_CLAUDE, { mode: 0o755 });
writeFileSync(join(fakeHost, "codex"), FAKE_CODEX, { mode: 0o755 });
writeFileSync(agyPath, FAKE_AGY, { mode: 0o755 });

const node = execFileSync("/usr/bin/which", ["node"], { encoding: "utf8" }).trim();
const shim = (command: string, body: string) => {
  writeFileSync(join(bin, command), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, command), 0o755);
};
const fakeLog = join(root, "marion-code-fakes.jsonl");
shim("agy", `BUILDER_FAKE_LOG="${fakeLog}" exec "${process.execPath}" "${join(FAKES, "agy.ts")}" "$@"`);
shim("claude", `BUILDER_FAKE_LOG="${fakeLog}" exec "${node}" "${join(FAKES, "claude.cjs")}" "$@"`);
shim("codex", `BUILDER_FAKE_LOG="${fakeLog}" exec "${process.execPath}" "${join(FAKES, "codex.ts")}" "$@"`);
shim("gemini", "exit 1");
const searchPath = [bin, dirname(node), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
const serverEntry = [
  join(REPOSITORY, ".marion-build", "marion-code", "dist", "bin.mjs"),
  join(REPOSITORY, "marion-code", "apps", "server", "dist", "bin.mjs"),
].find((candidate) => existsSync(candidate));
if (!serverEntry) throw new Error("The Marion Code server is not built. Run bun run marion-code:stage first.");

const sessions = new SelfBuildSessions({
  connection: () => current.connection(),
  path: join(userData, "self-build-sessions.json"),
  heartbeatMs: 1_000,
});
const makeServer = () =>
  new MarionCodeService({
    dataDir: join(root, "marion-code"),
    serverEntryPath: serverEntry,
    spawner: nodeMarionCodeSpawner(node, { HOME: home }),
    launchPath: async () => searchPath,
    providerExecutable: (runtime) => {
      const command = join(bin, runtime === "antigravity" ? "agy" : runtime);
      return existsSync(command) ? command : null;
    },
    workingDirectory: root,
    readinessTimeoutMs: 60_000,
    changed: (status) => {
      if (status.state === "ready") sessions.ready();
    },
  });
let current = makeServer();
const servers = [current];
const clients: InstanceType<typeof MarionCodeClient>[] = [];
const client = () => {
  const made = new MarionCodeClient({ connect: () => current.connection(), reconnectDelaysMs: [200, 500] });
  clients.push(made);
  return made;
};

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

  constructor(cli: ClaudeCliInfo) {
    super();
    this.#real = new ClaudeAgentClient(cli);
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
        return providerSync(() => decoder({ data: [{ model: "claude-opus-5-5", displayName: "Claude" }] }));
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

function clientFor(provider: AgentProviderId, cli: AgentCliInfo): AgentClient {
  if (provider === "claude") return new ClaudeStandIn(cli);
  return requireProviderDriver(provider).createClient(cli, 10_000, NO_PROVIDER_CREDENTIALS);
}

const BOT_PROVIDERS: readonly AgentProviderId[] = ["claude", "codex", "antigravity"];
const MODELS: Readonly<Record<string, string>> = {
  claude: "claude-opus-5-5",
  codex: "gpt-6-luna",
  antigravity: "gemini-4-neon",
};

const OWNER_REPLIES: Readonly<Record<string, string>> = { claude: "OK from fake Claude", codex: "NOTED" };

function openService(selfBuildSessions: InstanceType<typeof SelfBuildSessions> | null) {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "antigravity",
    offProviders: AGENT_PROVIDERS.filter((provider) => !BOT_PROVIDERS.includes(provider)),
    busyMessageMode: () => "queue",
    clientFactory: clientFor,
    selfBuildSessions,
  });
  return { database, store, agents };
}

async function waitFor<T>(
  label: string,
  read: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs = 45_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

function repository(name: string): string {
  const folder = join(root, name);
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(join(folder, "src", "app.txt"), "a\n");
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Start");
  return execFileSync("/bin/sh", ["-c", "pwd -P"], { cwd: folder, encoding: "utf8" }).trim();
}

interface CaseReport {
  provider: string;
  cardStatus?: string;
  threadId?: string;
  threadInServer?: boolean;
  transcriptHasRequest?: boolean;
  ownerReply?: string | null;
  secondThreadId?: string;
  firstTranscriptKept?: boolean;
  secondTranscriptHasRequest?: boolean;
  afterOwnerThreadId?: string;
  afterOwnerTranscript?: boolean;
  transcriptItems?: string[];
}
const report: {
  cases: CaseReport[];
  reporterCards?: number;
  shellCard?: { status: string; threadId: string | null };
  queuedConversation?: string[];
  queuedAfterRestart?: { ownedThread: string; queuedThread: string; queuedTranscript: boolean };
  chatOnlyCards?: number;
  workspaceEditCards?: number;
  serverOff?: { pendingBeforeStart: number; threadAfterStart: boolean; cardStatus: string };
  restart?: { cardBefore: string; cardAfterRestart: string };
  passed: boolean;
  error?: string;
} = { cases: [], passed: false };

const main = openService(sessions);
const extraServices: ReturnType<typeof openService>[] = [];
let reloaded: InstanceType<typeof SelfBuildSessions> | null = null;
const { agents } = main;
const idle = (service: typeof agents, agentId: string) =>
  service
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
const cards = async (service: typeof agents, agentId: string): Promise<ConversationWorkRun[]> =>
  (await runCauseEffect(service.readConversation(agentId))).messages.flatMap((message) =>
    message.workRun ? [message.workRun] : [],
  );
const createBot = async (provider: AgentProviderId, name: string) => {
  const created = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Builds in a project repository.",
      avatarSeed: name.replaceAll(" ", "-"),
      avatarHue: null,
      provider,
      model: MODELS[provider] ?? "",
      initialMessage: "Say hello.",
    }),
  );
  await waitFor(`${name} to answer the first message`, () => idle(agents, created.id));
  return created;
};
const say = async (agentId: string, text: string) => {
  await runCauseEffect(agents.sendMessage({ agentId, text }));
  await waitFor(`the message "${text.slice(0, 40)}" to settle`, () => idle(agents, agentId));
};
const threadMessages = async (threadId: string): Promise<string[]> => {
  const items = await Effect.runPromise(client().transcript(threadId));
  return items.flatMap((item) =>
    item.type === "user_message" || item.type === "assistant_message" ? [`${item.type}: ${item.text ?? ""}`] : [],
  );
};
const transcriptText = async (threadId: string): Promise<string> => {
  const items = await Effect.runPromise(client().transcript(threadId));
  return items.map((item) => item.text ?? "").join("\n");
};

try {
  const status = await Effect.runPromise(current.ensureStarted());
  assert.equal(status.state, "ready", `Marion Code starts: ${status.error ?? ""}`);
  await runCauseEffect(agents.initialize());

  for (const provider of BOT_PROVIDERS) {
    const repo = repository(`repo-${provider}`);
    const bot = await createBot(provider, `${provider} builder`);
    const request = `Fix the app EDIT:${join(repo, "src", "app.txt")}`;
    await say(bot.id, request);
    const card = await waitFor(`the ${provider} work card to settle`, async () =>
      (await cards(agents, bot.id)).find((run) => run.folder === repo && run.status !== "running"),
    );
    const entry: CaseReport = { provider, cardStatus: card.status };
    report.cases.push(entry);
    assert.equal(card.status, "completed", `The ${provider} card ends as completed.`);
    assert.equal((await cards(agents, bot.id)).length, 1, `The ${provider} turn makes one card.`);
    assert.ok(card.marionCodeThreadId, `The ${provider} card names its Marion Code thread.`);
    const threadId = card.marionCodeThreadId;
    entry.threadId = threadId;
    await sessions.idle();
    entry.threadInServer = await waitFor(`the ${provider} thread in Marion Code`, () =>
      Effect.runPromise(client().threadExists(threadId)),
    );
    entry.transcriptHasRequest = await waitFor(`the ${provider} transcript`, async () =>
      (await transcriptText(threadId)).includes("Fix the app"),
    );
    await say(bot.id, `Fix it again EDIT:${join(repo, "src", "app.txt")}`);
    const next = await waitFor(`the second ${provider} card to settle`, async () =>
      (await cards(agents, bot.id)).find((run) => run.id !== card.id && run.status !== "running"),
    );
    assert.equal(next.status, "completed", `The second ${provider} card ends as completed.`);
    await sessions.idle();
    const nextThread = next.marionCodeThreadId ?? "";
    entry.secondThreadId = nextThread;
    if (provider === "antigravity") {
      assert.notEqual(nextThread, threadId, "A second Antigravity turn gets its own thread.");
      entry.firstTranscriptKept = await waitFor("the first Antigravity transcript to stay", async () =>
        (await transcriptText(threadId)).includes("Fix the app"),
      );
      entry.secondTranscriptHasRequest = await waitFor("the second Antigravity transcript", async () =>
        (await transcriptText(nextThread)).includes("Fix it again"),
      );
    } else {
      assert.equal(nextThread, threadId, `A second ${provider} turn stays in the same thread.`);
      entry.secondTranscriptHasRequest = await waitFor(`the second ${provider} turn in the transcript`, async () => {
        const text = await transcriptText(threadId);
        return text.includes("Fix the app") && text.includes("Fix it again");
      }).catch(async (error: unknown) => {
        const items = await Effect.runPromise(client().transcript(threadId));
        entry.transcriptItems = items.map((item) =>
          [item.type, item.status ?? "", item.text ?? item.message ?? item.failure?.message ?? ""]
            .join(" | ")
            .slice(0, 300),
        );
        throw error;
      });
    }
    await Effect.runPromise(
      client().dispatchMessage({
        threadId,
        messageId: randomUUID(),
        text: "Owner follow-up from Marion Code.",
        dispatchMode: { type: "start_immediately" },
        sender: "owner",
      }),
    );
    const expected = OWNER_REPLIES[provider] ?? "OK from fake";
    entry.ownerReply = await waitFor(
      `the ${provider} reply to the owner`,
      async () => ((await transcriptText(threadId)).includes(expected) ? expected : null),
      90_000,
    ).catch(async (error: unknown) => {
      const items = await Effect.runPromise(client().transcript(threadId));
      entry.transcriptItems = items.map((item) =>
        [item.type, item.status ?? "", item.text ?? item.message ?? item.failure?.message ?? ""]
          .join(" | ")
          .slice(0, 300),
      );
      throw error;
    });
    const ownerThread = await threadMessages(threadId);
    await say(bot.id, `Fix it once more EDIT:${join(repo, "src", "app.txt")}`);
    const third = await waitFor(`the ${provider} card after the owner continued to link its own thread`, async () => {
      await sessions.idle();
      return (await cards(agents, bot.id)).find(
        (run) =>
          run.id !== card.id &&
          run.id !== next.id &&
          run.status !== "running" &&
          run.marionCodeThreadId !== undefined &&
          run.marionCodeThreadId !== threadId,
      );
    });
    const thirdThread = third.marionCodeThreadId ?? "";
    entry.afterOwnerThreadId = thirdThread;
    assert.equal(third.status, "completed", `The ${provider} turn after the owner continued ends as completed.`);
    entry.afterOwnerTranscript = await waitFor(`the ${provider} turn after the owner in its own thread`, async () => {
      const text = await transcriptText(thirdThread);
      return text.includes("Fix it once more") && !text.includes("Fix the app");
    });
    assert.deepEqual(
      await threadMessages(threadId),
      ownerThread,
      `The ${provider} thread that the owner continued does not change.`,
    );
  }

  const shellRepo = repository("repo-shell");
  const shellBot = await createBot("antigravity", "shell builder");
  await say(shellBot.id, `Change it with a command SHELL:${shellRepo}`);
  const shellCard = await waitFor("the shell card to settle", async () =>
    (await cards(agents, shellBot.id)).find((run) => run.folder === shellRepo && run.status !== "running"),
  );
  report.shellCard = { status: shellCard.status, threadId: shellCard.marionCodeThreadId ?? null };
  assert.equal(shellCard.status, "completed", "A shell change in a project makes a completed card.");
  assert.ok(shellCard.marionCodeThreadId, "The shell card names its Marion Code thread.");

  const reporterRepo = repository("repo-reporter");
  const reporter = await createBot("antigravity", "reporter bot");
  await runCauseEffect(agents.updateAgent({ agentId: reporter.id, roleMode: "reporter" }));
  await say(reporter.id, `Change it EDIT:${join(reporterRepo, "src", "app.txt")}`);
  report.reporterCards = (await cards(agents, reporter.id)).length;
  assert.equal(report.reporterCards, 0, "A reporter bot makes no card.");

  const chatty = await createBot("antigravity", "chat bot");
  await say(chatty.id, "Just chat with me.");
  report.chatOnlyCards = (await cards(agents, chatty.id)).length;
  const workspace = main.store.get(chatty.id)?.workspacePath ?? "";
  writeFileSync(join(workspace, "notes.md"), "a\n");
  await say(chatty.id, `Write notes EDIT:${join(workspace, "notes.md")}`);
  report.workspaceEditCards = (await cards(agents, chatty.id)).length;
  assert.equal(report.chatOnlyCards, 0, "A chat-only turn makes no card.");
  assert.equal(report.workspaceEditCards, 0, "An edit in the bot workspace makes no card.");

  for (const open of clients) open.dispose();
  clients.length = 0;
  await Effect.runPromise(current.dispose());
  current = makeServer();
  servers.push(current);
  const offRepo = repository("repo-server-off");
  const offBot = await createBot("antigravity", "offline builder");
  await say(offBot.id, `Fix it offline EDIT:${join(offRepo, "src", "app.txt")}`);
  const offCard = await waitFor("the offline card", async () =>
    (await cards(agents, offBot.id)).find((run) => run.status !== "running"),
  );
  await sessions.idle();
  const pendingBeforeStart = sessions.pending().length;
  assert.ok(pendingBeforeStart > 0, "The session waits while Marion Code is off.");
  const restarted = await Effect.runPromise(current.ensureStarted());
  assert.equal(restarted.state, "ready");
  const offThread = offCard.marionCodeThreadId ?? "";
  const threadAfterStart = await waitFor("the offline session to register", async () => {
    await sessions.idle();
    return Effect.runPromise(client().threadExists(offThread));
  });
  report.serverOff = { pendingBeforeStart, threadAfterStart, cardStatus: offCard.status };

  const queuedRepo = repository("repo-queued-continued");
  const queuedBot = await createBot("claude", "queued claude builder");
  await say(queuedBot.id, `Fix the app EDIT:${join(queuedRepo, "src", "app.txt")}`);
  const queuedFirst = await waitFor("the first queued-case card", async () =>
    (await cards(agents, queuedBot.id)).find((run) => run.status !== "running"),
  ).catch(async (error: unknown) => {
    const conversation = await runCauseEffect(agents.readConversation(queuedBot.id));
    report.queuedConversation = conversation.messages.map(
      (message) => `${message.author}:${message.status}:${message.text.slice(0, 200)}`,
    );
    throw error;
  });
  const ownedThread = queuedFirst.marionCodeThreadId ?? "";
  await sessions.idle();
  await waitFor("the queued-case thread in Marion Code", () => Effect.runPromise(client().threadExists(ownedThread)));
  await Effect.runPromise(
    client().dispatchMessage({
      threadId: ownedThread,
      messageId: randomUUID(),
      text: "Owner follow-up before the restart.",
      dispatchMode: { type: "start_immediately" },
      sender: "owner",
    }),
  );
  await waitFor(
    "the owner reply before the restart",
    async () => (await transcriptText(ownedThread)).includes("OK from fake Claude"),
    90_000,
  );
  const ownedBefore = await threadMessages(ownedThread);
  for (const open of clients) open.dispose();
  clients.length = 0;
  await Effect.runPromise(current.dispose());
  current = makeServer();
  servers.push(current);
  await say(queuedBot.id, `Fix it after the owner EDIT:${join(queuedRepo, "src", "app.txt")}`);
  const queuedCard = await waitFor("the queued card", async () =>
    (await cards(agents, queuedBot.id)).find((run) => run.id !== queuedFirst.id && run.status !== "running"),
  );
  await sessions.idle();
  assert.ok(
    sessions.pending().some((entry) => entry.runId === queuedCard.id),
    "The turn waits in the queue file while Marion Code is off.",
  );
  sessions.dispose();
  const restartedSessions = new SelfBuildSessions({
    connection: () => current.connection(),
    path: join(userData, "self-build-sessions.json"),
    heartbeatMs: 1_000,
  });
  await restartedSessions.load();
  reloaded = restartedSessions;
  const third = openService(restartedSessions);
  extraServices.push(third);
  await runCauseEffect(third.agents.initialize());
  const queuedStatus = await Effect.runPromise(current.ensureStarted());
  assert.equal(queuedStatus.state, "ready");
  restartedSessions.ready();
  const linked = await waitFor("the queued card to link its own thread after the restart", async () => {
    await restartedSessions.idle();
    const card = (await cards(third.agents, queuedBot.id)).find((run) => run.id === queuedCard.id);
    return card?.marionCodeThreadId !== undefined && card.marionCodeThreadId !== ownedThread ? card : null;
  });
  const queuedThread = linked.marionCodeThreadId ?? "";
  await waitFor("the queued thread in Marion Code", () => Effect.runPromise(client().threadExists(queuedThread)));
  report.queuedAfterRestart = {
    ownedThread,
    queuedThread,
    queuedTranscript: await waitFor("the queued turn in its own thread", async () =>
      (await transcriptText(queuedThread)).includes("Fix it after the owner"),
    ),
  };
  assert.deepEqual(await threadMessages(ownedThread), ownedBefore, "The owner's thread does not change.");

  const holdRepo = repository("repo-restart");
  const holdBot = await createBot("antigravity", "restart builder");
  await runCauseEffect(
    agents.sendMessage({ agentId: holdBot.id, text: `Hold on EDIT:${join(holdRepo, "src", "app.txt")} HOLD` }),
  );
  const running = await waitFor("the held card to run", async () =>
    (await cards(agents, holdBot.id)).find((run) => run.status === "running"),
  );
  const second = openService(null);
  await runCauseEffect(second.agents.initialize());
  const after = (await cards(second.agents, holdBot.id)).find((run) => run.id === running.id);
  report.restart = { cardBefore: running.status, cardAfterRestart: after?.status ?? "missing" };
  assert.notEqual(report.restart.cardAfterRestart, "running", "A restart does not leave the card running.");
  assert.notEqual(report.restart.cardAfterRestart, "missing", "The card stays after a restart.");
  writeFileSync(releaseFile, "");
  await runCauseEffect(second.agents.stop()).catch(() => undefined);
  second.database.close();

  for (const entry of report.cases) {
    assert.equal(entry.threadInServer, true, `${entry.provider}: the thread is in Marion Code.`);
    assert.equal(entry.transcriptHasRequest, true, `${entry.provider}: the thread shows the request.`);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  writeFileSync(releaseFile, "");
  await runCauseEffect(agents.stop()).catch(() => undefined);
  main.database.close();
  sessions.dispose();
  reloaded?.dispose();
  for (const extra of extraServices) {
    await runCauseEffect(extra.agents.stop()).catch(() => undefined);
    extra.database.close();
  }
  for (const open of clients) open.dispose();
  for (const server of servers) await Effect.runPromise(server.dispose());
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (process.env.BUILDER_E2E_KEEP === "1") process.stdout.write(`Kept ${root}\n`);
  else rmSync(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
