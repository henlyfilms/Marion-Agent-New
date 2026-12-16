import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AccountUsage, AGENT_PROVIDERS, QUOTA_FLOOR_STATE_FILE } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/quota-floor-e2e");
const MARION_AGY = resolve(import.meta.dirname, "../resources/cli/marion-agy");
const root = await mkdtemp(join(tmpdir(), "marion-quota-floor-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const install = join(root, "antigravity");
const fakeAgy = join(install, "1.5.4", "bin", "antigravity");
const fakeAgyCommand = join(root, "agy-command");
const logPath = join(root, "agy.jsonl");
const stateFile = join(userData, QUOTA_FLOOR_STATE_FILE);
const REVIEW_MARKER = "You keep the long-term memory of the agent";
const RESERVE = 15;
const PAUSED_EXIT = 75;

process.env.HOME = home;
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.MARION_ANTIGRAVITY_PATH = fakeAgy;
process.env.FAKE_AGY_LOG = logPath;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { QuotaFloorGuard } = await import("../src/backend/agent/quota-floor-guard");
const { ROUTINE_TABLES } = await import("../src/backend/routine-tables");

const FAKE_AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const NL = String.fromCharCode(10);
if (process.argv[2] === "--version") {
  process.stdout.write("1.5.4" + NL);
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(entry) + NL);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const models = { availableModels: [{ modelId: "gemini-floor", name: "gemini-floor" }], currentModelId: "gemini-floor" };
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: { sessionId: "agy-" + process.pid + "-" + ++sessions, models } });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: { sessionId: params.sessionId, models } });
  if (message.method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    const review = text.includes(${JSON.stringify(REVIEW_MARKER)});
    log({ kind: review ? "review" : "turn", text });
    const answer = review ? JSON.stringify({ operations: [] }) : "Done.";
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
    return write({ id: message.id, result: { stopReason: "end_turn" } });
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

const FAKE_AGY_COMMAND = `#!/bin/sh
printf 'agy-ran key=%s batch=%s args=%s\\n' "\${GEMINI_API_KEY:-none}" "\${MARION_GEMINI_BATCH_API_KEY:-none}" "$*"
`;

interface Prompt {
  kind: "review" | "turn";
  text: string;
}

interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

const report: { checks: Check[]; passed: boolean; error?: string } = { checks: [], passed: false };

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

function prompts(): Prompt[] {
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

function readState(): { state: string; remainingPercent: number | null } | null {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return null;
  }
}

function geminiUsage(usedPercent: number): AccountUsage {
  return {
    limits: [
      {
        id: "antigravity",
        primary: { usedPercent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1_000) + 3_600 },
        secondary: null,
      },
    ],
  };
}

function marionAgy(args: readonly string[], env: Record<string, string> = {}) {
  const result = spawnSync("sh", [MARION_AGY, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, MARION_QUOTA_FLOOR_FILE: stateFile, ...env },
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function pass(name: string, detail: string): void {
  report.checks.push({ name, passed: true, detail });
}

await mkdir(join(install, "1.5.4", "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
await writeFile(fakeAgyCommand, FAKE_AGY_COMMAND, { mode: 0o755 });

const guard = new QuotaFloorGuard({ reservePercent: () => RESERVE, stateFile });
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "antigravity",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
  memoryReviewInterval: () => 1,
  memoryReviewIdleMs: 60 * 60_000,
  quotaFloor: guard,
});

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

const reviews = () => prompts().filter((prompt) => prompt.kind === "review").length;
const turnsWith = (marker: string) =>
  prompts().filter((prompt) => prompt.kind === "turn" && prompt.text.includes(marker)).length;

function makeDue(routineId: string): void {
  const past = new Date(Date.now() - 5 * 60_000).toISOString();
  database.connection
    .prepare(`UPDATE ${ROUTINE_TABLES.agent.triggerTable} SET next_run_at = ? WHERE routine_id = ?`)
    .run(past, routineId);
}

try {
  await runCauseEffect(agents.initialize());
  guard.observe(geminiUsage(95));
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Floor",
      description: "Checks the Gemini quota floor.",
      avatarSeed: "floor",
      avatarHue: null,
      provider: "antigravity",
      model: "gemini-floor",
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first turn", () => idle(agent.id) && turnsWith("Hello.") === 1);
  assert.equal(guard.decision().state, "paused");
  const pausedFile = await waitFor("the paused state file", () => {
    const file = readState();
    return file?.state === "paused" ? file : null;
  });
  pass("state file", `state=${pausedFile.state} remaining=${pausedFile.remainingPercent}`);

  const pausedCheck = marionAgy(["--check"]);
  assert.equal(pausedCheck.status, PAUSED_EXIT, pausedCheck.stdout);
  assert.match(pausedCheck.stdout, /^marion-agy: paused: /u);
  const pausedWrap = marionAgy(["--print", "hello"], { MARION_AGY_BIN: fakeAgyCommand });
  assert.equal(pausedWrap.status, PAUSED_EXIT);
  assert.equal(pausedWrap.stdout, "", "a paused wrapper does not start agy");
  const batchWrap = marionAgy(["--print", "hello"], {
    MARION_AGY_BIN: fakeAgyCommand,
    MARION_GEMINI_BATCH_API_KEY: "batch-test-key",
  });
  assert.equal(batchWrap.status, 0);
  assert.equal(batchWrap.stdout, "agy-ran key=batch-test-key batch=none args=--print hello");
  pass("marion-agy below the reserve", `--check=${pausedCheck.status}; wrapper=${pausedWrap.status}; batch key=0`);

  const lowRoutine = agents.createRoutine({
    agentId: agent.id,
    name: "Low digest",
    instruction: "LOW-PRIORITY routine run",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "08:00" },
    lowPriority: true,
  });
  const normalRoutine = agents.createRoutine({
    agentId: agent.id,
    name: "Normal digest",
    instruction: "NORMAL routine run",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  assert.equal(lowRoutine.lowPriority, true);
  assert.equal(lowRoutine.waitsForQuota, true);
  assert.equal(normalRoutine.lowPriority, undefined);

  const turnsBefore = prompts().length;
  const receipt = await runCauseEffect(
    agents.sendMessage({ agentId: agent.id, text: "INTERACTIVE below the reserve" }),
  );
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId);
  await waitFor("the interactive message", () => mailbox.getDelivery(deliveryId)?.delivery.status === "completed");
  assert.equal(turnsWith("INTERACTIVE below the reserve"), 1);
  await waitFor("the agent to be idle", () => idle(agent.id));
  pass("interactive message below the reserve", `prompts after send: ${prompts().length - turnsBefore}`);

  makeDue(lowRoutine.id);
  makeDue(normalRoutine.id);
  agents.armRoutines();
  await waitFor("the normal routine", () => turnsWith("NORMAL routine run") === 1);
  await waitFor("the agent to be idle after the normal routine", () => idle(agent.id));
  assert.equal(turnsWith("LOW-PRIORITY routine run"), 0, "the low-priority routine waits");
  assert.equal(agents.listRoutineRuns({ agentId: agent.id, routineId: lowRoutine.id, limit: 10 }).length, 0);
  const nextDue = agents.nextRoutineDueAt();
  assert.ok(nextDue === null || Date.parse(nextDue) > Date.now(), "the held routine does not keep the timer busy");
  const shown = agents.listRoutines(agent.id).find((routine) => routine.id === lowRoutine.id);
  assert.equal(shown?.waitsForQuota, true);
  assert.equal(reviews(), 0, "the memory review waits below the reserve");
  pass("held work below the reserve", "normal routine ran; low-priority routine and memory review waited");

  guard.observe(geminiUsage(40));
  assert.equal(guard.decision().state, "allowed");
  await waitFor("the memory review after the quota is back", () => reviews() >= 1);
  await waitFor("the low-priority routine after the quota is back", () => turnsWith("LOW-PRIORITY routine run") === 1);
  await waitFor("the agent to be idle after the low-priority routine", () => idle(agent.id));
  agents.armRoutines();
  await new Promise((done) => setTimeout(done, 3_000));
  assert.equal(turnsWith("LOW-PRIORITY routine run"), 1, "the low-priority routine runs exactly once");
  assert.equal(agents.listRoutineRuns({ agentId: agent.id, routineId: lowRoutine.id, limit: 10 }).length, 1);
  assert.equal(agents.listRoutines(agent.id).find((routine) => routine.id === lowRoutine.id)?.waitsForQuota, undefined);
  pass("work after the quota is back", `reviews=${reviews()} low-priority runs=1`);

  await waitFor("the allowed state file", () => readState()?.state === "allowed");
  const allowedCheck = marionAgy(["--check"]);
  assert.equal(allowedCheck.status, 0, allowedCheck.stdout);
  assert.match(allowedCheck.stdout, /^marion-agy: allowed: /u);
  const allowedWrap = marionAgy(["--print", "hello"], { MARION_AGY_BIN: fakeAgyCommand });
  assert.equal(allowedWrap.status, 0);
  assert.equal(allowedWrap.stdout, "agy-ran key=none batch=none args=--print hello");
  const stale = JSON.parse(readFileSync(stateFile, "utf8"));
  writeFileSync(
    stateFile,
    `${JSON.stringify({ ...stale, state: "paused", updatedAt: new Date(Date.now() - 31 * 60_000).toISOString() })}\n`,
  );
  const staleCheck = marionAgy(["--check"]);
  assert.equal(staleCheck.status, 0);
  assert.match(staleCheck.stdout, /older than 30 minutes/u);
  const missingCheck = marionAgy(["--check"], { MARION_QUOTA_FLOOR_FILE: join(root, "missing.json") });
  assert.equal(missingCheck.status, 0);
  assert.match(missingCheck.stdout, /allowed \(warning\)/u);
  pass("marion-agy above the reserve", `--check=0; wrapper=0; stale=0; missing=0`);

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  guard.dispose();
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
