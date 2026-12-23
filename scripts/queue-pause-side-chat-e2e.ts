import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, defaultProviderModel } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import type { HostMemory } from "../src/backend/host-memory";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";

const OUT = resolve(import.meta.dirname, "../.marion-build/queue-pause-side-chat-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-queue-pause-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const processLog = join(root, "claude.jsonl");
const claudeExecutable = join(root, "claude");
const CLAUDE_MODEL = defaultProviderModel("claude");

process.env.HOME = home;
process.env.MARION_CLAUDE_PATH = claudeExecutable;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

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
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const log = (entry) => fs.appendFileSync(${JSON.stringify(processLog)}, JSON.stringify({ pid: process.pid, at: Date.now(), ...entry }) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const result = (text, failed = false) => {
  write({ type: "assistant", message: { id: "msg_" + randomUUID(), type: "message", role: "assistant", model: ${JSON.stringify(CLAUDE_MODEL)},
    content: [{ type: "text", text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
  write({ type: "result", subtype: failed ? "error_during_execution" : "success", is_error: failed, result: text, session_id: sessionId, uuid: randomUUID(),
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: { ${JSON.stringify(CLAUDE_MODEL)}: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0, costUSD: 0, webSearchRequests: 0, contextWindow: 200000, maxOutputTokens: 32000 } },
    permission_denials: [], ...(failed ? { errors: [text || "Interrupted."] } : {}) });
};
let running = null;
const turn = (message) => {
  const text = JSON.stringify(message.message?.content ?? "");
  log({ event: "turn", text, args });
  if (text.includes("<side_question>")) return result("Side answer.");
  if (text.includes("FAIL-TURN")) return result("The stand-in failed.", true);
  const slow = text.match(/SLOW-(\\d+)/);
  if (!slow) return result("Done.");
  const release = join(${JSON.stringify(root)}, "release-" + slow[1]);
  running = setInterval(() => {
    if (!fs.existsSync(release)) return;
    clearInterval(running);
    running = null;
    result("Slow done.");
  }, 25);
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
    if (message.type === "control_request") {
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
      if (message.request?.subtype === "interrupt" && running) {
        clearInterval(running);
        running = null;
        result("", true);
      }
    }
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

  releaseQuietBackgroundThreads() {
    return this.#real.releaseQuietBackgroundThreads();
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

const memory: HostMemory = {
  level: () => "ok",
  turnLimit: () => 8,
  reserveTurn: () => () => {},
  subscribe: () => () => {},
  hostedPlan: false,
};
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

interface LoggedTurn {
  text: string;
  args: string[];
}

function turns(): LoggedTurn[] {
  if (!existsSync(processLog)) return [];
  return readFileSync(processLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const entry = JSON.parse(line);
      if (!isDynamicRecord(entry) || typeof entry.text !== "string") return [];
      const args = Array.isArray(entry.args) ? entry.args.filter((arg) => typeof arg === "string") : [];
      return [{ text: entry.text, args }];
    });
}

const sideTurn = (turn: LoggedTurn) => turn.text.includes("<side_question>");
const chatText = () =>
  turns()
    .filter((turn) => !sideTurn(turn))
    .map((turn) => turn.text)
    .join("\n");
const timesSent = (text: string) => chatText().split(text).length - 1;

interface Report {
  steps: Array<{ name: string; detail?: unknown }>;
  passed: boolean;
  error?: string;
}
const report: Report = { steps: [], passed: false };
const step = (name: string, detail?: unknown) => report.steps.push({ name, detail });

function open() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    hostMemory: memory,
    preferredProvider: "claude",
    busyMessageMode: () => "queue",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
    clientFactory: (_provider, cli) => new ClaudeStandIn(cli),
  });
  return { database, store, agents };
}

await writeFile(claudeExecutable, STAND_IN_CLAUDE, { mode: 0o755 });
let host = open();

try {
  await runCauseEffect(host.agents.initialize());
  const agent = await runCauseEffect(
    host.agents.createAgent({
      name: "Queue pause",
      description: "Checks the queue and the side chat.",
      avatarSeed: "queue-pause",
      avatarHue: null,
      initialMessage: "Hello.",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  const queue = () => host.agents.listQueue(agent.id).deliveries;
  const byText = (text: string) => queue().find((delivery) => delivery.text === text);
  const status = (text: string) => byText(text)?.status;
  const idOf = (text: string) => {
    const delivery = byText(text);
    assert.ok(delivery, `${text} is in the queue.`);
    return delivery.id;
  };
  const brief = () => queue().map((item) => `${item.text}:${item.status}${item.held ? ":held" : ""}`);
  const settled = () => !queue().some((item) => ["starting", "running"].includes(item.status));
  const idle = () => settled() && !queue().some((item) => item.status === "queued");
  const send = (text: string) => runCauseEffect(host.agents.sendMessage({ agentId: agent.id, text }));
  const pause = (paused: boolean, deliveryId?: string) =>
    runCauseEffect(
      host.agents.setQueuePaused({ agentId: agent.id, paused, ...(deliveryId === undefined ? {} : { deliveryId }) }),
    );
  const release = (number: number) => writeFileSync(join(root, `release-${number}`), "");
  const startSlow = async (number: number) => {
    await send(`SLOW-${number} turn.`);
    await waitFor(`slow turn ${number}`, () => turns().some((turn) => turn.text.includes(`SLOW-${number} turn.`)));
    await waitFor(`slow turn ${number} to run`, () => status(`SLOW-${number} turn.`) === "running");
  };
  const conversation = () => runCauseEffect(host.agents.readConversation(agent.id));
  const stopTurn = async () => {
    const { activeTurnId } = await conversation();
    assert.ok(activeTurnId, "A turn runs.");
    await runCauseEffect(host.agents.interrupt(agent.id, activeTurnId));
  };
  const once = (...texts: string[]) => {
    for (const text of texts) assert.equal(timesSent(text), 1, `${text} reached the agent one time.`);
  };
  await waitFor("the first turn to end", idle);

  await startSlow(1);
  for (const text of ["Order one.", "Order two.", "Order three."]) await send(text);
  await runCauseEffect(
    host.agents.reorderQueue({
      agentId: agent.id,
      deliveryIds: [idOf("Order three."), idOf("Order one."), idOf("Order two.")],
    }),
  );
  release(1);
  await waitFor("the ordered messages", idle);
  const sent = chatText();
  assert.ok(sent.indexOf("Order three.") < sent.indexOf("Order one."), "The moved message goes first.");
  assert.ok(sent.indexOf("Order one.") < sent.indexOf("Order two."), "The other messages keep their order.");
  once("Order one.", "Order two.", "Order three.");
  step("the queue keeps the new order", brief());

  await startSlow(2);
  await send("Paused one.");
  await send("Paused two.");
  await pause(true);
  await send("Joins the pause.");
  assert.equal(byText("Joins the pause.")?.held, true, "A message sent to a busy agent joins the paused queue.");
  release(2);
  await waitFor("the slow turn to end", settled);
  await new Promise((done) => setTimeout(done, 300));
  for (const text of ["Paused one.", "Paused two.", "Joins the pause."])
    assert.equal(status(text), "queued", `${text} waits.`);
  assert.ok(!host.agents.hasActiveWork().includes("queued-delivery"), "Paused messages do not count as work.");
  await send("Sent while idle.");
  await waitFor("the direct message", () => status("Sent while idle.") === "completed");
  assert.equal(status("Paused one."), "queued", "A direct message does not release the queue.");
  step("pause holds the queue", brief());

  await runCauseEffect(host.agents.stop());
  host.database.close();
  host = open();
  await runCauseEffect(host.agents.initialize());
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(
    queue()
      .filter((item) => item.status === "queued")
      .map((item) => [item.text, item.held]),
    [
      ["Paused one.", true],
      ["Paused two.", true],
      ["Joins the pause.", true],
    ],
    "The pause and the order survive a restart.",
  );
  assert.equal(timesSent("Paused one."), 0, "No paused message ran after the restart.");
  step("pause survives a restart", brief());

  await pause(false, idOf("Paused two."));
  await waitFor("the released message", () => status("Paused two.") === "completed");
  assert.equal(status("Paused one."), "queued", "Send now releases only one message.");
  await pause(false);
  await waitFor("the resumed queue", idle);
  once("Paused one.", "Paused two.", "Joins the pause.", "Sent while idle.");
  const order = async () => (await conversation()).messages.map((message) => message.text);
  const chatOrder = await order();
  const chatPlace = (text: string) => {
    const place = chatOrder.indexOf(text);
    assert.ok(place >= 0, `${text} is in the chat.`);
    return place;
  };
  assert.ok(
    chatPlace("Sent while idle.") < chatPlace("Paused two."),
    "A released message goes to the end of the chat.",
  );
  assert.ok(chatPlace("Paused two.") < chatPlace("Paused one."), "The chat shows the messages as they were sent.");
  assert.ok(chatPlace("Paused one.") < chatPlace("Joins the pause."), "Resume keeps the order of the queue.");
  step("send now and resume", brief());

  await startSlow(3);
  await send("After the stop.");
  await stopTurn();
  await waitFor("the message after the stop", () => status("After the stop.") === "completed");
  assert.equal(status("SLOW-3 turn."), "interrupted", "Stop ended the running turn.");
  once("After the stop.");
  await startSlow(4);
  await send("Paused at the stop.");
  await pause(true);
  await stopTurn();
  await waitFor("the stopped turn", settled);
  assert.equal(status("Paused at the stop."), "queued", "Stop keeps a paused message.");
  await pause(false);
  await waitFor("the message after the resume", idle);
  once("Paused at the stop.");
  step("stop keeps the queue", brief());

  await startSlow(5);
  await send("FAIL-TURN now.");
  await waitFor("the failing message", () => status("FAIL-TURN now.") === "queued");
  await pause(true);
  release(5);
  await waitFor("the slow turn to end", settled);
  await pause(false, idOf("FAIL-TURN now."));
  await send("After the failure.");
  await waitFor("the failed turn", () => !["queued", "starting", "running"].includes(status("FAIL-TURN now.") ?? ""));
  await waitFor("the message after the failure", () => status("After the failure.") === "completed");
  once("After the failure.");
  step("a failed turn keeps the queue", brief());

  await startSlow(6);
  await send("Waits for the restart.");
  await runCauseEffect(host.agents.stop());
  host.database.close();
  release(6);
  host = open();
  await runCauseEffect(host.agents.initialize());
  await waitFor("the queue after the restart", () => status("Waits for the restart.") === "completed");
  await waitFor("the queue to settle", idle);
  once("Waits for the restart.");
  const reopened = (await order()).filter((text) => /^(Sent while idle|Paused|Joins)/.test(text));
  assert.deepEqual(
    reopened,
    ["Sent while idle.", "Paused two.", "Paused one.", "Joins the pause.", "Paused at the stop."],
    "The chat keeps that order after a restart.",
  );
  step("a restart sends a queued message one time", brief());

  await startSlow(7);
  await send("Waits beside the side chat.");
  const before = await conversation();
  const queueBefore = JSON.stringify(queue());
  const memoriesBefore = JSON.stringify(host.agents.listMemories(agent.id));
  const ask = (question: string, earlier: Array<{ question: string; answer: string }>) =>
    runCauseEffect(host.agents.askSideQuestion({ agentId: agent.id, question, earlier }));
  assert.equal(await ask("What did I ask first?", []), "Side answer.");
  assert.equal(
    await ask("And after that?", [{ question: "What did I ask first?", answer: "Side answer." }]),
    "Side answer.",
  );
  const after = await conversation();
  assert.equal(after.activeTurnId, before.activeTurnId, "The running turn goes on.");
  assert.equal(JSON.stringify(after.messages), JSON.stringify(before.messages), "The conversation is unchanged.");
  assert.equal(JSON.stringify(queue()), queueBefore, "The queue is unchanged.");
  assert.equal(JSON.stringify(host.agents.listMemories(agent.id)), memoriesBefore, "The memory is unchanged.");
  const asked = turns().filter(sideTurn);
  assert.equal(asked.length, 2, "Each side question is one separate turn.");
  assert.ok(asked[0]?.text.includes("Order one."), "The side chat knows the conversation.");
  assert.ok(asked[1]?.text.includes("<earlier_side_questions>"), "The side chat knows its own earlier turns.");
  for (const { args } of asked) assert.ok(args.includes("--tools="), "The side chat starts with no tools.");
  const usage = host.database.connection
    .prepare("SELECT count(*) AS total FROM agent_usage_records WHERE session_id LIKE 'side-question:%'")
    .get();
  assert.ok(Number(usage?.total) > 0, "The usage of the side chat is recorded.");
  release(7);
  await waitFor("the turn beside the side chat", idle);
  once("Waits beside the side chat.");
  assert.ok(!chatText().includes("What did I ask first?"), "The agent's own session never got the side question.");
  step("a side chat leaves the running turn alone", { args: asked[0]?.args });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  step("failed", {
    turns: turns().map(({ text }) => text.slice(0, 200)),
    queue: host.agents
      .listAgents()
      .map((agent) => host.agents.listQueue(agent.id).deliveries.map((item) => `${item.text}:${item.status}`)),
  });
  process.exitCode = 1;
} finally {
  await runCauseEffect(host.agents.stop()).catch(() => {});
  host.database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
