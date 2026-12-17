import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AccountUsage, AGENT_PROVIDERS, type AgentSessionSettings } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { MachineMetricsSampler } from "../src/main/machine-metrics";
import { installFakeAgent, readJsonl } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/slow-reads-e2e");
const ROOT_VARIABLE = "MARION_SLOW_READS_E2E_ROOT";
const root = process.env[ROOT_VARIABLE] ?? realpathSync(await mkdtemp(join(tmpdir(), "marion-slow-reads-")));
const home = join(root, "home");
if (process.env[ROOT_VARIABLE] === undefined) {
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [import.meta.filename], {
    env: { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"), [ROOT_VARIABLE]: root },
    stdio: "inherit",
  });
  rmSync(root, { recursive: true, force: true });
  process.exit(run.status ?? 1);
}

const USAGE_MS = 1_200;
const THREADS = 24;
const MESSAGES = 96_000;
const USAGE_RECORDS = 60_000;
const readLog = join(root, "usage-reads.jsonl");
const settingsLog = join(root, "settings.jsonl");
const offFlag = join(root, "fast-off");
const codex = join(root, "bin", "codex");
const grok = join(root, "bin", "grok");
process.env.MARION_CODEX_PATH = codex;
process.env.MARION_GROK_PATH = grok;

await installFakeAgent(grok, "slow-settings", { FAKE_LOG: settingsLog, FAKE_OFF_FLAG: offFlag });
await writeFile(
  codex,
  `#!${process.execPath}
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const resetsAt = Math.floor(Date.now() / 1000) + 30 * 86400;
let buffer = "";
let reads = 0;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read":
      reads += 1;
      appendFileSync(${JSON.stringify(readLog)}, JSON.stringify({ read: reads }) + "\\n");
      return setTimeout((percent) => write({ id: message.id, result: {
        rateLimits: { limitId: "codex", primary: { usedPercent: percent, windowDurationMins: 300, resetsAt }, secondary: null },
        rateLimitsByLimitId: null,
      } }), ${USAGE_MS}, reads);
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let newline = buffer.indexOf("\\n"); newline >= 0; newline = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method && message.id !== undefined) answer(message);
  }
});
`,
  { mode: 0o755 },
);

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const realNow = Date.now.bind(Date);
let skewMs = 0;
Date.now = () => realNow() + skewMs;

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

async function buildFixture(): Promise<{ folder: string; megabytes: number }> {
  const original = join(root, "original");
  const database = new MarionDatabase(original);
  await runCauseEffect(database.initialize());
  const db = database.connection;
  const thread = db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)");
  const message = db.prepare(
    `INSERT INTO projection_thread_messages
      (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence)
      VALUES (?, ?, ?, ?, 'completed', NULL, ?, ?, ?, 0)`,
  );
  const usage = db.prepare(
    `INSERT INTO agent_usage_records (agent_id, record_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const start = realNow() - 20 * 86_400_000;
  const tokens = JSON.stringify({ uncachedInput: 1200, cachedInput: 40000, cacheCreation: 300, output: 800 });
  const text = "This line is part of a large generated chat. ".repeat(20);
  db.exec("BEGIN");
  for (let index = 0; index < THREADS; index += 1) {
    const at = new Date(start).toISOString();
    thread.run(`fixture-thread-${index}`, `fixture-agent-${index}`, `Chat ${index}`, at, at);
  }
  for (let index = 0; index < MESSAGES; index += 1) {
    const at = new Date(start + index * 15_000).toISOString();
    const id = `fixture-message-${index}`;
    const author = index % 2 === 0 ? "user" : "assistant";
    message.run(
      `fixture-thread-${index % THREADS}`,
      id,
      `fixture-turn-${index >> 1}`,
      author,
      at,
      index,
      JSON.stringify({ id, author, text, status: "completed", createdAt: at }),
    );
  }
  for (let index = 0; index < USAGE_RECORDS; index += 1) {
    const at = new Date(start + index * 29_000).toISOString();
    usage.run(
      `fixture-agent-${index % THREADS}`,
      `r-${index}`,
      `s-${index % 500}`,
      `t-${index >> 2}`,
      "codex",
      "gpt-5.5",
      at,
      tokens,
      0.05,
      "list",
      at,
    );
  }
  db.exec("COMMIT");
  const path = database.path;
  database.close();
  const folder = join(root, "copy");
  await cp(original, folder, { recursive: true });
  rmSync(original, { recursive: true, force: true });
  return { folder, megabytes: Math.round(statSync(path.replace(original, folder)).size / 1_048_576) };
}

async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const startedAt = performance.now();
  const value = await run();
  return { ms: Math.round(performance.now() - startedAt), value };
}

async function waitFor(label: string, read: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = realNow() + timeoutMs;
  while (!read()) {
    if (realNow() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

const usageReads = () => (existsSync(readLog) ? readFileSync(readLog, "utf8").split("\n").filter(Boolean).length : 0);
const sessionsOpened = async () =>
  (await readJsonl<{ event: string }>(settingsLog)).filter(
    (entry) => entry.event === "session/new" || entry.event === "session/resume" || entry.event === "session/load",
  ).length;

interface UsageReport {
  waitingMs: number;
  keptMs: number;
  refreshMs: number;
  keptPercent: number | null;
  pushedPercent: number | null;
  refreshPercent: number | null;
  callsForFiveParallelReads: number;
}

interface SettingsReport {
  waitingMs: number;
  keptMs: number;
  openedForThreeParallelReads: number;
  pushedChange: boolean;
  afterSet: unknown;
}

interface Report {
  fixtureMegabytes: number;
  usage?: UsageReport;
  settings?: SettingsReport;
  metricsMs?: number[];
  passed: boolean;
  error?: string;
}

const fixture = await buildFixture();
const startService = () => {
  const database = new MarionDatabase(fixture.folder);
  const store = new AgentStore(fixture.folder, join(home, "Marion"), database);
  const mailbox = new MailboxStore(fixture.folder, store.sharedRoot, store.database);
  return new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "grok",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex" && provider !== "grok"),
  });
};
const report: Report = { fixtureMegabytes: fixture.megabytes, passed: false };
let agents = startService();

async function stopGrok(): Promise<void> {
  const pid = Number((await readJsonl<{ text?: string }>(settingsLog)).at(-1)?.text);
  process.kill(pid, "SIGKILL");
  await new Promise((done) => setTimeout(done, 300));
}

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Settings",
      description: "Checks slow reads.",
      avatarSeed: "settings",
      avatarHue: null,
      initialMessage: "Hello.",
      provider: "grok",
      model: "grok-fake",
    }),
  );
  await waitFor(
    "the first turn",
    () =>
      !agents
        .listQueue(agent.id)
        .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status)),
  );
  await runCauseEffect(agents.stop());
  agents = startService();
  await runCauseEffect(agents.initialize());
  const percent = (usage: AccountUsage) =>
    usage.limits.find((limit) => limit.id === "codex")?.primary?.usedPercent ?? null;
  let pushedPercent: number | null = null;
  let settingsEvents = 0;
  agents.on("event", (event) => {
    if (event.type === "usage-changed") pushedPercent = percent(event.usage) ?? pushedPercent;
    if (event.type === "agent-session-settings-changed") settingsEvents += 1;
  });
  const show = (fresh = false) => runCauseEffect(agents.getShownUsage(fresh));
  const waitingUsage = await timed(() => show());
  skewMs += 5 * 60_000;
  pushedPercent = null;
  const callsBefore = usageReads();
  const keptUsage = await timed(() => Promise.all([show(), show(), show(), show(), show()]));
  const keptPercent = percent(keptUsage.value[0]);
  await waitFor("the pushed usage", () => pushedPercent !== null && pushedPercent !== keptPercent);
  await new Promise((done) => setTimeout(done, USAGE_MS + 300));
  const callsForFiveParallelReads = usageReads() - callsBefore;
  const pushedBeforeRefresh = pushedPercent;
  skewMs += 60_000;
  const refreshCalls = usageReads();
  const refreshed = await timed(() => show(true));
  report.usage = {
    waitingMs: waitingUsage.ms,
    keptMs: keptUsage.ms,
    refreshMs: refreshed.ms,
    keptPercent,
    pushedPercent: pushedBeforeRefresh,
    refreshPercent: percent(refreshed.value),
    callsForFiveParallelReads,
  };
  assert.equal(keptPercent, percent(waitingUsage.value), "The kept reading comes first.");
  assert.ok(keptUsage.ms < 100, "A kept reading does not wait for the provider.");
  assert.equal(callsForFiveParallelReads, 1, "Five reads at once send one request.");
  assert.equal(usageReads() - refreshCalls, 1, "Refresh sends a request inside the four minutes.");
  assert.notEqual(percent(refreshed.value), pushedBeforeRefresh, "Refresh gives a new reading.");

  const read = () => runCauseEffect(agents.readAgentSessionSettings(agent.id));
  const fast = (settings: AgentSessionSettings) =>
    settings.options.find((option) => option.id === "fast")?.currentValue;
  const openedBefore = await sessionsOpened();
  const waitingSettings = await timed(() => Promise.all([read(), read(), read()]));
  const openedForThreeParallelReads = (await sessionsOpened()) - openedBefore;
  assert.equal(fast(waitingSettings.value[0]), true);
  await stopGrok();
  writeFileSync(offFlag, "off");
  skewMs += 60_000;
  settingsEvents = 0;
  const keptSettings = await timed(read);
  assert.equal(fast(keptSettings.value), true, "The kept settings come first.");
  assert.ok(keptSettings.ms < 100, "Kept settings do not wait for the provider.");
  await waitFor("the changed settings", () => settingsEvents > 0);
  assert.equal(fast(await read()), false, "The new value follows after the change event.");
  rmSync(offFlag);
  await runCauseEffect(agents.setAgentSessionSetting({ agentId: agent.id, settingId: "fast", value: false }));
  const afterSet = fast(await read());
  assert.equal(afterSet, false, "A read after a change shows the change.");
  await runCauseEffect(agents.setAgentSessionSetting({ agentId: agent.id, settingId: "fast", value: true }));
  assert.equal(fast(await read()), true, "A read after the next change shows it too.");
  report.settings = {
    waitingMs: waitingSettings.ms,
    keptMs: keptSettings.ms,
    openedForThreeParallelReads,
    pushedChange: settingsEvents > 0,
    afterSet,
  };

  const metrics = new MachineMetricsSampler(home);
  await new Promise((done) => setTimeout(done, 1_100));
  const firstMetrics = await timed(() => Effect.runPromise(metrics.read()));
  const parallelMetrics = await timed(() =>
    Promise.all([Effect.runPromise(metrics.read()), Effect.runPromise(metrics.read())]),
  );
  report.metricsMs = [firstMetrics.ms, parallelMetrics.ms];
  assert.ok(firstMetrics.ms < 500 && parallelMetrics.ms < 500, "Machine metrics do not wait one second.");
  assert.ok(firstMetrics.value.cpuPercent !== null);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => undefined);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
process.exit(process.exitCode ?? 0);
