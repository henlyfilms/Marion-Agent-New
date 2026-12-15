import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentEvent,
  isAgentEvent,
  isAgentRuntimeSnapshot,
  LIVE_TOOL_COMMAND_LIMIT,
  LIVE_TOOL_OUTPUT_LIMIT,
  type LiveToolProgress,
} from "@marion/contracts/ipc";
import { containsSecret } from "@marion/logging";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { AgentCliInfo } from "../src/backend/cli";
import {
  type AppServerNotification,
  type AppServerRequest,
  getRecord,
  getString,
  type RequestId,
  type ResponseDecoder,
  type ThreadItem,
} from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/live-tool-progress-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-live-tool-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeAgy = join(root, "antigravity", "1.5.15", "bin", "antigravity");
const release = join(root, "release");
const SECRET = `ghp_${"A1b2C3d4E5".repeat(4).slice(0, 36)}`;

process.env.HOME = home;
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.MARION_ANTIGRAVITY_PATH = fakeAgy;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { NO_PROVIDER_CREDENTIALS, requireProviderDriver } = await import("../src/backend/provider-drivers");

const FAKE_AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const NL = String.fromCharCode(10);
const RELEASE = ${JSON.stringify(release)};
if (process.argv[2] === "--version") { process.stdout.write("1.5.15" + NL); process.exit(0); }
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const update = (sessionId, body) => write({ method: "session/update", params: { sessionId, update: body } });
const models = { availableModels: [{ modelId: "gemini-flash", name: "gemini-flash" }], currentModelId: "gemini-flash" };
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: { sessionId: "agy-" + process.pid + "-" + ++sessions, models } });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: { sessionId: params.sessionId, models } });
  if (message.method === "session/prompt") {
    const text = JSON.stringify(params.prompt ?? "");
    if (!text.includes("RUN-TOOLS")) {
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "acp-1", title: "Shell", kind: "execute", status: "in_progress", rawInput: { command: "ls -la /workspace" } });
    update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId: "acp-1", status: "in_progress", rawOutput: { output: "total 8" + NL + "drwxr-xr-x  src" } });
    const timer = setInterval(() => {
      if (!fs.existsSync(RELEASE)) return;
      clearInterval(timer);
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Finished." } });
      write({ id: message.id, result: { stopReason: "end_turn" } });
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

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

type InjectedParams = { item: ThreadItem } | { itemId: string; delta: string };

const liveTurn: { threadId: string | null; turnId: string | null } = { threadId: null, turnId: null };
const clients: ProviderStandIn[] = [];

class ProviderStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "antigravity";
  readonly #real: AgentClient;

  constructor(cli: AgentCliInfo) {
    super();
    clients.push(this);
    this.#real = requireProviderDriver("antigravity").createClient(cli, 10_000, NO_PROVIDER_CREDENTIALS);
    this.#real.on("notification", (notification) => {
      if (notification.method === "turn/started") {
        liveTurn.threadId = getString(notification.params, "threadId");
        liveTurn.turnId = getString(getRecord(notification.params, "turn"), "id");
      }
      this.emit("notification", notification);
    });
    this.#real.on("request", (request) => this.emit("request", request));
    this.#real.on("diagnostic", (message, origin) => this.emit("diagnostic", message, origin));
    this.#real.once("exit", (error) => this.emit("exit", error));
  }

  inject(method: string, params: InjectedParams): void {
    assert.ok(liveTurn.threadId && liveTurn.turnId, "A turn runs before a tool event is sent.");
    this.emit("notification", { method, params: { threadId: liveTurn.threadId, turnId: liveTurn.turnId, ...params } });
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

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
    return this.#real.request(method, params, decoder, timeoutMs);
  }

  notify(method: string, params?: unknown): void {
    this.#real.notify(method, params);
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

type ProgressEvent = Extract<AgentEvent, { type: "turn-progress" }>;

interface Report {
  acp?: { command: string; output: string; snapshotTool: LiveToolProgress | null };
  codex?: { emptyOutput: string; deltas: number; eventsDuringDeltas: number; finalOutput: string; status: string };
  claude?: { command: string; output: string; status: string };
  bounds?: { command: number; output: number; secretShown: boolean };
  afterTurn?: { snapshotEntries: number };
  invalidEvents: number;
  passed: boolean;
  error?: string;
}

const report: Report = { invalidEvents: 0, passed: false };
const progress: Array<{ at: number; event: ProgressEvent }> = [];

await mkdir(join(root, "antigravity", "1.5.15", "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "antigravity",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
  busyMessageMode: () => "queue",
  clientFactory: (_provider, cli) => new ProviderStandIn(cli),
});
agents.on("event", (event) => {
  if (!isAgentEvent(event)) report.invalidEvents += 1;
  if (event.type === "turn-progress") progress.push({ at: Date.now(), event });
});
const lastTool = (id: string) => progress.findLast((entry) => entry.event.tool?.id === id)?.event.tool;
const client = () => {
  const found = clients.at(-1);
  assert.ok(found, "The provider client runs.");
  return found;
};
const snapshotTool = (agentId: string) => {
  const snapshot = agents.getRuntimeSnapshot();
  assert.ok(isAgentRuntimeSnapshot(snapshot), "The runtime snapshot is valid.");
  return snapshot.turnProgress?.find((entry) => entry.agentId === agentId)?.tool ?? null;
};

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Live tools",
      description: "Shows the command that runs now.",
      avatarSeed: "live-tools",
      avatarHue: null,
      provider: "antigravity",
      model: "gemini-flash",
      initialMessage: "Start.",
    }),
  );
  await waitFor("the first turn to end", () =>
    agents.listQueue(agent.id).deliveries.every((delivery) => delivery.status === "completed"),
  );
  liveTurn.threadId = null;
  liveTurn.turnId = null;
  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "RUN-TOOLS now." }));

  const acp = await waitFor("the ACP tool output", () => {
    const tool = lastTool("acp-1");
    return tool?.output.includes("drwxr-xr-x") ? tool : null;
  });
  assert.equal(acp.command, "ls -la /workspace");
  assert.equal(acp.status, "running");
  assert.ok(Number.isFinite(Date.parse(acp.startedAt)));
  const restored = snapshotTool(agent.id);
  assert.equal(restored?.id, "acp-1", "The snapshot returns the running tool after a reload.");
  assert.equal(restored?.output, acp.output);
  report.acp = { command: acp.command, output: acp.output, snapshotTool: restored };

  client().inject("item/started", {
    item: { id: "codex-1", type: "commandExecution", command: "bun test --watch", status: "inProgress" },
  });
  const started = await waitFor("the Codex command", () => lastTool("codex-1"));
  assert.equal(started.command, "bun test --watch");
  assert.equal(started.output, "", "A command without output gives an empty output.");
  const deltaStart = Date.now();
  const DELTAS = 60;
  for (let index = 0; index < DELTAS; index += 1) {
    client().inject("item/commandExecution/outputDelta", { itemId: "codex-1", delta: `line ${index}\n` });
    await pause(10);
  }
  await waitFor("the last Codex line", () => lastTool("codex-1")?.output.endsWith(`line ${DELTAS - 1}`));
  const deltaEvents = progress.filter((entry) => entry.at >= deltaStart && entry.event.tool?.id === "codex-1");
  const seconds = Math.max(1, (Date.now() - deltaStart) / 1000);
  assert.ok(
    deltaEvents.length <= Math.ceil(seconds * 4) + 1,
    `The output is throttled: ${deltaEvents.length} events in ${seconds.toFixed(2)} s.`,
  );
  client().inject("item/completed", {
    item: {
      id: "codex-1",
      type: "commandExecution",
      command: "bun test --watch",
      status: "completed",
      aggregatedOutput: "12 pass\n0 fail",
    },
  });
  const codexDone = await waitFor("the Codex command to end", () => {
    const tool = lastTool("codex-1");
    return tool?.status === "done" ? tool : null;
  });
  assert.equal(codexDone.output, "12 pass\n0 fail");
  report.codex = {
    emptyOutput: started.output,
    deltas: DELTAS,
    eventsDuringDeltas: deltaEvents.length,
    finalOutput: codexDone.output,
    status: codexDone.status,
  };

  client().inject("item/started", {
    item: { id: "claude-1", type: "toolCall", name: "Bash", command: "git status --short", status: "inProgress" },
  });
  await waitFor("the Claude command", () => lastTool("claude-1")?.status === "running");
  client().inject("item/completed", {
    item: {
      id: "claude-1",
      type: "toolCall",
      name: "Bash",
      command: "git status --short",
      status: "completed",
      output: " M src/app.ts",
    },
  });
  const claude = await waitFor("the Claude command to end", () => {
    const tool = lastTool("claude-1");
    return tool?.status === "done" ? tool : null;
  });
  assert.equal(claude.command, "git status --short");
  assert.equal(claude.output, " M src/app.ts");
  report.claude = { command: claude.command, output: claude.output, status: claude.status };

  const longOutput = `${"x".repeat(20_000)}\ntoken ${SECRET}\nend`;
  assert.ok(containsSecret(`token ${SECRET}`), "The test secret is a known secret format.");
  client().inject("item/started", {
    item: { id: "big-1", type: "commandExecution", command: `echo ${"y".repeat(10_000)}`, status: "inProgress" },
  });
  client().inject("item/completed", {
    item: {
      id: "big-1",
      type: "commandExecution",
      command: `echo ${"y".repeat(10_000)}`,
      status: "completed",
      aggregatedOutput: longOutput,
    },
  });
  const big = await waitFor("the long command", () => {
    const tool = lastTool("big-1");
    return tool?.status === "done" ? tool : null;
  });
  assert.ok(big.command.length <= LIVE_TOOL_COMMAND_LIMIT);
  assert.ok(big.output.length <= LIVE_TOOL_OUTPUT_LIMIT);
  assert.ok(big.output.endsWith("end"), "The output keeps its tail.");
  assert.ok(!big.output.includes(SECRET), "The output hides secrets.");
  report.bounds = { command: big.command.length, output: big.output.length, secretShown: big.output.includes(SECRET) };

  writeFileSync(release, "");
  await waitFor("the turn to end", () =>
    agents.listQueue(agent.id).deliveries.every((delivery) => delivery.status === "completed"),
  );
  await waitFor("the snapshot to drop the turn", () => snapshotTool(agent.id) === null);
  report.afterTurn = { snapshotEntries: agents.getRuntimeSnapshot().turnProgress?.length ?? 0 };
  assert.equal(report.invalidEvents, 0, "Every event is valid.");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch((error: unknown) => {
    process.stderr.write(`Could not stop the agents: ${String(error)}\n`);
  });
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
