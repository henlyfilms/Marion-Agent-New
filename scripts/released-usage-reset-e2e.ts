import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import type { QuotaReading } from "../src/backend/agent/quota-reservations";

const OUT = resolve(import.meta.dirname, "../.marion-build/released-usage-reset-e2e");
const MODEL = "gpt-5.5";
const root = await mkdtemp(join(tmpdir(), "marion-released-usage-reset-"));
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const limitsPath = join(root, "limits.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_FAKE_CODEX_LOG = logPath;
process.env.MARION_FAKE_CODEX_LIMITS = limitsPath;
delete process.env.MARION_CODEX_PATH;
mkdirSync(home, { recursive: true });

const realNow = Date.now.bind(Date);
let skewMs = 0;
Date.now = () => realNow() + skewMs;

const { ConversationRuntime } = await import("../src/backend/agent/conversation-runtime");
const { ProviderRuntime } = await import("../src/backend/agent/provider-runtime");
const { QuotaReservations } = await import("../src/backend/agent/quota-reservations");
const { usageWindowResetSince } = await import("../src/backend/agent/account-usage");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } = await import("../src/backend/provider-drivers");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 99.0.0\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.MARION_FAKE_CODEX_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
log({ start: true });
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": {
      log({ rateLimitsRead: true });
      return write({ id: message.id, result: JSON.parse(fs.readFileSync(process.env.MARION_FAKE_CODEX_LIMITS, "utf8")) });
    }
    case "model/list": return write({ id: message.id, result: { data: [{ model: "${MODEL}", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: { config: { mcp_servers: {} }, layers: [] } });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    default: return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      log({ method: message.method ?? null });
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
setInterval(() => {}, 1000);
`;

interface ProtocolLine {
  pid: number;
  start?: boolean;
  rateLimitsRead?: boolean;
}

type QuotaPressure = ReturnType<QuotaReading["check"]>;

interface Window {
  usedPercent: number;
  windowDurationMins: number;
  resetsAt: number;
}

interface Step {
  atMs: number;
  usedPercent: number | null;
  groupUsedPercent?: number | null;
  reads: number;
}

interface Scenario {
  passed: boolean;
  steps: Step[];
  details?: {
    exhaustedCheck?: QuotaPressure;
    recoveredCheck?: QuotaPressure;
    admitted?: boolean;
    woke?: boolean;
    staleBefore?: boolean | null;
    staleAfter?: boolean | null;
    groupsOnly?: boolean | null;
  };
}

interface Report {
  passed: boolean;
  released?: boolean;
  standardReset?: Scenario;
  groupsReset?: Scenario;
  healthyCached?: Scenario;
  error?: string;
}

const report: Report = { passed: false };

function rateLimitReads(): number {
  try {
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line): ProtocolLine => JSON.parse(line))
      .filter((line) => line.rateLimitsRead).length;
  } catch {
    return 0;
  }
}

function seconds(offsetMs: number): number {
  return Math.floor((Date.now() + offsetMs) / 1_000);
}

function window(usedPercent: number, resetsAt: number, windowDurationMins = 300): Window {
  return { usedPercent, windowDurationMins, resetsAt };
}

function serve(primary: Window, groups?: { name: string; models: string[]; primary: Window | null }[]): void {
  writeFileSync(
    limitsPath,
    JSON.stringify({
      rateLimits: { limitId: "codex", primary, secondary: null },
      rateLimitsByLimitId: null,
      ...(groups ? { groups: groups.map((group) => ({ ...group, secondary: null })) } : {}),
    }),
  );
}

async function installFakeCodex(directory: string): Promise<string> {
  const path = join(directory, "bin", "codex");
  await mkdir(join(directory, "bin"), { recursive: true });
  await writeFile(path, FAKE_CODEX);
  await chmod(path, 0o755);
  return path;
}

const executable = await installFakeCodex(join(root, "codex"));
const store = new AgentStore(join(root, "profile"), home, new MarionDatabase(join(root, "profile")));
const providers = new ProviderRuntime({
  offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "codex"),
  conversation: new ConversationRuntime(
    store,
    () => undefined,
    () => store.list(),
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
    sharedRoot: () => join(root, "shared"),
    onProviderResumed: () => undefined,
    onProviderActivated: () => Effect.void,
    captureConfigRevision: () => 0,
  },
  emit: () => undefined,
  emitError: () => undefined,
  requestTimeoutMs: 5_000,
  longStartTimeoutMs: 10_000,
  preferredProvider: "codex",
  clientFactory: null,
  bundledExecutables: { codex: executable },
  credentials: NO_PROVIDER_CREDENTIALS,
  redactMcp: (text) => text,
});

async function scopedRead(scenarioStart: number) {
  const before = rateLimitReads();
  const usage = await runCauseEffect(providers.usage({ provider: "codex", model: MODEL }));
  const limit = usage.limits[0];
  const step: Step = {
    atMs: Date.now() - scenarioStart,
    usedPercent: limit?.primary?.usedPercent ?? null,
    reads: rateLimitReads() - before,
  };
  if (limit?.groups) step.groupUsedPercent = limit.groups[0]?.primary?.usedPercent ?? null;
  return { usage, step };
}

/** Moves the clock past the 4-minute pacing interval so each scenario starts with a due read. */
function nextScenario(): number {
  skewMs += 5 * 60_000;
  return Date.now();
}

async function standardReset(): Promise<Scenario> {
  const start = nextScenario();
  const steps: Step[] = [];
  serve(window(100, seconds(30_000)));
  const exhausted = await scopedRead(start);
  steps.push(exhausted.step);
  const ledger = new QuotaReservations();
  const scope = { provider: "codex" as const, accountId: null, model: MODEL };
  const exhaustedCheck = ledger.reading(scope, exhausted.usage).check();

  skewMs += 10_000;
  serve(window(4, seconds(5 * 3_600_000)));
  const beforeReset = await scopedRead(start);
  steps.push(beforeReset.step);

  skewMs += 21_000;
  const afterReset = await scopedRead(start);
  steps.push(afterReset.step);
  const recovered = ledger.reading(scope, afterReset.usage);
  const recoveredCheck = recovered.check();
  const admission = recovered.reserve();
  const wake = recovered.reserve(true);
  const admitted = "lease" in admission;
  const woke = "lease" in wake;
  if ("lease" in admission) admission.lease();
  if ("lease" in wake) wake.lease();

  return {
    passed:
      exhausted.step.reads === 1 &&
      exhausted.step.usedPercent === 100 &&
      exhaustedCheck?.exhausted === true &&
      beforeReset.step.reads === 0 &&
      beforeReset.step.usedPercent === 100 &&
      afterReset.step.reads === 1 &&
      afterReset.step.usedPercent === 4 &&
      afterReset.step.atMs < 4 * 60_000 &&
      recoveredCheck?.limited === false &&
      recoveredCheck.exhausted === false &&
      admitted &&
      woke,
    steps,
    details: { exhaustedCheck, recoveredCheck, admitted, woke },
  };
}

async function groupsReset(): Promise<Scenario> {
  const start = nextScenario();
  const steps: Step[] = [];
  const top = window(10, seconds(5 * 3_600_000));
  const groupResetsAt = seconds(60_000);
  serve(top, [{ name: "Gemini Pro", models: [MODEL], primary: window(100, groupResetsAt) }]);
  const exhausted = await scopedRead(start);
  steps.push(exhausted.step);
  const readAt = start;
  const kept = exhausted.usage.limits[0];

  skewMs += 30_000;
  serve(top, [{ name: "Gemini Pro", models: [MODEL], primary: window(0, seconds(5 * 3_600_000)) }]);
  const beforeReset = await scopedRead(start);
  steps.push(beforeReset.step);
  const staleBefore = kept ? usageWindowResetSince(kept, readAt) : null;

  skewMs += 31_000;
  const staleAfter = kept ? usageWindowResetSince(kept, readAt) : null;
  const groupsOnly = kept ? usageWindowResetSince({ ...kept, primary: null, secondary: null }, readAt) : null;
  const afterReset = await scopedRead(start);
  steps.push(afterReset.step);

  return {
    passed:
      exhausted.step.reads === 1 &&
      exhausted.step.groupUsedPercent === 100 &&
      beforeReset.step.reads === 0 &&
      beforeReset.step.groupUsedPercent === 100 &&
      staleBefore === false &&
      staleAfter === true &&
      groupsOnly === true &&
      afterReset.step.reads === 1 &&
      afterReset.step.groupUsedPercent === 0 &&
      afterReset.step.atMs < 4 * 60_000,
    steps,
    details: { staleBefore, staleAfter, groupsOnly },
  };
}

async function healthyCached(): Promise<Scenario> {
  const start = nextScenario();
  const steps: Step[] = [];
  serve(window(12, seconds(5 * 3_600_000)));
  steps.push((await scopedRead(start)).step);
  serve(window(55, seconds(5 * 3_600_000)));
  for (const advance of [30_000, 90_000, 110_000]) {
    skewMs += advance;
    steps.push((await scopedRead(start)).step);
  }
  const [first, ...rest] = steps;
  return {
    passed:
      first?.reads === 1 &&
      first.usedPercent === 12 &&
      rest.length === 3 &&
      rest.every((step) => step.reads === 0 && step.usedPercent === 12 && step.atMs < 4 * 60_000),
    steps,
  };
}

try {
  serve(window(3, seconds(5 * 3_600_000)));
  await runCauseEffect(providers.start());
  report.released = !(await runCauseEffect(providers.releaseSharedProcess("codex")));
  report.standardReset = await standardReset();
  report.groupsReset = await groupsReset();
  report.healthyCached = await healthyCached();
  report.passed =
    report.released && report.standardReset.passed && report.groupsReset.passed && report.healthyCached.passed;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  for (const client of await runCauseEffect(providers.dispose())) await runCauseEffect(client.stop());
  Date.now = realNow;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
