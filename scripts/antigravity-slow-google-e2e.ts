import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/antigravity-slow-google-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-antigravity-slow-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const install = join(root, "antigravity", "1.5.4");
const fakeAgy = join(install, "bin", "antigravity");
const logPath = join(root, "agy.jsonl");
const geminiHome = join(home, ".gemini");
const hangUsage = join(root, "hang-usage");
const hangSession = join(root, "hang-session");
const slowUsage = join(root, "slow-usage");
const holdAnswers = join(root, "hold-answers");
const temporary = join(root, "tmp");
const MODEL = "gemini-3-pro";
const SLOW_USAGE_MS = 6_000;
const QUOTA_WAIT_LIMIT_MS = 9_000;
const NO_WAIT_LIMIT_MS = 4_000;
const SLOW_OPEN_MS = 9_000;
const PROVIDER_START_LIMIT_MS = 12_000;
const BUSY_LIMIT_MS = 25_000;

process.env.HOME = home;
process.env.GEMINI_HOME = geminiHome;
process.env.MARION_ANTIGRAVITY_PATH = fakeAgy;
process.env.FAKE_AGY_LOG = logPath;
process.env.FAKE_AGY_HANG_USAGE = hangUsage;
process.env.FAKE_AGY_HANG_SESSION = hangSession;
process.env.FAKE_AGY_SLOW_USAGE = slowUsage;
process.env.FAKE_AGY_HOLD_ANSWERS = holdAnswers;
process.env.TMPDIR = temporary;
await Promise.all([home, temporary].map((folder) => mkdir(folder, { recursive: true })));

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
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
const usage = () => {
  const groups = [{ name: "Gemini Models", buckets: [
    { window: "5h", remaining_fraction: 0.9, reset_time: new Date(Date.now() + 3600000).toISOString() },
  ] }];
  process.stdout.write(JSON.stringify({ command: { name: "usage", data: { groups } } }) + NL);
  process.exit(0);
};
if (process.argv.includes("--print")) {
  const hangs = fs.existsSync(process.env.FAKE_AGY_HANG_USAGE);
  log({ usage: hangs ? "hang" : "answer" });
  if (hangs) setInterval(() => {}, 1000);
  else setTimeout(usage, fs.existsSync(process.env.FAKE_AGY_SLOW_USAGE) ? ${SLOW_USAGE_MS} : 0);
} else serve();
function serve() {
  const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
  const setup = (sessionId) => ({ sessionId, models: { availableModels: [{ modelId: "${MODEL}", name: "Gemini 3 Pro" }], currentModelId: "${MODEL}" } });
  let sessions = 0;
  const opens = (message, sessionId) => {
    const plan = fs.existsSync(process.env.FAKE_AGY_HANG_SESSION) ? JSON.parse(fs.readFileSync(process.env.FAKE_AGY_HANG_SESSION, "utf8")) : [];
    const planned = plan.length > 0;
    const next = plan.shift() ?? 0;
    if (planned) fs.writeFileSync(process.env.FAKE_AGY_HANG_SESSION, JSON.stringify(plan));
    if (next === "hang") return log({ stalled: message.method });
    log({ opened: message.method });
    setTimeout(() => write({ id: message.id, result: setup(sessionId) }), next);
  };
  const handle = (message) => {
    const params = message.params ?? {};
    if (message.id === undefined) return;
    if (message.method === "initialize")
      return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
    if (message.method === "session/new") return opens(message, "agy-" + process.pid + "-" + ++sessions);
    if (message.method === "session/resume" || message.method === "session/load") return opens(message, params.sessionId);
    if (message.method === "session/prompt") {
      log({ prompt: params.prompt.map((block) => block.text ?? "").join("") });
      write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
      const end = () => {
        if (fs.existsSync(process.env.FAKE_AGY_HOLD_ANSWERS)) return setTimeout(end, 50);
        write({ id: message.id, result: { stopReason: "end_turn" } });
      };
      return end();
    }
    write({ id: message.id, result: {} });
  };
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
}
`;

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
  usage?: "hang" | "answer";
  stalled?: string;
  opened?: string;
  prompt?: string;
}

function protocol(): LogEntry[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

await mkdir(join(install, "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
await mkdir(join(geminiHome, "antigravity-acp"), { recursive: true });
await writeFile(
  join(geminiHome, "antigravity-acp", "antigravity-oauth-token"),
  JSON.stringify({
    token: {
      access_token: "fake-access-token",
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
const report: { passed: boolean; elapsedMs: Record<string, number>; error?: string } = { passed: false, elapsedMs: {} };

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
const promptsWith = (text: string) => protocol().filter((entry) => entry.prompt?.includes(text));

async function answerTime(label: string, send: () => Promise<string>): Promise<string> {
  const startedAt = Date.now();
  const agentId = await send();
  await waitFor(label, () => promptsWith(label).length > 0 && idle(agentId), 90_000);
  report.elapsedMs[label] = Date.now() - startedAt;
  assert.equal(promptsWith(label).length, 1, `${label}: Gemini gets the message one time`);
  return agentId;
}

const createAgent = async (label: string) =>
  (
    await runCauseEffect(
      agents.createAgent({
        name: label,
        description: "Checks a slow Google service.",
        avatarSeed: label.replaceAll(" ", "-"),
        avatarHue: null,
        initialMessage: label,
      }),
    )
  ).id;
const firstMessage = (label: string) => answerTime(label, () => createAgent(label));
const nextMessage = (label: string, agentId: string) =>
  answerTime(label, async () => {
    await runCauseEffect(agents.sendMessage({ agentId, text: label }));
    return agentId;
  });
const tookLessThan = (label: string, limitMs: number) =>
  assert.ok((report.elapsedMs[label] ?? Infinity) < limitMs, `${label}: ${report.elapsedMs[label]} ms`);

interface StallCheck {
  label: string;
  method: string;
  plan: ("hang" | number)[];
  limitMs: number;
  send: () => Promise<string>;
}

async function checkStall({ label, method, plan, limitMs, send }: StallCheck): Promise<void> {
  const before = protocol().length;
  await writeFile(hangSession, JSON.stringify(plan));
  await send();
  tookLessThan(label, limitMs);
  const added = protocol().slice(before);
  const stalled = added.filter((entry) => entry.stalled);
  const opened = added.filter((entry) => entry.opened);
  assert.deepEqual(
    [stalled, opened].map((entries) => entries.map((entry) => entry.stalled ?? entry.opened)),
    [plan.filter((step) => step === "hang").map(() => method), [method]],
    `${label}: each stalled try ends and one opens the session`,
  );
  const pids = [...stalled, ...opened].map((entry) => entry.pid);
  assert.equal(new Set(pids).size, plan.length, `${label}: each try has a new process`);
  await waitFor(`${label}: the stalled processes to end`, () => stalled.every((entry) => !running(entry.pid)));
}

try {
  await writeFile(hangSession, JSON.stringify(["hang", "hang", 0]));
  const startOfGemini = Date.now();
  await runCauseEffect(agents.initialize());
  await waitFor(
    "Gemini to start",
    () => agents.getStatus().providers?.find(({ id }) => id === "antigravity")?.state === "available",
    PROVIDER_START_LIMIT_MS,
  );
  report.elapsedMs["Gemini itself hangs"] = Date.now() - startOfGemini;
  tookLessThan("Gemini itself hangs", PROVIDER_START_LIMIT_MS);
  const starts = protocol()
    .filter((entry) => entry.stalled ?? entry.opened)
    .slice(0, 3);
  assert.deepEqual(
    starts.map((entry) => (entry.stalled ? "hang" : "open")),
    ["hang", "hang", "open"],
    "Gemini starts again in a new process after each hang",
  );
  assert.equal(new Set(starts.map((entry) => entry.pid)).size, starts.length, "each start has a new process");
  assert.ok(
    starts.every((entry) => !entry.stalled || !running(entry.pid)),
    "the stalled processes of the start ended",
  );
  await firstMessage("normal start");
  tookLessThan("normal start", NO_WAIT_LIMIT_MS);

  const hungReads = () => protocol().filter((entry) => entry.usage === "hang");
  await writeFile(hangUsage, "");
  const readsBefore = hungReads().length;
  const readingSince = Date.now();
  const slow = await firstMessage("quota read hangs");
  tookLessThan("quota read hangs", QUOTA_WAIT_LIMIT_MS);
  await nextMessage("quota read still hangs", slow);
  tookLessThan("quota read still hangs", NO_WAIT_LIMIT_MS);
  const tries = hungReads().length - readsBefore;
  const oneReading = 1 + Math.floor((Date.now() - readingSince) / 3_000);
  assert.ok(tries >= 1 && tries <= oneReading, `one reading runs at a time: ${tries} tries, not over ${oneReading}`);
  await rm(hangUsage);
  await waitFor("the late reading to end", () => hungReads().every((entry) => !running(entry.pid)));

  await checkStall({
    label: "new session hangs",
    method: "session/new",
    plan: ["hang", 0],
    limitMs: 8_000,
    send: () => firstMessage("new session hangs"),
  });
  const resumed = await firstMessage("before the resume");
  const owner = promptsWith("before the resume")[0]?.pid ?? 0;
  assert.ok(owner, "the session process logged its prompt");
  process.kill(owner, "SIGTERM");
  await waitFor("the session process to end", () => !running(owner));
  await checkStall({
    label: "session resume hangs",
    method: "session/resume",
    plan: ["hang", "hang", "hang", "hang", "hang", SLOW_OPEN_MS],
    limitMs: 41_000,
    send: () => nextMessage("session resume hangs", resumed),
  });

  const busy = ["one", "two", "three", "four", "five"].map((name) => `busy ${name}`);
  await writeFile(slowUsage, "");
  await writeFile(holdAnswers, "");
  const startedAt = Date.now();
  await Promise.all(busy.map((label) => createAgent(label)));
  await waitFor("five turns to run together", () => busy.every((label) => promptsWith(label).length === 1), 40_000);
  report.elapsedMs["five turns run together"] = Date.now() - startedAt;
  tookLessThan("five turns run together", BUSY_LIMIT_MS);
  await rm(holdAnswers);
  await rm(slowUsage);

  await writeFile(hangUsage, "");
  await firstMessage("stop during a reading");
  const hung = hungReads().filter((entry) => running(entry.pid));
  assert.ok(hung.length > 0, "a reading still runs");
  const stagedHomes = async () =>
    (await readdir(temporary)).filter((name) => name.startsWith("marion-antigravity-usage-"));
  assert.ok((await stagedHomes()).length > 0, "the reading has its temporary home");
  await runCauseEffect(agents.stop());
  await waitFor("the hung reading to end with the service", () => hung.every((entry) => !running(entry.pid)), 2_000);
  assert.deepEqual(await stagedHomes(), [], "no copy of the sign-in stays behind");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${JSON.stringify(report.elapsedMs)}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
