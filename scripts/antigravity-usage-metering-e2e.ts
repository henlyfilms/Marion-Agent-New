import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AccountUsage,
  type AccountUsageLimit,
  AGENT_PROVIDERS,
  agentProviderDescriptor,
  decodeUsageTokens,
  type UsageTokens,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/antigravity-usage-metering-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-antigravity-metering-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const install = join(root, "antigravity", "1.5.4");
const fakeAgy = join(install, "bin", "antigravity");
const logPath = join(root, "agy.jsonl");
const geminiHome = join(home, ".gemini");
const ACCESS_TOKEN = "fake-metering-access-token";

process.env.HOME = home;
process.env.GEMINI_HOME = geminiHome;
process.env.MARION_ANTIGRAVITY_PATH = fakeAgy;
process.env.FAKE_AGY_LOG = logPath;
const realNow = Date.now.bind(Date);
let skewMs = 0;
Date.now = () => realNow() + skewMs;
const hoursFromNow = (hours: number) => Math.floor(Date.now() / 3_600_000 + hours) * 3_600_000;
const PRO_SESSION_RESET = hoursFromNow(2);
const PRO_WEEK_RESET = hoursFromNow(72);
const FLASH_SESSION_RESET = hoursFromNow(3);
const FLASH_WEEK_RESET = hoursFromNow(96);
const bucket = (window: string, remaining: number, reset: number, disabled = false) => ({
  id: `${window}-${remaining}`,
  name: `${window} remaining`,
  window,
  remaining_fraction: remaining,
  reset_time: new Date(reset).toISOString(),
  disabled,
});
process.env.FAKE_AGY_USAGE_GROUPS = JSON.stringify([
  {
    name: "Gemini 3 Pro",
    buckets: [
      bucket("weekly", 0.75, PRO_WEEK_RESET),
      bucket("5h", 0.25, PRO_SESSION_RESET),
      bucket("daily", 0, PRO_SESSION_RESET, true),
    ],
  },
  {
    name: "Gemini Flash Models",
    buckets: [bucket("5h", 0.125, FLASH_SESSION_RESET), bucket("weekly", 0.5, FLASH_WEEK_RESET)],
  },
  { name: "Claude", buckets: [bucket("5h", 0, FLASH_SESSION_RESET)] },
  { name: "Retired", buckets: [bucket("5h", 0.5, FLASH_SESSION_RESET, true)] },
]);
mkdirSync(home, { recursive: true });

const googleRequests: string[] = [];
const sendRequest = globalThis.fetch;
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.hostname.endsWith("googleapis.com")) return sendRequest(input, init);
    googleRequests.push(url.origin + url.pathname);
    return Promise.reject(new Error("This check sends nothing to Google."));
  },
  { preconnect: sendRequest.preconnect },
);

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { ConversationRuntime } = await import("../src/backend/agent/conversation-runtime");
const { ProviderRuntime } = await import("../src/backend/agent/provider-runtime");
const { NO_PROVIDER_CREDENTIALS } = await import("../src/backend/provider-drivers");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const FAKE_AGY = `#!/usr/bin/env node
if (process.argv[2] === "--version") {
  process.stdout.write("1.5.4\\n");
  process.exit(0);
}
const fs = require("node:fs");
const NL = String.fromCharCode(10);
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ pid: process.pid, ...entry }) + NL);
if (process.argv.includes("--print")) {
  const answer = process.env.FAKE_AGY_USAGE_ANSWER ?? "report";
  log({ usage: process.argv.slice(2), answer, wsl: process.env.WSL_DISTRO_NAME ?? null, cwd: process.cwd() });
  if (answer === "fail") {
    process.stderr.write("fake usage failure detail" + NL);
    process.exit(3);
  }
  if (answer === "text") {
    process.stdout.write("Unknown command: /usage" + NL);
    process.exit(0);
  }
  const groups = answer === "empty" ? [] : JSON.parse(process.env.FAKE_AGY_USAGE_GROUPS);
  process.stdout.write("Loading Antigravity" + NL + JSON.stringify({ command: { name: "usage", data: { groups } } }) + NL);
  process.exit(0);
}
log({ start: true });
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const MODEL = "gemini-3-pro";
const setup = (sessionId) => ({ sessionId, models: { availableModels: [{ modelId: MODEL, name: "Gemini 3 Pro" }], currentModelId: MODEL } });
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.method) log({ method: message.method, sessionId: params.sessionId ?? null });
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: setup("agy-" + process.pid + "-" + ++sessions) });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: setup(params.sessionId) });
  if (message.method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    log({ prompt: text });
    const match = /tokens=(\\d+),(\\d+),(\\d+),(\\d+)/.exec(text);
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    if (!match) return write({ id: message.id, result: { stopReason: "end_turn" } });
    const [input, cached, output, thought] = match.slice(1).map(Number);
    return write({ id: message.id, result: { stopReason: "end_turn", usage: {
      inputTokens: input, outputTokens: output, cachedReadTokens: cached, cachedWriteTokens: 0,
      thoughtTokens: thought, totalTokens: input + output + thought,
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

interface Turn {
  input: number;
  cached: number;
  output: number;
  thought: number;
}

interface CaseReport {
  name: string;
  turnId: string;
  sent: Turn;
  recorded: UsageTokens[];
  passed: boolean;
}

const report: {
  model?: string;
  cases: CaseReport[];
  analytics?: { processedTokens: number; turns: number; missingUsageTurns: number };
  planUsage?: {
    reportsUsage: boolean;
    rail: AccountUsageLimit | null;
    agent: AccountUsageLimit | null;
    emptyReport: AccountUsageLimit | null;
    failedRead: string;
    railAfterFailure: AccountUsageLimit | null;
    textAnswer: AccountUsageLimit | null;
    usageRuns: { argv: string[]; answer: string; wsl: string | null; cwd: string }[];
    googleRequests: string[];
    prompts: number;
  };
  idle?: Awaited<ReturnType<typeof idleReadings>>;
  passed: boolean;
  error?: string;
} = { cases: [], passed: false };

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
    await new Promise((done) => setTimeout(done, 25));
  }
}

interface LogEntry {
  pid: number;
  start?: boolean;
  usage?: string[];
  answer?: string;
  wsl?: string | null;
  cwd?: string;
  method?: string;
  sessionId?: string | null;
  prompt?: string;
}

function protocol(): LogEntry[] {
  let text = "";
  try {
    text = readFileSync(logPath, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

await mkdir(join(install, "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
await mkdir(join(geminiHome, "antigravity-acp"), { recursive: true });
await writeFile(
  join(geminiHome, "antigravity-acp", "antigravity-oauth-token"),
  JSON.stringify({
    token: {
      access_token: ACCESS_TOKEN,
      token_type: "Bearer",
      refresh_token: "fake-refresh",
      expiry: new Date(Date.now() + 3_600_000).toISOString(),
    },
    auth_method: "consumer",
    id_token_email: "",
  }),
  { mode: 0o600 },
);
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "antigravity",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
});
let connection: DatabaseSync | null = null;
const sqlite = () => {
  connection ??= new DatabaseSync(database.path);
  return connection;
};
const closeReader = () => connection?.close();

function records(turnId: string): UsageTokens[] {
  return sqlite()
    .prepare("SELECT tokens_json FROM agent_usage_records WHERE turn_id = ? ORDER BY recorded_at, rowid")
    .all(turnId)
    .map((row) => decodeUsageTokens(JSON.parse(String(row.tokens_json))));
}

function turnsOf(threadId: string): string[] {
  return sqlite()
    .prepare(
      `SELECT a.turn_id FROM agent_usage_activity a JOIN projection_provider_sessions s ON s.id = a.session_id
       WHERE a.kind = 'turn' AND s.thread_id = ? ORDER BY a.occurred_at, a.rowid`,
    )
    .all(threadId)
    .map((row) => String(row.turn_id));
}

const message = (turn: Turn) => `tokens=${turn.input},${turn.cached},${turn.output},${turn.thought}`;

async function check(name: string, threadId: string, index: number, sent: Turn): Promise<void> {
  const turnId = await waitFor(`${name}: usage`, () => {
    const id = turnsOf(threadId)[index];
    return id && records(id).length > 0 && id;
  });
  const recorded = records(turnId);
  const result: CaseReport = { name, turnId, sent, recorded, passed: false };
  report.cases.push(result);
  assert.equal(recorded.length, 1, `${name}: one record for the turn`);
  assert.deepEqual(
    recorded[0],
    {
      uncachedInput: sent.input,
      cachedInput: sent.cached,
      cacheCreation: 0,
      output: sent.output + sent.thought,
    },
    `${name}: the turn's own tokens, with thinking as output`,
  );
  result.passed = true;
}

async function send(agentId: string, turn: Turn, label: string): Promise<void> {
  const receipt = await runCauseEffect(agents.sendMessage({ agentId, text: message(turn) }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `${label}: no delivery`);
  const status = await waitFor(label, () => {
    const value = mailbox.getDelivery(deliveryId)?.delivery.status;
    return value === "completed" || value === "failed" || value === "interrupted" ? value : null;
  });
  assert.equal(status, "completed", `${label}: ${mailbox.getDelivery(deliveryId)?.delivery.error ?? status}`);
}

async function idleReadings() {
  const profile = join(root, "idle-profile");
  const idleStore = new AgentStore(profile, home, new MarionDatabase(profile));
  const providers = new ProviderRuntime({
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
    conversation: new ConversationRuntime(
      idleStore,
      () => undefined,
      () => idleStore.list(),
    ),
    hooks: {
      bindClient: () => undefined,
      onProvidersReady: () => Effect.void,
      onProviderLost: () => undefined,
      onClientStopped: () => Effect.void,
      isStopping: () => false,
      isProviderBusy: () => false,
      isAgentBusy: () => false,
      isProviderAssigned: () => true,
      onAgentClientLost: () => Effect.void,
      sharedRoot: () => join(root, "idle-shared"),
      onProviderResumed: () => undefined,
      onProviderActivated: () => Effect.void,
      captureConfigRevision: () => 0,
    },
    emit: () => undefined,
    emitError: () => undefined,
    requestTimeoutMs: 5_000,
    longStartTimeoutMs: 10_000,
    preferredProvider: "antigravity",
    clientFactory: null,
    bundledExecutables: {},
    credentials: NO_PROVIDER_CREDENTIALS,
    redactMcp: (text) => text,
  });
  const read = async (answer: string) => {
    process.env.FAKE_AGY_USAGE_ANSWER = answer;
    const usage = await runCauseEffect(providers.usage(undefined, undefined, Date.now()));
    return usage.limits.find((limit) => limit.id === "antigravity") ?? null;
  };
  try {
    await runCauseEffect(providers.start());
    await runCauseEffect(providers.releaseSharedProcess("antigravity"));
    const startsBefore = protocol().filter((entry) => entry.start).length;
    const failed = await read("fail");
    skewMs += 11_000;
    const afterRefresh = await read("report");
    return { failed, afterRefresh, starts: protocol().filter((entry) => entry.start).length - startsBefore };
  } finally {
    for (const client of await runCauseEffect(providers.dispose())) await runCauseEffect(client.stop());
  }
}

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

try {
  await runCauseEffect(agents.initialize());
  const first: Turn = { input: 12_000, cached: 4_000, output: 800, thought: 300 };
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Gemini metering",
      description: "Checks Gemini usage metering.",
      avatarSeed: "gemini-metering",
      avatarHue: null,
      initialMessage: message(first),
    }),
  );
  report.model = agent.model;
  const threadId = await waitFor("the agent's own thread", () => store.list().find((a) => a.id === agent.id)?.threadId);
  await check("first turn", threadId, 0, first);
  await waitFor("the first turn to end", () => idle(agent.id));

  await send(agent.id, { input: 6_000, cached: 5_000, output: 200, thought: 0 }, "smaller second turn");
  await check("smaller second turn", threadId, 1, { input: 6_000, cached: 5_000, output: 200, thought: 0 });

  await send(agent.id, { input: 15_000, cached: 6_000, output: 900, thought: 400 }, "larger third turn");
  await check("larger third turn", threadId, 2, { input: 15_000, cached: 6_000, output: 900, thought: 400 });

  const cacheRead: Turn = { input: 3_165, cached: 100_717, output: 700, thought: 120 };
  await send(agent.id, cacheRead, "turn with more cache reads than input");
  await check("turn with more cache reads than input", threadId, 3, cacheRead);

  const session = store.activeProviderSession(agent.id)?.externalSessionId;
  assert.ok(session, "the agent has a provider session");
  const killedPid = protocol().find((entry) => entry.start)?.pid ?? 0;
  assert.ok(killedPid, "the fake server logged its start");
  const startsBefore = protocol().filter((entry) => entry.start).length;
  process.kill(killedPid, "SIGTERM");
  await waitFor("Antigravity to start again", () => protocol().filter((entry) => entry.start).length > startsBefore);
  await waitFor("the provider to be ready again", () => agents.getStatus().phase === "ready");
  await send(agent.id, { input: 7_000, cached: 6_500, output: 100, thought: 50 }, "turn after a restart");
  await check("turn after a restart", threadId, 4, { input: 7_000, cached: 6_500, output: 100, thought: 50 });
  assert.equal(
    store.activeProviderSession(agent.id)?.externalSessionId,
    session,
    "the turn after a restart resumes the session",
  );

  const promptsBefore = protocol().filter((entry) => entry.prompt !== undefined).length;
  const gemini = (usage: AccountUsage) => usage.limits.find((limit) => limit.id === "antigravity") ?? null;
  const agentReading = async (answer: string) => {
    process.env.FAKE_AGY_USAGE_ANSWER = answer;
    return gemini(await runCauseEffect(agents.getUsage(agent.id)));
  };
  process.env.FAKE_AGY_USAGE_ANSWER = "report";
  const rail = gemini(await runCauseEffect(agents.getUsage()));
  const agentLimit = await agentReading("report");
  const emptyReport = await agentReading("empty");
  const failedRead = await agentReading("fail").then(
    () => "answered",
    () => "failed",
  );
  const railAfterFailure = gemini(await runCauseEffect(agents.getShownUsage(true)));
  report.idle = await idleReadings();
  skewMs += 6 * 60_000;
  const textAnswer = await agentReading("text");
  const runsBeforeRepeat = protocol().filter((entry) => entry.usage).length;
  await agentReading("text");
  const repeatedRuns = protocol().filter((entry) => entry.usage).length - runsBeforeRepeat;
  const prompts = protocol().flatMap((entry) => (entry.prompt === undefined ? [] : [entry.prompt]));
  report.planUsage = {
    reportsUsage: agentProviderDescriptor("antigravity").reportsUsage,
    rail,
    agent: agentLimit,
    emptyReport,
    failedRead,
    railAfterFailure,
    textAnswer,
    usageRuns: protocol().flatMap((entry) =>
      entry.usage
        ? [{ argv: entry.usage, answer: entry.answer ?? "", wsl: entry.wsl ?? null, cwd: entry.cwd ?? "" }]
        : [],
    ),
    googleRequests: [...googleRequests],
    prompts: prompts.length,
  };
  assert.equal(report.planUsage.reportsUsage, true, "Gemini reports plan usage");
  const proGroup = {
    name: "Gemini 3 Pro",
    models: ["gemini 3 pro"],
    primary: { usedPercent: 75, windowDurationMins: 300, resetsAt: PRO_SESSION_RESET / 1_000 },
    secondary: { usedPercent: 25, windowDurationMins: 10_080, resetsAt: PRO_WEEK_RESET / 1_000 },
  };
  const flashGroup = {
    name: "Gemini Flash Models",
    models: ["gemini flash"],
    primary: { usedPercent: 87.5, windowDurationMins: 300, resetsAt: FLASH_SESSION_RESET / 1_000 },
    secondary: { usedPercent: 50, windowDurationMins: 10_080, resetsAt: FLASH_WEEK_RESET / 1_000 },
  };
  const claudeGroup = {
    name: "Claude",
    models: ["claude"],
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: FLASH_SESSION_RESET / 1_000 },
    secondary: null,
  };
  assert.deepEqual(
    rail,
    {
      id: "antigravity",
      primary: flashGroup.primary,
      secondary: flashGroup.secondary,
      groups: [proGroup, flashGroup, claudeGroup],
    },
    "the rail ring shows the most used Gemini group, and the card lists every group that is not disabled",
  );
  assert.deepEqual(
    agentLimit && { primary: agentLimit.primary, secondary: agentLimit.secondary },
    { primary: proGroup.primary, secondary: proGroup.secondary },
    "the agent's reading is the group of its model",
  );
  assert.equal(emptyReport, null, "a report with no buckets shows no usage");
  assert.equal(failedRead, "failed", "a failed usage command is an error, not an empty report");
  assert.deepEqual(railAfterFailure, rail, "a failed usage command keeps the last reading");
  assert.equal(textAnswer, null, "an answer that is not a usage report shows no usage");
  assert.equal(repeatedRuns, 0, "a CLI that gave no usage report is not asked again");
  assert.ok(report.planUsage.usageRuns.length >= 5, "each reading runs the usage command");
  for (const run of report.planUsage.usageRuns) {
    assert.deepEqual(
      run.argv,
      ["--mode", "plan", "--print", "/usage", "--output-format", "json"],
      "the usage command runs plan mode with no folder flags",
    );
    assert.equal(run.wsl, "Marion Agent", "the usage command reads the token file like the ACP server");
    assert.notEqual(resolve(run.cwd), resolve(process.cwd()), "the usage command runs in a private folder");
  }
  assert.deepEqual(report.planUsage.googleRequests, [], "the usage read sends nothing to Google");
  assert.equal(prompts.length, promptsBefore, "the usage read sends no ACP prompt");
  assert.ok(
    prompts.every((prompt) => !prompt.startsWith("/usage")),
    "no prompt is `/usage`",
  );

  const today = new Date().toISOString().slice(0, 10);
  const analytics = agents.getAnalytics({ agentId: agent.id, startDate: today, endDate: today, timeZone: "UTC" });
  report.analytics = {
    processedTokens: analytics.totals.processedTokens,
    turns: analytics.totals.turns,
    missingUsageTurns: analytics.totals.missingUsageTurns,
  };
  const sent = report.cases.reduce(
    (sum, entry) => sum + entry.sent.input + entry.sent.cached + entry.sent.output + entry.sent.thought,
    0,
  );
  assert.equal(analytics.totals.turns, 5, "Analytics count every turn.");
  assert.equal(analytics.totals.missingUsageTurns, 0, "Every turn has usage.");
  assert.equal(analytics.totals.processedTokens, sent, "Analytics count every turn's tokens once.");

  assert.equal(report.idle.failed?.readFailed, true, "Gemini stays in the list when its first reading fails");
  assert.deepEqual(report.idle.afterRefresh, rail, "a refresh after a failure reads the usage again");
  assert.equal(report.idle.starts, 0, "reading the usage of an idle Gemini starts no session");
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
