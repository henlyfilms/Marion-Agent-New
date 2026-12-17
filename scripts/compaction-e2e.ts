import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent, composedCustomModelId } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { getArray, getString, isRecord } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/compaction-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-compaction-e2e-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
const fakeCodex = join(root, "codex");
const ledgerFile = join(userData, "automatic-compactions.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
process.env.MARION_FAKE_CODEX_LOG = logPath;
process.env.MARION_FAKE_CODEX_CONTROL = controlPath;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { HANDOFF_SUMMARY_SECTIONS } = await import("../src/backend/agent/handoff-history");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.MARION_FAKE_CODEX_LOG, JSON.stringify(entry) + "\\n");
const control = () => JSON.parse(fs.readFileSync(process.env.MARION_FAKE_CODEX_CONTROL, "utf8"));
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const compacting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const usage = (threadId, turnId, used) =>
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { totalTokens: used }, last: { totalTokens: used }, modelContextWindow: 1000000 } } });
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
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const matches = [...JSON.stringify(params.input || []).matchAll(/usage:(\\d+)/g)];
      const used = matches.length ? Number(matches[matches.length - 1][1]) : 20000;
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      log({ turnUsage: used, threadId: params.threadId });
      usage(params.threadId, turnId, used);
      setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 30);
      return;
    }
    case "thread/compact/start": {
      const turnId = "compact-turn-" + process.pid + "-" + (++turns);
      const item = { type: "contextCompaction", id: "compact-item-" + turnId };
      write({ id: message.id, result: {} });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      write({ method: "item/started", params: { threadId: params.threadId, turnId, item } });
      const finish = (status) => {
        if (compacting.get(params.threadId) !== turnId) return;
        compacting.delete(params.threadId);
        log({ compactionEnded: turnId, threadId: params.threadId, status });
        if (status === "completed") {
          usage(params.threadId, turnId, 30000);
          write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        }
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status } } });
      };
      compacting.set(params.threadId, turnId);
      setTimeout(() => finish("completed"), control().compactionMs);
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
      log({ method: message.method ?? null, params: message.params ?? null });
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const OLLAMA_MODEL = "qwen3:8b";
const OLLAMA_WINDOW = 200_000;
const VALID_SUMMARY = HANDOFF_SUMMARY_SECTIONS.map(
  (section) =>
    `## ${section}\nThe owner wants the compaction check to finish. The fake model writes this line to give the section enough text.`,
).join("\n\n");
interface FakeOllama {
  summary: string;
  summaryCalls: number;
  chats: string[];
}

const ollama: FakeOllama = { summary: "Short.", summaryCalls: 0, chats: [] };

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(Buffer.from(part));
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  void (async () => {
    if (request.url === "/api/tags") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [{ name: OLLAMA_MODEL, model: OLLAMA_MODEL }] }));
      return;
    }
    if (request.url === "/api/ps") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ models: [{ name: OLLAMA_MODEL, model: OLLAMA_MODEL, context_length: OLLAMA_WINDOW }] }),
      );
      return;
    }
    if (request.url !== "/api/chat") {
      response.writeHead(404);
      response.end();
      return;
    }
    const sent = JSON.parse(await body(request));
    const messages = getArray(sent, "messages");
    const lastText = getString(messages.at(-1), "content") ?? "";
    const summary = lastText.includes("You write a checkpoint");
    if (summary) ollama.summaryCalls += 1;
    else ollama.chats.push(lastText);
    const matches = [...lastText.matchAll(/usage:(\d+)/gu)];
    const used = Number(matches.at(-1)?.[1] ?? 2_000);
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.end(
      `${JSON.stringify({
        model: OLLAMA_MODEL,
        message: { role: "assistant", content: summary ? ollama.summary : "Done." },
        done: true,
        prompt_eval_count: summary ? 500 : used,
        eval_count: 5,
      })}\n`,
    );
  })().catch((error: unknown) => {
    response.writeHead(500);
    response.end(String(error));
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("The fake Ollama server has no port.");
const port = address.port;
const endpoint = {
  id: "local",
  name: "Local",
  baseUrl: `http://127.0.0.1:${port}`,
  apiKey: null,
  models: [{ id: OLLAMA_MODEL, name: OLLAMA_MODEL, contextWindow: OLLAMA_WINDOW }],
  headers: [],
  harness: "ollama" as const,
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

interface LogLine {
  method: string | null;
  threadId: string | null;
  compactionEnded: string | null;
}

function logLine(value: unknown): LogLine {
  const record = isRecord(value) ? value : {};
  const params = isRecord(record.params) ? record.params : {};
  return {
    method: getString(record, "method"),
    threadId: getString(params, "threadId") ?? getString(record, "threadId"),
    compactionEnded: getString(record, "compactionEnded"),
  };
}

function protocol(): LogLine[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => logLine(JSON.parse(line)));
}

const compactStarts = (threadId: string) =>
  protocol().filter((line) => line.method === "thread/compact/start" && line.threadId === threadId).length;

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

interface Threshold {
  below: Record<string, number>;
  atThreshold: number;
}

interface CompactionReport {
  changedSetting?: { changedThreshold: number; compactions: number };
  passed: boolean;
  error?: string;
  reporterThreshold?: Threshold;
  builderThreshold?: Threshold;
  repeated?: { compactions: number; sameSession: boolean };
  crash?: { reservedBeforeRestart: boolean; reservedAfterRestart: boolean; compactionsAfterRestart: number };
  handoffFailure?: { summaryCalls: number; sameSession: boolean; notices: number; lastChat: string };
  handoffTask?: {
    newSession: boolean;
    checkpointDelivered: boolean;
    mainSessionKept: boolean;
    budgetShown: boolean;
    states: string[];
  };
  handoffSuccess?: { summaryCalls: number; newSession: boolean; checkpointDelivered: boolean };
}

const report: CompactionReport = { passed: false };
const errors: { code: string; agentId?: string }[] = [];
const threadStates: { threadId: string; status: string | null; autoCompactAt: number | null }[] = [];

function openService() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex" && provider !== "ollama"),
    contextCompactionTimeoutMs: 120_000,
    cacheExpiryCompaction: () => false,
    credentials: { apiKey: () => null, customProviders: () => [endpoint], mcpServers: () => [] },
  });
  agents.on("event", (event: AgentEvent) => {
    if (event.type === "runtime-snapshot")
      for (const { threadId, compaction, usage } of [
        ...(event.snapshot.contextStates ?? []),
        ...(event.snapshot.threadContextStates ?? []),
      ])
        threadStates.push({
          threadId,
          status: compaction?.status ?? null,
          autoCompactAt: usage?.autoCompactAt ?? null,
        });
    if (event.type === "error") errors.push({ code: event.code, ...(event.agentId ? { agentId: event.agentId } : {}) });
  });
  return { database, store, agents };
}

type Service = ReturnType<typeof openService>;

const idle = (service: Service, agentId: string) =>
  !service.agents
    .listQueue(agentId)
    .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status)) &&
  !service.agents
    .getRuntimeSnapshot()
    .contextStates?.some((state) => state.agentId === agentId && state.compaction?.status === "running");

async function send(service: Service, agentId: string, text: string): Promise<void> {
  await waitFor("the agent to settle", () => idle(service, agentId));
  await runCauseEffect(service.agents.sendMessage({ agentId, text }));
  await waitFor(`the message "${text}" to end`, () => idle(service, agentId));
}

async function create(service: Service, name: string, roleMode: "reporter" | "builder", text: string) {
  const agent = await runCauseEffect(
    service.agents.createAgent({
      name,
      description: "Checks automatic compaction.",
      avatarSeed: name.toLowerCase().replace(/ /gu, "-"),
      avatarHue: null,
      roleMode,
      initialMessage: text,
    }),
  );
  const session = await waitFor(`the first turn of ${name}`, () => {
    const id = service.store.activeProviderSession(agent.id)?.externalSessionId;
    return id && idle(service, agent.id) ? id : null;
  });
  return { agent, session };
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
await writeFile(controlPath, JSON.stringify({ compactionMs: 100 }));
let service = openService();
let open = true;

try {
  await runCauseEffect(service.agents.initialize());

  const reporter = await create(service, "Reporter bot", "reporter", "usage:20000");
  const below: Record<string, number> = {};
  for (const used of [75_000, 120_000, 179_000]) {
    await send(service, reporter.agent.id, `usage:${used}`);
    await send(service, reporter.agent.id, "usage:20000");
    below[String(used)] = compactStarts(reporter.session);
  }
  await send(service, reporter.agent.id, "usage:181000");
  await send(service, reporter.agent.id, "usage:40000");
  const reporterThreshold = { below, atThreshold: compactStarts(reporter.session) };
  report.reporterThreshold = reporterThreshold;
  assert.deepEqual(below, { "75000": 0, "120000": 0, "179000": 0 }, "Reporter: compacted below 180K");
  assert.equal(reporterThreshold.atThreshold, 1, "Reporter: did not compact at 180K");

  for (let round = 0; round < 2; round++) {
    await send(service, reporter.agent.id, "usage:185000");
    await send(service, reporter.agent.id, "usage:40000");
  }
  const repeated = {
    compactions: compactStarts(reporter.session),
    sameSession: service.store.activeProviderSession(reporter.agent.id)?.externalSessionId === reporter.session,
  };
  report.repeated = repeated;
  assert.equal(repeated.compactions, 3, "Reporter: did not compact 3 times");
  assert.ok(repeated.sameSession, "Reporter: the session changed");

  const changed = await create(service, "Changed bot", "reporter", "usage:150000");
  await runCauseEffect(
    service.agents.updateAgent({ agentId: changed.agent.id, compaction: { mode: "custom", tokens: 100_000 } }),
  );
  const meter = service.agents
    .getRuntimeSnapshot()
    .contextStates?.find((state) => state.agentId === changed.agent.id)?.usage;
  const changedThreshold = Math.round((meter?.autoCompactAt ?? 0) * (meter?.windowTokens ?? 0));
  const changedSession = service.store.activeProviderSession(changed.agent.id)?.externalSessionId ?? changed.session;
  await send(service, changed.agent.id, "usage:101000");
  await send(service, changed.agent.id, "usage:40000");
  report.changedSetting = { changedThreshold, compactions: compactStarts(changedSession) };
  assert.equal(changedThreshold, 100_000, "Changed setting: the context meter keeps the old threshold");
  assert.equal(compactStarts(changedSession), 1, "Changed setting: did not compact at the new threshold");

  const builder = await create(service, "Builder bot", "builder", "usage:20000");
  const builderBelow: Record<string, number> = {};
  for (const used of [120_000, 180_000, 399_000]) {
    await send(service, builder.agent.id, `usage:${used}`);
    await send(service, builder.agent.id, "usage:20000");
    builderBelow[String(used)] = compactStarts(builder.session);
  }
  await send(service, builder.agent.id, "usage:401000");
  await send(service, builder.agent.id, "usage:40000");
  const builderThreshold = { below: builderBelow, atThreshold: compactStarts(builder.session) };
  report.builderThreshold = builderThreshold;
  assert.deepEqual(builderBelow, { "120000": 0, "180000": 0, "399000": 0 }, "Builder: compacted below 400K");
  assert.equal(builderThreshold.atThreshold, 1, "Builder: did not compact at 400K");

  await writeFile(controlPath, JSON.stringify({ compactionMs: 60_000 }));
  const crashed = await create(service, "Crash bot", "reporter", "usage:20000");
  await runCauseEffect(service.agents.sendMessage({ agentId: crashed.agent.id, text: "usage:185000" }));
  await runCauseEffect(service.agents.sendMessage({ agentId: crashed.agent.id, text: "usage:30000" }));
  await waitFor("the long compaction to start", () => compactStarts(crashed.session) === 1);
  const reservedOnDisk = await waitFor("the reserved ledger entry", () => {
    if (!existsSync(ledgerFile)) return null;
    const text = readFileSync(ledgerFile, "utf8");
    return text.includes('"reserved"') ? text : null;
  });
  await runCauseEffect(service.agents.stop());
  service.database.close();
  open = false;
  await writeFile(ledgerFile, reservedOnDisk);
  await writeFile(controlPath, JSON.stringify({ compactionMs: 100 }));

  service = openService();
  open = true;
  await runCauseEffect(service.agents.initialize());
  const ledgerAfterRestart = await readFile(ledgerFile, "utf8");
  const crashSession = service.store.activeProviderSession(crashed.agent.id)?.externalSessionId ?? crashed.session;
  const before = compactStarts(crashSession);
  await send(service, crashed.agent.id, "usage:185000");
  await send(service, crashed.agent.id, "usage:40000");
  const crash = {
    reservedBeforeRestart: reservedOnDisk.includes('"reserved"'),
    reservedAfterRestart: ledgerAfterRestart.includes('"reserved"'),
    compactionsAfterRestart: compactStarts(crashSession) - before,
  };
  report.crash = crash;
  assert.ok(crash.reservedBeforeRestart, "crash: no reserved entry on disk");
  assert.ok(!crash.reservedAfterRestart, "crash: the reserved entry stayed after the restart");
  assert.equal(crash.compactionsAfterRestart, 1, "crash: no compaction after the restart");

  const local = await runCauseEffect(
    service.agents.createAgent({
      name: "Ollama bot",
      description: "Checks the handoff compaction.",
      avatarSeed: "ollama",
      avatarHue: null,
      provider: "ollama",
      model: composedCustomModelId(endpoint.id, OLLAMA_MODEL),
      roleMode: "reporter",
      initialMessage: "usage:2000",
    }),
  );
  const firstSession = await waitFor("the first Ollama turn", () => {
    const id = service.store.activeProviderSession(local.id)?.externalSessionId;
    return id && idle(service, local.id) ? id : null;
  });
  await send(service, local.id, "usage:140000");
  await send(service, local.id, "usage:3000");
  const failure = {
    summaryCalls: ollama.summaryCalls,
    sameSession: service.store.activeProviderSession(local.id)?.externalSessionId === firstSession,
    notices: errors.filter((error) => error.code === "context_handoff_summary_failed" && error.agentId === local.id)
      .length,
    lastChat: ollama.chats.at(-1) ?? "",
  };
  report.handoffFailure = { ...failure, lastChat: failure.lastChat.slice(-40) };
  assert.equal(failure.summaryCalls, 1, "handoff: no summary call");
  assert.ok(failure.sameSession, "handoff: the old session did not stay in use");
  assert.equal(failure.notices, 1, "handoff: not exactly one notice");
  assert.ok(failure.lastChat.includes("usage:3000"), "handoff: the next message did not run on the old session");

  ollama.summary = VALID_SUMMARY;
  await send(service, local.id, "usage:150000");
  await runCauseEffect(service.agents.compactAgentContext(local.id));
  const nextSession = await waitFor("the new Ollama session", () => {
    const id = service.store.activeProviderSession(local.id)?.externalSessionId;
    return id && id !== firstSession ? id : null;
  });
  await send(service, local.id, "usage:2500");
  const success = {
    summaryCalls: ollama.summaryCalls,
    newSession: nextSession !== firstSession,
    checkpointDelivered: (ollama.chats.at(-1) ?? "").includes("--- checkpoint ---"),
  };
  report.handoffSuccess = success;
  assert.equal(success.summaryCalls, 2, "handoff: no second summary call");
  assert.ok(success.newSession, "handoff: no new session after a valid summary");
  assert.ok(success.checkpointDelivered, "handoff: the new session did not get the checkpoint");

  const task = await runCauseEffect(service.agents.startTask({ agentId: local.id, text: "usage:2000" }));
  const taskIdle = () =>
    !service.agents
      .listQueue(local.id)
      .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));
  const taskSession = () => service.database.activeProviderSession(task.threadId, "ollama")?.externalSessionId ?? null;
  const firstTaskSession = await waitFor("the first task turn", () => (taskIdle() ? taskSession() : null));
  const mainSession = service.store.activeProviderSession(local.id)?.externalSessionId;
  await runCauseEffect(service.agents.sendMessage({ agentId: local.id, taskId: task.id, text: "usage:150000" }));
  await waitFor("the new session of the task", () => {
    const id = taskSession();
    return id !== null && id !== firstTaskSession && taskIdle();
  });
  await runCauseEffect(service.agents.sendMessage({ agentId: local.id, taskId: task.id, text: "usage:2500" }));
  await waitFor("the next task turn", () => (ollama.chats.at(-1) ?? "").includes("usage:2500") && taskIdle());
  const ofTask = threadStates.filter((state) => state.threadId === task.threadId);
  const taskResult = {
    newSession: taskSession() !== firstTaskSession,
    checkpointDelivered: (ollama.chats.at(-1) ?? "").includes("--- checkpoint ---"),
    mainSessionKept: service.store.activeProviderSession(local.id)?.externalSessionId === mainSession,
    budgetShown: ofTask.some((state) => state.autoCompactAt !== null),
    states: [...new Set(ofTask.flatMap((state) => (state.status === null ? [] : [state.status])))],
  };
  report.handoffTask = taskResult;
  assert.ok(taskResult.checkpointDelivered, "task: the new session did not get the checkpoint");
  assert.ok(taskResult.mainSessionKept, "task: the main chat changed its session");
  assert.ok(taskResult.budgetShown, "task: the compaction point is not shown");
  assert.deepEqual(taskResult.states, ["running", "completed"], "task: the compaction shows a wrong state");
  const chatStates = threadStates.filter((state) => state.threadId === service.store.get(local.id)?.threadId);
  assert.ok(
    chatStates
      .slice(chatStates.findLastIndex((state) => state.status === "running"))
      .every((state) => state.status !== "failed"),
    "handoff: a chat that moved to a new session shows a failed compaction",
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (open) {
    await runCauseEffect(service.agents.stop()).catch((error: unknown) => {
      process.stderr.write(`The agent service did not stop: ${String(error)}\n`);
    });
    service.database.close();
  }
  server.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
