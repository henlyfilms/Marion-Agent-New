import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  composedCustomModelId,
  DEFAULT_WORKLOAD_SETTINGS,
  type MemoryPressureLevel,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { CustomProviderConfig } from "../src/backend/opencode-config";
import { type AppServerNotification, getArray, getRecord, getString, isRecord } from "../src/backend/protocol";
import { runTurn, startThread } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/ollama-orchestration-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-ollama-orchestration-"));
const home = join(root, "home");
const fakeCodex = join(root, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { modelWorkload } = await import("../src/backend/agent/local-model-load");
const { AgentStore } = await import("../src/backend/agent-store");
const { withAutomaticOllama } = await import("../src/backend/automatic-ollama");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { ollamaInUse } = await import("../src/backend/ollama-activity");
const { OllamaAgentClient } = await import("../src/backend/ollama-client");
const { ollamaServerAddress } = await import("../src/backend/ollama-server");
const { LocalRamGuard } = await import("../src/main/local-memory/local-ram-guard");
const { ollamaModelsReader } = await import("../src/main/local-memory/ollama-models");
const { ollamaModelUnloader, otherOllamaClients } = await import("../src/main/local-memory/ollama-unload");

const CHAT_MODEL = "qwen3:8b";
const IDLE_MODEL = "idle-giant:27b";
const PLAIN_MODEL = "plain:1b";
const HOUR = 60 * 60_000;

const FAKE_CODEX = `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let buffer = "";
let threads = 0;
let turns = 0;
const results = {
  "initialize": {},
  "account/read": { account: { type: "chatgpt", email: "codex@example.com" } },
  "account/rateLimits/read": { rateLimits: { limitId: "codex", primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 4102444800 }, secondary: null }, rateLimitsByLimitId: null },
  "model/list": { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] },
  "plugin/list": { marketplaces: [] },
  "config/read": { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] },
  "config/batchWrite": {},
  "thread/unsubscribe": { status: "Unsubscribed" },
  "thread/turns/list": { data: [], nextCursor: null },
  "thread/items/list": { data: [], nextCursor: null },
};
const answer = ({ id, method, params }) => {
  if (results[method]) return write({ id, result: results[method] });
  if (method === "thread/start") return write({ id, result: { thread: { id: "thread-" + ++threads, turns: [] } } });
  if (method === "thread/resume" || method === "thread/read") return write({ id, result: { thread: { id: params.threadId, turns: [] } } });
  if (method !== "turn/start") return write({ id, error: { code: -32601, message: "Method not found: " + method } });
  const turnId = "turn-" + ++turns;
  const threadId = params.threadId;
  write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "Cloud answer.", phase: "final_answer" } } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop();
  for (const line of lines) if (line) { const message = JSON.parse(line); if (message.method && message.id !== undefined) answer(message); }
});
process.stdin.on("end", () => process.exit(0));
`;

interface SentMessage {
  role: string;
  content: string;
  toolCalls: string[];
  toolName: string | null;
}

interface SentChat {
  model: string;
  keepAlive: unknown;
  tools: number;
  messages: SentMessage[];
}

const checks: { name: string; passed: boolean; detail?: unknown }[] = [];
function check(name: string, passed: boolean, detail?: unknown): void {
  checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
  assert.ok(passed, detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 15));
  }
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const fake: {
  online: boolean;
  unloadWorks: boolean;
  expiryMoves: number;
  loaded: Map<string, string>;
  unloads: string[];
  chats: SentChat[];
  aborted: number;
  refusals: number;
} = {
  online: false,
  unloadWorks: true,
  expiryMoves: 0,
  loaded: new Map(),
  unloads: [],
  chats: [],
  aborted: 0,
  refusals: 0,
};
const gates = new Map<string, () => void>();
const opened = new Set<string>();
function open(gate: string): void {
  opened.add(gate);
  gates.get(gate)?.();
}
function gate(name: string): Promise<void> {
  return opened.has(name) ? Promise.resolve() : new Promise((done) => gates.set(name, done));
}

async function bodyOf(request: IncomingMessage): Promise<DynamicRecord> {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(Buffer.from(part));
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  return isRecord(body) ? body : {};
}

function sentChat(body: DynamicRecord): SentChat {
  return {
    model: getString(body, "model") ?? "",
    keepAlive: body.keep_alive,
    tools: getArray(body, "tools").length,
    messages: getArray(body, "messages").map((message) => ({
      role: getString(message, "role") ?? "",
      content: getString(message, "content") ?? "",
      toolCalls: getArray(message, "tool_calls").map((call) => getString(getRecord(call, "function"), "name") ?? ""),
      toolName: getString(message, "tool_name"),
    })),
  };
}

async function answerChat(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const chat = sentChat(await bodyOf(request));
  fake.chats.push(chat);
  response.on("close", () => {
    if (!response.writableFinished) fake.aborted += 1;
  });
  const last = chat.messages.at(-1);
  const text = last?.content ?? "";
  if (text.includes("FAIL-ONCE") && fake.refusals === 0) {
    fake.refusals += 1;
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "the model runner has unexpectedly stopped" }));
    return;
  }
  if (chat.model === PLAIN_MODEL && chat.tools > 0) {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: `registry.ollama.ai/library/${chat.model} does not support tools` }));
    return;
  }
  fake.loaded.set(chat.model, new Date(Date.now() + 90_000).toISOString());
  if (text.includes("HANG-FIRST")) return;
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  const line = (
    content: string,
    rest: { tool_calls?: { function: { name: string; arguments: DynamicRecord } }[] } = {},
  ) =>
    response.write(
      `${JSON.stringify({ model: chat.model, message: { role: "assistant", content, ...rest }, done: false })}\n`,
    );
  const finish = (content: string) =>
    response.end(
      `${JSON.stringify({ model: chat.model, message: { role: "assistant", content }, done: true, prompt_eval_count: 10, eval_count: 3 })}\n`,
    );
  if (last?.role === "user" && text.includes("USE-TOOL") && chat.tools > 0) {
    line("I look at the team.", { tool_calls: [{ function: { name: "list_agents", arguments: {} } }] });
    finish("");
    return;
  }
  if (last?.role === "tool" && chat.messages.some((message) => message.content.includes("HANG-AFTER-TOOL"))) {
    if (!chat.messages.some((message) => message.content.includes("After the restart"))) return;
  }
  if (text.includes("HANG-LATER")) {
    line("Part one.");
    return;
  }
  if (text.includes("LONG-ANSWER")) {
    for (let part = 0; part < 20; part += 1) {
      line(`${part} `);
      await pause(50);
    }
    finish("end.");
    return;
  }
  const held = /WAIT-([a-z0-9-]+)/u.exec(text)?.[1];
  if (held) {
    line("Working.");
    await gate(held);
  }
  finish(held ? " Ready." : "Local answer.");
}

const server = createServer((request, response) => {
  if (!fake.online) {
    request.socket.destroy();
    return;
  }
  const json = (value: unknown) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.url === "/api/tags")
    return json({ models: [CHAT_MODEL, IDLE_MODEL, PLAIN_MODEL].map((name) => ({ name, model: name })) });
  if (request.url === "/api/ps") {
    fake.expiryMoves += 1;
    return json({
      models: [...fake.loaded].map(([name, expires]) => ({
        name,
        model: name,
        size: 8_000_000_000,
        size_vram: 8_000_000_000,
        expires_at:
          expires === "moving" ? new Date(Date.now() + HOUR + fake.expiryMoves * 1_000).toISOString() : expires,
        context_length: 8_192,
      })),
    });
  }
  if (request.url === "/api/generate") {
    void bodyOf(request).then((body) => {
      const model = getString(body, "model") ?? "";
      if (body.keep_alive === 0) {
        fake.unloads.push(model);
        if (fake.unloadWorks) fake.loaded.delete(model);
      }
      json({ model, done: true, done_reason: "unload" });
    });
    return;
  }
  if (request.url === "/api/chat") {
    void answerChat(request, response);
    return;
  }
  response.writeHead(404).end();
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const bound = server.address();
const port = typeof bound === "object" && bound ? bound.port : 0;
const address = ollamaServerAddress({ OLLAMA_HOST: `0.0.0.0:${port}` });
const automatic = withAutomaticOllama(
  () => [],
  () => address,
);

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

const clientTools = [
  {
    type: "namespace",
    name: "marion",
    description: "Marion tools",
    tools: [{ type: "function", name: "list_agents", description: "Lists agents.", inputSchema: { type: "object" } }],
  },
];

function watch(client: InstanceType<typeof OllamaAgentClient>) {
  const seen: AppServerNotification[] = [];
  client.on("notification", (notification) => seen.push(notification));
  const last = (method: string) => seen.findLast((notification) => notification.method === method)?.params;
  return { seen, last };
}

async function clientPhase(): Promise<void> {
  const endpoint: CustomProviderConfig = {
    id: "ollama",
    name: "Ollama",
    baseUrl: `${address}/v1`,
    apiKey: null,
    headers: [],
    models: [],
  };
  const clock = { asleep: 0 };
  const options = (limits: { firstAnswerMs: number; silenceMs: number }) => ({
    endpoints: () => [endpoint],
    streamLimits: { ...limits, checkMs: 40, now: () => Date.now() + clock.asleep },
  });
  const client = new OllamaAgentClient(options({ firstAnswerMs: 400, silenceMs: 250 }));
  const patient = new OllamaAgentClient({
    ...options({ firstAnswerMs: 10 * 60_000, silenceMs: 10 * 60_000 }),
    keepAlive: "5m",
  });
  client.start();
  patient.start();
  const chat = composedCustomModelId("ollama", CHAT_MODEL);
  const plain = composedCustomModelId("ollama", PLAIN_MODEL);
  const stalled = sourceText("error.agent.turnStalled", { provider: "Ollama" });
  try {
    const events = watch(client);
    const thread = await startThread(client, { cwd: root, model: chat });
    const abortedBefore = fake.aborted;
    const silent = await runTurn(client, thread, { text: "HANG-FIRST", timeoutMs: 10_000 });
    check("a stream that never answers ends with a clear error", silent.error === stalled, silent);
    check("the silent turn fails", silent.status === "failed");
    const stallError = events.last("error");
    check("the failure names its cause", isRecord(stallError) && stallError.causeCode === "stalled", stallError);
    await waitFor("the request to close", () => fake.aborted > abortedBefore);
    check("the silent request closes at Ollama", fake.aborted > abortedBefore);
    const later = await runTurn(client, thread, { text: "HANG-LATER", timeoutMs: 10_000 });
    check(
      "a stream that stops halfway ends with a clear error",
      later.error === stalled && later.status === "failed" && later.reply.includes("Part one."),
      later,
    );
    const long = await runTurn(client, thread, { text: "LONG-ANSWER", timeoutMs: 10_000 });
    check("a long active answer is not stopped", long.status === "completed" && long.reply.includes("19"), long);
    check("a model stays loaded for 90 seconds by default", fake.chats.at(-1)?.keepAlive === "90s");

    const healthy = await startThread(patient, { cwd: root, model: chat });
    const sleeping = runTurn(patient, healthy, { text: "WAIT-sleep", timeoutMs: 10_000 });
    await waitFor("the healthy stream", () => fake.chats.at(-1)?.messages.at(-1)?.content.includes("WAIT-sleep"));
    await pause(100);
    clock.asleep = 7 * HOUR;
    await pause(400);
    open("sleep");
    const slept = await sleeping;
    check("a sleep of hours does not end a healthy turn", slept.status === "completed", slept);
    check("the keep_alive option reaches Ollama", fake.chats.at(-1)?.keepAlive === "5m");

    const withTools = await runCauseEffect(
      patient.request("thread/start", { cwd: root, model: plain, dynamicTools: clientTools }, (value) => value),
    );
    const toolThread = getString(getRecord(withTools, "thread"), "id") ?? "";
    const toolsSent = async (text: string, model: string) => {
      const from = fake.chats.length;
      await runTurn(patient, toolThread, { text, model, timeoutMs: 10_000 });
      return fake.chats.slice(from).map((sent) => sent.tools > 0);
    };
    check(
      "a confirmed answer turns tools off for this model",
      JSON.stringify(await toolsSent("First.", plain)) === "[true,false]" &&
        JSON.stringify(await toolsSent("Second.", plain)) === "[false]",
    );
    check("another model keeps its tools", JSON.stringify(await toolsSent("Third.", chat)) === "[true]");
    await toolsSent("FAIL-ONCE", chat);
    check("a transient error keeps the tools", JSON.stringify(await toolsSent("Fourth.", chat)) === "[true]");
    clock.asleep += HOUR;
    check("tools are tried again later", JSON.stringify(await toolsSent("Fifth.", plain)) === "[true,false]");

    const steerEvents = watch(patient);
    const steered = runTurn(patient, healthy, { text: "WAIT-steer", timeoutMs: 10_000 });
    const turnId = await waitFor("the steered turn", () =>
      getString(getRecord(steerEvents.last("turn/started"), "turn"), "id"),
    );
    await waitFor("the steered stream", () => fake.chats.at(-1)?.messages.at(-1)?.content.includes("WAIT-steer"));
    const steer = (expectedTurnId: string, text: string) =>
      runCauseEffect(
        patient.request(
          "turn/steer",
          { threadId: healthy, expectedTurnId, clientUserMessageId: text, input: [{ type: "text", text }] },
          (value) => value,
        ),
      );
    const refused = await steer("another-turn", "Lost steer.").then(
      () => "",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    check(
      "a steer of another turn is refused",
      refused.includes(sourceText("error.backend.steerTurnChanged")),
      refused,
    );
    await steer(turnId, "Use blue instead.");
    open("steer");
    const steerResult = await steered;
    const steeredChat = fake.chats.at(-1)?.messages.slice(-3) ?? [];
    check(
      "a steer reaches the model in the same turn",
      steerResult.status === "completed" &&
        steeredChat.map((message) => message.role).join() === "user,assistant,user" &&
        steeredChat.at(-1)?.content === "Use blue instead.",
      steeredChat,
    );
    const late = await steer(turnId, "Too late.").then(
      () => false,
      () => true,
    );
    check("a steer after the end is refused", late);
  } finally {
    await runCauseEffect(client.stop());
    await runCauseEffect(patient.stop());
  }
}

function savedEndpointPhase(): void {
  const saved = (id: string, baseUrl: string, harness: "ollama" | "opencode"): CustomProviderConfig => ({
    id,
    name: id,
    baseUrl,
    apiKey: null,
    headers: [],
    models: [{ id: CHAT_MODEL, name: CHAT_MODEL }],
    harness,
  });
  const idsWith = (...endpoints: CustomProviderConfig[]) =>
    withAutomaticOllama(
      () => endpoints,
      () => address,
    )()
      .map((endpoint) => endpoint.id)
      .join();
  const remote = saved("studio", "http://192.0.2.10:11434/v1", "ollama");
  const routed = saved("routed", `http://localhost:${port}/v1`, "opencode");
  const hosted = saved("hosted", "https://models.example.com/v1", "opencode");
  check("a saved Ollama endpoint wins over the found server", idsWith(remote) === "studio");
  check("a saved endpoint for the same server wins", idsWith(routed) === "routed");
  check("another saved endpoint keeps the found server", idsWith(hosted) === "hosted,ollama");
  const workload = (model: string, ...endpoints: CustomProviderConfig[]) => modelWorkload(model, endpoints);
  check(
    "a model is local only when its server is on this Mac",
    workload(`studio/${CHAT_MODEL}`, remote) === "cloud" &&
      workload(`routed/${CHAT_MODEL}`, routed) === "local" &&
      workload(`ollama/${CHAT_MODEL}`, ...automatic()) === "local" &&
      workload("ollama/gpt-oss:120b-cloud", ...automatic()) === "cloud" &&
      workload("gpt-5.5", ...automatic()) === "cloud",
  );
}

async function otherAppPhase(): Promise<void> {
  if (process.platform !== "darwin") return;
  const others = otherOllamaClients(address, process.platform);
  const own = connect(port, "127.0.0.1");
  await new Promise((done) => own.once("connect", done));
  check("the own connection does not count as another app", !(await Effect.runPromise(others())));
  const other: ChildProcess = spawn(
    process.execPath,
    ["-e", `require("node:net").connect(${port}, "127.0.0.1").on("connect", () => process.stdout.write("ready"))`],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  try {
    await new Promise((done) => other.stdout?.once("data", done));
    check("a connection of another app counts", await Effect.runPromise(others()));
  } finally {
    own.destroy();
    const closed = new Promise((done) => other.once("exit", done));
    other.kill();
    await closed;
  }
}

async function servicePhase(): Promise<void> {
  const userData = join(root, "user-data");
  const clock = { moved: 0 };
  let streamingElsewhere = false;
  let pressure: MemoryPressureLevel = "normal";
  const guard = new LocalRamGuard({
    readings: {
      memory: () =>
        Effect.sync(() => {
          const used = fake.loaded.size > 0 ? 0.9 : 0.5;
          return { totalBytes: 16 * 1024 ** 3, availableBytes: Math.round(16 * 1024 ** 3 * (1 - used)) };
        }),
      pressure: () => Effect.sync(() => pressure),
      models: ollamaModelsReader(address),
    },
    settings: () => DEFAULT_WORKLOAD_SETTINGS,
    unloading: {
      inUse: () => Effect.sync(() => ollamaInUse() || streamingElsewhere),
      unload: ollamaModelUnloader(address),
    },
    onError: () => {},
    now: () => Date.now() + clock.moved,
  });
  const tick = () => Effect.runPromise(guard.tick());
  const openService = () => {
    const database = new MarionDatabase(userData);
    const store = new AgentStore(userData, home, database);
    const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
    const agents = new AgentService({
      store,
      mailbox,
      browser,
      preferredProvider: "codex",
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex" && provider !== "ollama"),
      timezone: () => "UTC",
      localMemory: guard,
      busyMessageMode: () => "steer",
      credentials: { apiKey: () => null, customProviders: automatic, mcpServers: () => [] },
    });
    return { agents, mailbox, database };
  };
  let host = openService();
  const status = (id: string) => host.mailbox.getDelivery(id)?.delivery.status ?? null;
  const ended = (id: string) => {
    const now = status(id);
    return now === "completed" || now === "failed" || now === "interrupted" ? now : null;
  };
  const send = async (agentId: string, text: string) => {
    const receipt = await runCauseEffect(host.agents.sendMessage({ agentId, text }));
    const id = receipt.deliveries[0]?.id;
    assert.ok(id, `no delivery for ${text}`);
    return id;
  };
  const completes = async (id: string) => (await waitFor(`delivery ${id}`, () => ended(id))) === "completed";
  const provider = () => host.agents.getStatus().providers?.find((entry) => entry.id === "ollama");
  try {
    await runCauseEffect(host.agents.initialize());
    check(
      "a stopped Ollama asks the owner to start it",
      provider()?.state === "sign-in-required" && provider()?.message === "Start Ollama on this Mac, then try again.",
      provider(),
    );
    fake.online = true;
    await runCauseEffect(host.agents.refreshProvider("ollama"));
    check("a running Ollama is found with no saved endpoint", provider()?.state === "available", provider());
    const model = composedCustomModelId("ollama", CHAT_MODEL);
    await waitFor("the model list", () => host.agents.listModels().some((option) => option.id === model));
    check(
      "its models are listed with no saved endpoint",
      host.agents.listModels().some((option) => option.provider === "ollama" && option.id === model),
    );
    const create = (name: string, choice: { provider: "codex" | "ollama"; model: string }) =>
      runCauseEffect(
        host.agents.createAgent({
          name,
          description: `${name} checks local work.`,
          avatarSeed: name.toLowerCase(),
          avatarHue: null,
          initialMessage: "Hello.",
          ...choice,
        }),
      );
    const cloud = await create("Cleo", { provider: "codex", model: "gpt-5.5" });
    const local = await create("Lou", { provider: "ollama", model });
    const quiet = () =>
      [cloud, local].every((agent) => {
        const deliveries = host.agents.listQueue(agent.id).deliveries;
        return deliveries.length > 0 && deliveries.every((delivery) => ended(delivery.id));
      });
    await waitFor("the first turns", quiet);
    check(
      "a local agent answers through the found server",
      host.agents.listQueue(local.id).deliveries.at(-1)?.status === "completed",
    );

    fake.loaded.clear();
    fake.loaded.set(IDLE_MODEL, new Date(Date.now() + HOUR).toISOString());
    const first = await tick();
    check("a loaded model above the ceiling holds local work only", first.pausedWork === "local", first);
    const cloudTurn = await send(cloud.id, "Cloud work above the ceiling.");
    const localTurn = await send(local.id, "Local work above the ceiling.");
    check("a cloud turn runs while a local model is loaded above the ceiling", await completes(cloudTurn));
    check("a local turn waits above the ceiling", status(localTurn) === "queued", status(localTurn));
    check("the notice knows that local work waits", guard.snapshot().workWaiting);
    check("the first sample does not unload yet", fake.unloads.length === 0);
    const freed = await tick();
    check("the idle model is unloaded once", fake.unloads.join() === IDLE_MODEL, fake.unloads);
    check("memory is sampled again at once", freed.pausedWork === null && freed.usedPercent === 50, freed);
    check("the local turn starts after the unload", await completes(localTurn));

    fake.unloadWorks = false;
    fake.unloads.length = 0;
    fake.loaded.clear();
    fake.loaded.set(IDLE_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
    clock.moved = 10 * 60_000;
    for (let sample = 0; sample < 6; sample += 1) await tick();
    check("a failed unload is not repeated in its cooldown", fake.unloads.length === 1, fake.unloads);
    clock.moved += 61_000;
    await tick();
    await tick();
    check("one more attempt follows after the cooldown", fake.unloads.length === 2, fake.unloads);
    const forced = await send(local.id, "The owner sends anyway.");
    await pause(50);
    check("the local turn waits while the model stays", status(forced) === "queued");
    await Effect.runPromise(guard.runDespiteHighMemory());
    check("send anyway runs the local turn", await completes(forced));

    fake.unloads.length = 0;
    fake.unloadWorks = true;
    clock.moved += 61_000;
    fake.loaded.clear();
    await tick();
    const streaming = await send(local.id, "WAIT-stream please");
    await waitFor("the local stream", () => fake.chats.at(-1)?.messages.at(-1)?.content.includes("WAIT-stream"));
    fake.loaded.set(IDLE_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
    for (let sample = 0; sample < 3; sample += 1) await tick();
    check("no model is unloaded while Marion streams", fake.unloads.length === 0 && ollamaInUse(), fake.unloads);
    const steerText = "Steer: answer in one word.";
    const steer = await send(local.id, steerText);
    await waitFor("the steer to join the turn", () => status(steer) === "running");
    open("stream");
    check("the steered turn completes", (await completes(streaming)) && (await completes(steer)));
    check(
      "the owner's steer reaches the model",
      fake.chats.at(-1)?.messages.at(-1)?.content.includes(steerText) === true,
      fake.chats.at(-1)?.messages.slice(-3),
    );
    streamingElsewhere = true;
    fake.loaded.clear();
    fake.loaded.set(IDLE_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
    await tick();
    await tick();
    check("no model is unloaded while another app streams", fake.unloads.length === 0, fake.unloads);
    streamingElsewhere = false;
    fake.loaded.clear();
    fake.loaded.set(IDLE_MODEL, "moving");
    await tick();
    await tick();
    await tick();
    check("a model in its first answer is not unloaded", fake.unloads.length === 0, fake.unloads);
    streamingElsewhere = true;
    fake.loaded.clear();
    fake.loaded.set(CHAT_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
    const above = await tick();
    const ownModel = await send(local.id, "My model is loaded.");
    check(
      "a local turn runs above the ceiling when its own model is loaded",
      (await completes(ownModel)) && above.pausedWork === "local",
      above,
    );
    pressure = "critical";
    const critical = await tick();
    const held = await send(local.id, "Memory is critical.");
    await pause(50);
    check(
      "critical memory holds a turn with a loaded model",
      status(held) === "queued" && critical.pausedWork === "all",
      critical,
    );
    pressure = "normal";
    streamingElsewhere = false;
    fake.loaded.clear();
    await tick();
    check("the held turn runs after the pressure ends", await completes(held));

    check("a tool turn completes", await completes(await send(local.id, "USE-TOOL one")));
    const cut = await send(local.id, "USE-TOOL HANG-AFTER-TOOL");
    await waitFor("the second round", () => {
      const last = fake.chats.at(-1)?.messages;
      return last?.at(-1)?.role === "tool" && last.some((message) => message.content.includes("HANG-AFTER-TOOL"));
    });
    check("the cut turn still runs", status(cut) === "running");
    await runCauseEffect(host.agents.stop());
    host.database.close();

    host = openService();
    await runCauseEffect(host.agents.initialize());
    fake.loaded.clear();
    await tick();
    const restarted = await send(local.id, "After the restart.");
    check("the agent answers after a restart", await completes(restarted));
    const history =
      fake.chats.findLast((sent) => sent.messages.at(-1)?.content.includes("After the restart"))?.messages ?? [];
    const toolRound = (marker: string) => {
      const asked = history.findIndex((message) => message.role === "user" && message.content.includes(marker));
      const [call, result] = history.slice(asked + 1, asked + 3);
      return (
        asked >= 0 &&
        call?.role === "assistant" &&
        call.toolCalls.join() === "list_agents" &&
        result?.role === "tool" &&
        result.toolName === "list_agents" &&
        result.content.length > 0
      );
    };
    check("a finished tool round survives a restart", toolRound("USE-TOOL one"), history);
    check("a tool round of a cut turn survives a restart", toolRound("HANG-AFTER-TOOL"), history);
    check(
      "the restored history keeps its order",
      history.findIndex((message) => message.content.includes("USE-TOOL one")) >
        history.findIndex((message) => message.content.includes("WAIT-stream")),
    );
  } finally {
    await runCauseEffect(host.agents.stop()).catch(() => undefined);
    await Effect.runPromise(guard.stop());
    host.database.close();
  }
}

let failure: string | null = null;
await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
try {
  await servicePhase();
  await clientPhase();
  savedEndpointPhase();
  await otherAppPhase();
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    join(OUT, "report.json"),
    `${JSON.stringify({ passed: failure === null, checks, unloads: fake.unloads, failure }, null, 2)}\n`,
  );
  const passed = checks.filter((entry) => entry.passed).length;
  process.stdout.write(
    `${failure === null ? "PASS" : "FAIL"} ollama orchestration: ${passed}/${checks.length} checks. Report: ${join(OUT, "report.json")}\n${failure ?? ""}\n`,
  );
}
