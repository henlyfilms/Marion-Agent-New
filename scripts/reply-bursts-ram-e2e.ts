import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  DEFAULT_WORKLOAD_SETTINGS,
  type LocalMemorySnapshot,
  type MemoryPressureLevel,
  type PausedWork,
  type QueueDelivery,
  type WorkloadSettings,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { getString, isRecord } from "../src/backend/protocol";
import { type BuilderThreadHarness, startBuilderThreadHarness } from "./builder-thread-fakes/harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/reply-bursts-ram-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-reply-bursts-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
let builderServer: BuilderThreadHarness | undefined;
const fakeCodex = join(root, "codex");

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
const { LocalRamGuard } = await import("../src/main/local-memory/local-ram-guard");
const { ollamaModelsReader } = await import("../src/main/local-memory/ollama-models");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.MARION_FAKE_CODEX_LOG, JSON.stringify({ ...entry, at: Date.now() }) + "\\n");
const released = () => {
  try { return JSON.parse(fs.readFileSync(process.env.MARION_FAKE_CODEX_CONTROL, "utf8")).release || []; } catch { return []; }
};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Answer of " + turnId + ".", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  log({ event: "completed", threadId, turnId });
};
const holdUntilReleased = (threadId, turnId, tokens) => {
  const timer = setInterval(() => {
    const open = released();
    if (tokens.every((token) => open.includes(token))) {
      clearInterval(timer);
      finish(threadId, turnId);
    }
  }, 20);
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, secondary: null }, rateLimitsByLimitId: null } });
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
    case "turn/steer": {
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      log({ event: "steer", threadId: params.threadId, turnId: params.expectedTurnId, text });
      return write({ id: message.id, result: {} });
    }
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      log({ event: "start", threadId: params.threadId, turnId, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const send = /SEND<<([\\s\\S]*?)>>SEND/.exec(text);
      if (send) {
        const id = "tool-" + turnId;
        waiting.set(id, { threadId: params.threadId, turnId });
        return write({
          id,
          method: "item/tool/call",
          params: {
            threadId: params.threadId,
            turnId,
            callId: "call-" + turnId,
            namespace: "marion",
            tool: "tool_call",
            arguments: { name: "marion.send_message", arguments: JSON.parse(send[1]) },
          },
        });
      }
      const tokens = [...text.matchAll(/HOLD-([a-z0-9-]+)/g)].map((match) => match[1]);
      if (tokens.length > 0) return holdUntilReleased(params.threadId, turnId, tokens);
      return setTimeout(() => finish(params.threadId, turnId), 20);
    }
    case "turn/interrupt": {
      log({ event: "interrupt", threadId: params.threadId, turnId: params.turnId });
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
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ event: "tool", turnId: turn.turnId, threadId: turn.threadId, text: JSON.stringify(message.result ?? message.error ?? null) });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ProtocolEntry {
  event: "start" | "completed" | "steer" | "interrupt" | "tool";
  threadId?: string;
  turnId?: string;
  text?: string;
  at: number;
}

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}

const report: {
  checks: Check[];
  bursts?: {
    limit: number;
    mainThread: string;
    burstThreads: string[];
    ownerFollowUpThread: string | null;
  };
  deliveries: { text: string; status: string | null; reporterTurns: number; replies: number }[];
  steer?: { steered: boolean; movedToThread: boolean };
  ram?: {
    steps: {
      label: string;
      usedPercent: number | null;
      pressure: MemoryPressureLevel | null;
      pausedWork: PausedWork | null;
    }[];
  };
  ollama?: { models: LocalMemorySnapshot["models"]; absentMs: number; hangMs: number };
  builders?: { order: string[] };
  passed: boolean;
  error?: string;
} = { checks: [], deliveries: [], passed: false };

function check(name: string, passed: boolean, detail?: string): void {
  report.checks.push({ name, passed, ...(detail ? { detail } : {}) });
  assert.ok(passed, detail ? `${name}: ${detail}` : name);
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

function protocol(): ProtocolEntry[] {
  let lines: string[];
  try {
    lines = readFileSync(logPath, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
  return lines.flatMap((line): ProtocolEntry[] => {
    const entry = JSON.parse(line);
    if (!isRecord(entry)) return [];
    const event = getString(entry, "event");
    if (event !== "start" && event !== "completed" && event !== "steer" && event !== "interrupt" && event !== "tool")
      return [];
    const threadId = getString(entry, "threadId");
    const turnId = getString(entry, "turnId");
    const text = getString(entry, "text");
    return [
      {
        event,
        at: typeof entry.at === "number" ? entry.at : 0,
        ...(threadId ? { threadId } : {}),
        ...(turnId ? { turnId } : {}),
        ...(typeof text === "string" ? { text } : {}),
      },
    ];
  });
}

const helperThreads = new Set<string>();
const reporterStarts = (marker: string) =>
  protocol().filter(
    (entry) =>
      entry.event === "start" &&
      (entry.text ?? "").includes(marker) &&
      !(entry.text ?? "").includes("SEND<<") &&
      !helperThreads.has(entry.threadId ?? ""),
  );
const completedTurnIds = () =>
  new Set(protocol().flatMap((entry) => (entry.event === "completed" && entry.turnId ? [entry.turnId] : [])));
const reporterRunning = (marker: string) => {
  const done = completedTurnIds();
  return reporterStarts(marker).filter((entry) => entry.turnId && !done.has(entry.turnId));
};
const anyRunning = (marker: string) => {
  const done = completedTurnIds();
  return protocol().filter(
    (entry) =>
      entry.event === "start" && (entry.text ?? "").includes(marker) && entry.turnId && !done.has(entry.turnId),
  );
};

const releasedTokens: string[] = [];
async function release(...tokens: string[]): Promise<void> {
  releasedTokens.push(...tokens);
  await writeFile(controlPath, JSON.stringify({ release: releasedTokens }));
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await new Promise((done) => setImmediate(done));
}

let usedPercent = 40;
let localModelLoaded = false;
let pressure: MemoryPressureLevel | null = "normal";
const TOTAL = 16 * 1024 ** 3;
const settings: WorkloadSettings = { ...DEFAULT_WORKLOAD_SETTINGS, parallelReplies: 2 };
const guard = new LocalRamGuard({
  readings: {
    memory: () =>
      Effect.sync(() => ({ totalBytes: TOTAL, availableBytes: Math.round(TOTAL * (1 - usedPercent / 100)) })),
    pressure: () => Effect.sync(() => pressure),
    models: () =>
      Effect.sync(() =>
        localModelLoaded
          ? [{ name: "qwen3:8b", sizeBytes: 5_400_000_000, gpuBytes: 5_100_000_000, expiresAt: null, usedHere: true }]
          : null,
      ),
  },
  settings: () => settings,
  onError: () => {},
});

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
await writeFile(controlPath, JSON.stringify({ release: [] }));
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  localMemory: guard,
  parallelReplies: () => settings.parallelReplies,
});

const servers: Server[] = [];
function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      done(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
    }),
  );
}

const statusOf = (deliveryId: string) => mailbox.getDelivery(deliveryId)?.delivery.status ?? null;
const settledStatus = (deliveryId: string) => {
  const status = statusOf(deliveryId);
  return status === "completed" || status === "failed" || status === "interrupted" ? status : null;
};

async function send(agentId: string, text: string): Promise<string> {
  const receipt = await runCauseEffect(agents.sendMessage({ agentId, text }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `no delivery for ${text}`);
  return deliveryId;
}

async function ramStep(label: string, used: number, level: MemoryPressureLevel | null): Promise<LocalMemorySnapshot> {
  usedPercent = used;
  pressure = level;
  const snapshot = await Effect.runPromise(guard.tick());
  report.ram?.steps.push({
    label,
    usedPercent: snapshot.usedPercent,
    pressure: snapshot.pressure,
    pausedWork: snapshot.pausedWork,
  });
  await settle();
  return snapshot;
}

try {
  await runCauseEffect(agents.initialize());
  await Effect.runPromise(guard.tick());
  const create = (name: string) =>
    runCauseEffect(
      agents.createAgent({
        name,
        description: `${name} checks reply bursts.`,
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
      }),
    );
  const reporter = await create("Rhea");
  const helpers = [await create("Hal"), await create("Ivy"), await create("Jun")];
  await waitFor(
    "the first turns to end",
    () =>
      protocol().filter((entry) => entry.event === "start" && entry.text?.includes("Hello.")).length >= 4 &&
      anyRunning("Hello.").length === 0,
  );
  for (const helper of helpers) {
    const session = store.activeProviderSession(helper.id)?.externalSessionId;
    assert.ok(session, `${helper.name} has no provider session`);
    helperThreads.add(session);
  }
  await runCauseEffect(agents.updateAgent({ agentId: reporter.id, busyMessageMode: "queue" }));

  const main = await send(reporter.id, "Main work for the owner HOLD-main");
  const mainStart = await waitFor("the main turn of the reporter", () => reporterStarts("HOLD-main")[0]);
  const mainThread = mainStart.threadId ?? "";

  const helperRequests = helpers.map((helper, index) => ({
    helper,
    token: `h${index + 1}`,
    marker: `Burst request ${index + 1} HOLD-h${index + 1}`,
  }));
  await Promise.all(
    helperRequests.map(({ helper, marker }) =>
      send(helper.id, `SEND<<${JSON.stringify({ recipientAgentIds: [reporter.id], text: marker })}>>SEND`),
    ),
  );
  const ownerFollowUps = ["Owner follow-up one.", "Owner follow-up two."];
  const followUpIds: string[] = [];
  for (const text of ownerFollowUps) followUpIds.push(await send(reporter.id, text));

  const firstTwo = await waitFor("two burst turns run in parallel", () => {
    const active = helperRequests.flatMap(({ token }) => reporterRunning(`HOLD-${token}`));
    return active.length >= 2 ? active : null;
  });
  const waiting = await waitFor("the third request to reach the reporter's queue", () =>
    helperRequests.find(
      ({ marker }) => reporterStarts(marker).length === 0 && requestDelivery(marker)?.status === "queued",
    ),
  );
  const requests = new Map(
    helperRequests.map(({ marker }) => {
      const delivery = requestDelivery(marker);
      assert.ok(delivery, `no delivery for ${marker}`);
      return [marker, delivery] as const;
    }),
  );
  await settle();
  const activeBursts = helperRequests.flatMap(({ token }) => reporterRunning(`HOLD-${token}`));
  check(
    "the parallel limit holds",
    activeBursts.length === settings.parallelReplies,
    `${activeBursts.length} burst turns run`,
  );
  check(
    "each burst turn runs in its own thread, apart from the main turn",
    new Set(firstTwo.map((entry) => entry.threadId)).size === 2 &&
      firstTwo.every((entry) => entry.threadId !== mainThread),
  );
  check("the main turn still runs", reporterRunning("HOLD-main").length === 1);
  check("the third request waits in the queue", requestDelivery(waiting.marker)?.status === "queued");
  check(
    "owner follow-ups stay queued behind the owner's own turn",
    followUpIds.every((id) => statusOf(id) === "queued") &&
      ownerFollowUps.every((text) => reporterStarts(text).length === 0),
  );

  const firstDone = helperRequests.find((request) => request !== waiting);
  assert.ok(firstDone);
  await release(firstDone.token);
  const third = await waitFor(
    "the waiting request to run when a parallel thread frees",
    () => reporterRunning(waiting.marker)[0],
  );
  check(
    "the waiting request runs in a new thread",
    third.threadId !== mainThread && !firstTwo.some((entry) => entry.threadId === third.threadId),
  );
  check("the burst does not interrupt the main turn", reporterRunning("HOLD-main").length === 1);
  await settle();
  const parallelNow = helperRequests.flatMap(({ token }) => reporterRunning(`HOLD-${token}`)).length;
  check("the parallel limit holds after a thread frees", parallelNow <= settings.parallelReplies, `${parallelNow} run`);

  await release(...helperRequests.map(({ token }) => token));
  await waitFor("all burst turns to end", () =>
    helperRequests.every(({ token }) => reporterRunning(`HOLD-${token}`).length === 0),
  );
  check("the main turn runs on after the bursts", reporterRunning("HOLD-main").length === 1);
  await release("main");
  check("the main turn completes", (await waitFor("the main turn to end", () => settledStatus(main))) === "completed");
  for (const id of followUpIds) await waitFor("an owner follow-up to end", () => settledStatus(id));
  const followUpStarts = ownerFollowUps.map((text) => reporterStarts(text));
  const followUpThread = followUpStarts[0]?.[0]?.threadId ?? null;
  const mainEnd = protocol().find((entry) => entry.event === "completed" && entry.turnId === mainStart.turnId)?.at ?? 0;
  check(
    "owner follow-ups run once, in the main thread, after the main turn",
    followUpStarts.every((list) => list.length === 1 && (list[0]?.at ?? 0) >= mainEnd) && followUpThread === mainThread,
  );

  for (const { helper, marker } of helperRequests) {
    const delivery = requests.get(marker);
    assert.ok(delivery, `no delivery for ${marker}`);
    const status = await waitFor(`the request "${marker}" to end`, () => settledStatus(delivery.id));
    const reporterTurns = reporterStarts(marker).length;
    const answer = `Answer of ${reporterStarts(marker)[0]?.turnId}.`;
    await waitFor(`the reply to ${helper.name}`, () => mailbox.hasReplyFrom(reporter.id, delivery.messageId));
    const helperThread = store.activeProviderSession(helper.id)?.externalSessionId;
    const replies = await waitFor(`${helper.name} to read the reply`, () => {
      const found = protocol().filter(
        (entry) => entry.event === "start" && entry.threadId === helperThread && entry.text?.includes(answer),
      ).length;
      return found > 0 ? found : null;
    });
    report.deliveries.push({ text: marker, status, reporterTurns, replies });
    check(`"${marker}" completes`, status === "completed", status);
    check(`"${marker}" runs in exactly one reporter turn`, reporterTurns === 1, `${reporterTurns} turns`);
    check(`${helper.name} gets exactly one reply`, replies === 1, `${replies} replies`);
  }
  for (const [index, id] of [main, ...followUpIds].entries()) {
    const text = index === 0 ? "Main work for the owner HOLD-main" : (ownerFollowUps[index - 1] ?? "");
    report.deliveries.push({ text, status: statusOf(id), reporterTurns: reporterStarts(text).length, replies: 0 });
  }
  report.bursts = {
    limit: settings.parallelReplies,
    mainThread,
    burstThreads: [...new Set([...firstTwo, third].map((entry) => entry.threadId ?? ""))],
    ownerFollowUpThread: followUpThread,
  };

  await runCauseEffect(agents.updateAgent({ agentId: reporter.id, busyMessageMode: "steer" }));
  const steerMain = await send(reporter.id, "Second owner task HOLD-main2");
  await waitFor("the second main turn", () => reporterRunning("HOLD-main2")[0]);
  const steerId = await send(reporter.id, "Please also check the dates.");
  const steered = await waitFor("the owner message to steer the running turn", () =>
    protocol().some((entry) => entry.event === "steer" && entry.text?.includes("Please also check the dates.")),
  );
  await release("main2");
  await waitFor("the second main turn to end", () => settledStatus(steerMain));
  const movedToThread = reporterStarts("Please also check the dates.").some((entry) => entry.threadId !== mainThread);
  report.steer = { steered, movedToThread };
  check("an owner message in steer mode still steers the running turn", steered && !movedToThread);
  void steerId;
  check(
    "no turn was interrupted",
    protocol().every((entry) => entry.event !== "interrupt"),
  );

  report.ram = { steps: [] };
  const ramWorker = helpers[0];
  const ramIdle = helpers[1];
  assert.ok(ramWorker && ramIdle);
  const pausedAt = async (label: string, used: number, level: MemoryPressureLevel) =>
    (await ramStep(label, used, level)).pausedWork;
  const completes = async (text: string) => {
    const id = await send(ramIdle.id, text);
    return (await waitFor(text, () => settledStatus(id))) === "completed";
  };
  check("memory at 60% runs work", (await pausedAt("60% used", 60, "normal")) === null);
  const longRun = await send(ramWorker.id, "Long local work HOLD-ram");
  await waitFor("the long turn", () => anyRunning("HOLD-ram")[0]);
  check("memory at 86% holds local work only", (await pausedAt("86% used, no local model", 86, "normal")) === "local");
  localModelLoaded = true;
  check("a local model at 86% holds local work only", (await pausedAt("86% used", 86, "normal")) === "local");
  check("cloud work runs while a local model fills memory", await completes("Cloud work at the ceiling."));
  check("warning pressure holds local work only", (await pausedAt("70% used, warning", 70, "warning")) === "local");
  check("cloud work runs at warning pressure", await completes("Cloud work at warning pressure."));
  check("critical pressure holds all work", (await pausedAt("86% used, critical", 86, "critical")) === "all");
  const heldWork = await send(ramIdle.id, "New work while memory is critical.");
  await settle();
  check("new cloud work waits at critical pressure", statusOf(heldWork) === "queued");
  check("the notice knows that work waits", guard.snapshot().workWaiting);
  check(
    "running work goes on while paused",
    anyRunning("HOLD-ram").length === 1 && statusOf(longRun) !== "interrupted",
  );
  check("the ceiling alone frees cloud work", (await pausedAt("86% used, normal", 86, "normal")) === "local");
  check(
    "held work completes after critical pressure ends",
    (await waitFor("the held work", () => settledStatus(heldWork))) === "completed",
  );
  check("held work ran once", reporterOrAny("New work while memory is critical.") === 1);
  check("memory at 74% resumes local work", (await pausedAt("74% used", 74, "normal")) === null);
  localModelLoaded = false;
  check("critical pressure pauses at low use", (await pausedAt("40% used, critical", 40, "critical")) === "all");
  const forced = await send(ramIdle.id, "Owner sends anyway.");
  await settle();
  check("the forced message waits first", statusOf(forced) === "queued");
  const forcedSnapshot = await Effect.runPromise(guard.runDespiteHighMemory());
  check("the owner can run despite critical pressure", forcedSnapshot.pausedWork === null);
  check(
    "the forced message completes at critical pressure",
    (await waitFor("the forced message", () => settledStatus(forced))) === "completed",
  );
  check("normal pressure at 40% resumes", (await pausedAt("40% used", 40, "normal")) === null);
  await release("ram");
  check(
    "the long turn completes",
    (await waitFor("the long turn to end", () => settledStatus(longRun))) === "completed",
  );

  const models = [
    {
      name: "qwen3:8b",
      model: "qwen3:8b",
      size: 5_400_000_000,
      size_vram: 5_100_000_000,
      expires_at: "2026-12-05T23:00:00Z",
    },
    { name: "llama3.2:3b", model: "llama3.2:3b", size: 2_000_000_000, size_vram: 0, expires_at: "not a date" },
  ];
  const running = await listen((request, response) => {
    if (request.url !== "/api/ps") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models }));
  });
  const hanging = await listen(() => {});
  const closed = await listen(() => {});
  const closedServer = servers.at(-1);
  await new Promise((done) => closedServer?.close(done));
  const read = (origin: string) => Effect.runPromise(ollamaModelsReader(origin, 300)());
  const found = await read(running);
  const absentStart = Date.now();
  const absent = await read(closed);
  const absentMs = Date.now() - absentStart;
  const hangStart = Date.now();
  const hang = await read(hanging);
  const hangMs = Date.now() - hangStart;
  report.ollama = { models: found ?? [], absentMs, hangMs };
  check(
    "Ollama models report their memory",
    found?.length === 2 &&
      found[0]?.name === "qwen3:8b" &&
      found[0].sizeBytes === 5_400_000_000 &&
      found[0].gpuBytes === 5_100_000_000 &&
      found[1]?.expiresAt === null,
  );
  check("an absent Ollama reads as absent", absent === null);
  check("a stalled Ollama gives up after its timeout", hang === null && hangMs < 2_000, `${hangMs} ms`);
  const withModels = new LocalRamGuard({
    readings: {
      memory: () => Effect.succeed({ totalBytes: TOTAL, availableBytes: TOTAL / 2 }),
      pressure: () => Effect.succeed(null),
      models: ollamaModelsReader(running, 300),
    },
    settings: () => settings,
    onError: () => {},
  });
  const modelSnapshot = await Effect.runPromise(withModels.tick());
  check(
    "the memory snapshot carries the model footprint",
    modelSnapshot.modelServer === "running" && modelSnapshot.models.length === 2 && modelSnapshot.usedPercent === 50,
  );

  const builders = await startBuilderThreadHarness("marion-reply-bursts-builders");
  builderServer = builders;
  const repo = builders.repository("repo");
  const nested = join(repo, "src");
  await mkdir(nested, { recursive: true });
  const other = builders.repository("other");
  const order: string[] = [];
  const labels = new Map<string, string>([
    ["first", "repo#1"],
    ["second", "repo/src#1"],
    ["elsewhere", "other#1"],
  ]);
  const hasStarted = (runId: string) =>
    builders
      .fakeLog()
      .some((entry) => entry.method === "session/prompt" && entry.prompt?.includes(`FAKE:HOLD:${runId}`));
  const noteStarted = (runId: string) => {
    if (hasStarted(runId) && !order.includes(`start ${labels.get(runId)}`)) order.push(`start ${labels.get(runId)}`);
    return order.includes(`start ${labels.get(runId)}`);
  };
  const finish = (runId: string) => {
    order.push(`end ${labels.get(runId)}`);
    builders.release(runId);
  };
  const relay = builders.relay();
  await Effect.runPromise(relay.load());
  const finished: string[] = [];
  const start = (runId: string, folder: string) =>
    runCauseEffect(
      relay.start(
        {
          runId,
          agentId: reporter.id,
          provider: "antigravity",
          model: "gemini-4-neon",
          effort: "medium",
          folder,
          prompt: `FAKE:HOLD:${runId} Edit ${runId}.`,
          newSession: true,
          label: runId,
          mcpServers: {},
          addDirs: [],
        },
        (report) =>
          Effect.sync(() => {
            finished.push(report.runId);
          }),
      ),
    );
  await start("first", repo);
  await waitFor("the first Builder to start", () => noteStarted("first"));
  check("a second Builder in the same repository waits", relay.folderBusy(nested));
  await start("second", nested);
  await start("elsewhere", other);
  await waitFor("a Builder in another folder to start", () => noteStarted("elsewhere"));
  await settle();
  check("the same-repository Builder has not started", !hasStarted("second"));
  finish("first");
  await waitFor("the waiting Builder to start", () => noteStarted("second"));
  finish("second");
  finish("elsewhere");
  await waitFor("all Builders to finish", () => finished.length === 3);
  report.builders = { order };
  const firstEnd = order.indexOf("end repo#1");
  const secondStart = order.indexOf("start repo/src#1");
  check("same-repository Builder edits never overlap", firstEnd >= 0 && secondStart > firstEnd);
  check("Builders in other folders run in parallel", order.indexOf("start other#1") < firstEnd);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  await builderServer?.dispose();
  await Effect.runPromise(guard.stop());
  database.close();
  for (const server of servers) server.closeAllConnections();
  for (const server of servers) server.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (existsSync(logPath)) copyFileSync(logPath, join(OUT, "protocol.jsonl"));
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function requestDelivery(marker: string): QueueDelivery | undefined {
  const sendTurn = protocol().find(
    (entry) => entry.event === "start" && entry.text?.includes("SEND<<") && entry.text.includes(marker),
  );
  const tool = protocol().find((entry) => entry.event === "tool" && entry.turnId === sendTurn?.turnId);
  if (!tool?.text) return undefined;
  const result = JSON.parse(tool.text);
  const receipt = JSON.parse(result?.contentItems?.[0]?.text ?? "null");
  const deliveryId = receipt?.deliveries?.[0]?.id;
  return typeof deliveryId === "string" ? mailbox.getDelivery(deliveryId)?.delivery : undefined;
}

function reporterOrAny(text: string): number {
  return protocol().filter((entry) => entry.event === "start" && entry.text?.includes(text)).length;
}
