import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentEvent, Mission, MissionAlert } from "@marion/contracts/ipc";
import type { MissionClock } from "../src/backend/missions/mission-runner";
import { browser, OFF_PROVIDERS, PRIMARY, prepareFolders, waitFor } from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/mission-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-mission-"));
const { userData, home, fakes } = prepareFolders(root);
const fakeCodex = join(fakes, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;

interface MissionCall {
  tool: "mission_get" | "mission_close_criterion" | "mission_progress" | "mission_block";
  arguments: Record<string, string>;
}

interface MissionStep {
  calls?: MissionCall[];
  reply?: string;
}

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const DIR = ${JSON.stringify(fakes)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const totals = new Map();
const waiting = new Map();
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const log = (entry) => appendFileSync(DIR + "/codex.jsonl", JSON.stringify(entry) + "\\n");
const step = (text) => {
  const key = [...text.matchAll(/SCRIPT:([a-z0-9-]+)/g)].map((match) => match[1]).at(-1);
  if (!key) return { key: null, reply: "Hello." };
  const counts = existsSync(DIR + "/counts.json") ? JSON.parse(readFileSync(DIR + "/counts.json", "utf8")) : {};
  const index = counts[key] ?? 0;
  counts[key] = index + 1;
  writeFileSync(DIR + "/counts.json", JSON.stringify(counts));
  const steps = JSON.parse(readFileSync(DIR + "/script.json", "utf8"))[key] ?? [];
  const chosen = steps[Math.min(index, steps.length - 1)] ?? { reply: "Working." };
  const open = [...text.matchAll(/- \\[open\\] (c-[0-9a-f]+):/g)].map((match) => match[1]);
  const calls = (chosen.calls ?? []).map((call) => ({
    ...call,
    arguments: Object.fromEntries(Object.entries(call.arguments || {}).map(([name, value]) => [name, value === "$OPEN" ? open[0] : value])),
  }));
  return { key, index, reply: chosen.reply, calls };
};
const finish = (turn) => {
  const { threadId, turnId } = turn;
  const total = (totals.get(threadId) ?? 0) + 1500;
  totals.set(threadId, total);
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { inputTokens: total - total / 5, cachedInputTokens: 0, outputTokens: total / 5, totalTokens: total }, last: { inputTokens: 1200, cachedInputTokens: 0, outputTokens: 300, totalTokens: 1500 }, modelContextWindow: 200000 } } });
  const item = { type: "agentMessage", id: "message-" + turnId, text: turn.reply ?? "Working.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  log({ turnId, key: turn.key, index: turn.index, ended: true });
};
const callNext = (turn) => {
  const call = (turn.calls ?? []).shift();
  if (!call) return setTimeout(() => finish(turn), 20);
  const id = "tool-" + turn.turnId + "-" + turn.calls.length;
  waiting.set(id, turn);
  write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: call.tool, arguments: call.arguments || {} } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: ${JSON.stringify(PRIMARY)}, displayName: "Primary" }] } });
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
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const turn = { threadId: params.threadId, turnId, ...step(text) };
      log({ turnId, key: turn.key, index: turn.index, started: true, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return callNext(turn);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default: return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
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
        log({ turnId: turn.turnId, toolResult: message.result ?? message.error ?? null });
        callNext(turn);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

class FakeClock implements MissionClock {
  offset = 0;
  readonly #timers = new Set<{ at: number; run: () => void }>();

  now(): number {
    return Date.now() + this.offset;
  }

  schedule(at: number, run: () => void): () => void {
    const timer = { at, run };
    this.#timers.add(timer);
    if (at <= this.now()) queueMicrotask(() => this.#fire());
    return () => this.#timers.delete(timer);
  }

  advance(ms: number): void {
    this.offset += ms;
    this.#fire();
  }

  #fire(): void {
    for (const timer of [...this.#timers])
      if (timer.at <= this.now()) {
        this.#timers.delete(timer);
        timer.run();
      }
  }
}

const report: {
  checks: Array<{ name: string; detail?: unknown }>;
  passed: boolean;
  error?: string;
  missions?: unknown;
} = { checks: [], passed: false };
const script: Record<string, MissionStep[]> = {};
const alerts: MissionAlert[] = [];
const clock = new FakeClock();

function writeScript(): void {
  writeFileSync(join(fakes, "script.json"), JSON.stringify(script));
}

function open() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: OFF_PROVIDERS,
    missionClock: clock,
  });
  agents.on("event", (event: AgentEvent) => {
    if (event.type === "mission-alert") alerts.push(event.alert);
  });
  return { database, agents };
}

let opened = open();
let agents = opened.agents;

const ended = (status: string) => !["queued", "starting", "running"].includes(status);
const idle = (agentId: string) => agents.listQueue(agentId).deliveries.every((delivery) => ended(delivery.status));

function check(name: string, detail?: unknown): void {
  report.checks.push({ name, ...(detail === undefined ? {} : { detail }) });
}

function mission(agentId: string, missionId: string): Mission {
  const found = agents.missions.list(agentId).find((item) => item.id === missionId);
  assert.ok(found, `Mission ${missionId} exists.`);
  return found;
}

function waitMission(agentId: string, missionId: string, label: string, test: (item: Mission) => boolean) {
  return waitFor(label, () => {
    const item = mission(agentId, missionId);
    return test(item) ? item : null;
  });
}

async function restart(): Promise<void> {
  await runCauseEffect(agents.stop());
  opened.database.close();
  opened = open();
  agents = opened.agents;
  await runCauseEffect(agents.initialize());
}

const hour = 60 * 60_000;

try {
  await runCauseEffect(agents.initialize());
  const lead = await runCauseEffect(
    agents.createAgent({
      name: "Lead",
      description: "Runs overnight missions.",
      avatarSeed: "lead",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first chat turn to end", () => idle(lead.id));

  script.mission = [
    {
      calls: [
        { tool: "mission_progress", arguments: { note: "Read the report code." } },
        {
          tool: "mission_close_criterion",
          arguments: { criterionId: "$OPEN", evidence: "reports/nightly.md exists." },
        },
      ],
      reply: "All done for tonight, I will stop here.",
    },
    { reply: "Still thinking about the tests." },
    { reply: "Still thinking about the tests." },
    { reply: "Still thinking about the tests." },
    {
      calls: [{ tool: "mission_block", arguments: { reason: "The test run needs the staging API key." } }],
      reply: "Blocked: I need the staging API key.",
    },
    {
      calls: [
        {
          tool: "mission_close_criterion",
          arguments: { criterionId: "$OPEN", evidence: "bun test: 42 passed, 0 failed." },
        },
      ],
      reply: "Both criteria are closed.",
    },
  ];
  writeScript();

  const created = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Ship the nightly report. SCRIPT:mission",
      criteria: ["The report file exists", "All tests pass"],
      deadline: new Date(clock.now() + 6 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  assert.equal(created.state, "draft");
  check("The owner makes a draft mission", { criteria: created.criteria.length });

  await runCauseEffect(agents.missions.act({ missionId: created.id, action: "start" }));
  assert.ok(agents.hasActiveWork().includes("overnight-mission"), "A running mission keeps the Mac awake.");
  const afterFirst = await waitMission(
    lead.id,
    created.id,
    "the second mission turn to end without progress",
    (item) => item.turns >= 2,
  );
  assert.equal(afterFirst.state, "running", "The Lead cannot end the mission while a criterion is open.");
  assert.equal(afterFirst.criteria.filter((item) => item.closedAt !== null).length, 1);
  assert.equal(afterFirst.criteria[0]?.evidence, "reports/nightly.md exists.");
  assert.equal(afterFirst.turnsWithoutProgress, 1);
  assert.ok(afterFirst.nextTurnAt !== null, "A turn without progress waits before the next turn.");
  assert.ok(afterFirst.spent.tokens > 0, "Mission turns count their tokens.");
  check("The Lead closes one criterion with evidence, says it is done, and the mission goes on", {
    turns: afterFirst.turns,
    tokens: afterFirst.spent.tokens,
    nextTurnAt: afterFirst.nextTurnAt,
  });

  await restart();
  const restored = mission(lead.id, created.id);
  assert.equal(restored.state, "running");
  assert.equal(restored.nextTurnAt, afterFirst.nextTurnAt, "The wait survives the restart.");
  assert.ok(agents.hasActiveWork().includes("overnight-mission"), "The restored mission keeps the Mac awake.");
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(mission(lead.id, created.id).turns, 2, "No turn starts before the backoff ends.");
  clock.advance(2 * 60_000 + 1_000);
  const third = await waitMission(lead.id, created.id, "the turn after the restart", (item) => item.turns >= 3);
  assert.equal(third.turnsWithoutProgress, 2);
  check("The mission survives a restart and goes on after the backoff", { turns: third.turns });

  clock.advance(10 * 60_000 + 1_000);
  const blocked = await waitMission(lead.id, created.id, "the mission to block", (item) => item.state === "blocked");
  assert.equal(blocked.blockedReason, "The test run needs the staging API key.");
  const blockedAlert = alerts.find((alert) => alert.kind === "blocked" && alert.missionId === created.id);
  assert.ok(blockedAlert, "A blocked mission sends an urgent alert event.");
  assert.equal(blockedAlert.reason, "The test run needs the staging API key.");
  assert.ok(!agents.hasActiveWork().includes("overnight-mission"), "A blocked mission lets the Mac sleep.");
  check("After 3 turns without progress the mission asks for a reason and blocks with it", {
    turns: blocked.turns,
    reason: blocked.blockedReason,
  });

  await runCauseEffect(agents.missions.answer(created.id, "Use the staging key in the vault."));
  const done = await waitMission(lead.id, created.id, "the mission to end as done", (item) => item.state === "done");
  assert.ok(done.criteria.every((item) => item.closedAt !== null && item.evidence !== null));
  assert.ok(alerts.some((alert) => alert.kind === "done" && alert.missionId === created.id));
  await waitFor("the Lead to be idle", () => idle(lead.id));
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(mission(lead.id, created.id).turns, done.turns, "A done mission starts no more turns.");
  check("The owner answers the block, the Lead closes the last criterion, and the mission is done", {
    turns: done.turns,
  });

  script.late = [{ reply: "Looking around." }, { reply: "Final report: nothing is done, the build is open." }];
  writeScript();
  const late = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Fix the flaky build. SCRIPT:late",
      criteria: ["The build is green"],
      deadline: new Date(clock.now() + hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: late.id, action: "start" }));
  await waitMission(lead.id, late.id, "the first late turn", (item) => item.turns >= 1 && item.nextTurnAt !== null);
  clock.advance(hour + 60_000);
  const outOfTime = await waitMission(lead.id, late.id, "the late mission to end", (item) => item.state !== "running");
  assert.equal(outOfTime.state, "out-of-time");
  assert.equal(outOfTime.turns, 2, "The deadline gives one final report turn.");
  check("At the deadline the Lead writes one final report and the mission ends out of time", {
    turns: outOfTime.turns,
  });

  script.budget = [{ reply: "Spent a lot." }, { reply: "Final report: the budget is used." }];
  writeScript();
  const costly = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Index the archive. SCRIPT:budget",
      criteria: ["The archive is indexed"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 1_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: costly.id, action: "start" }));
  const outOfBudget = await waitMission(lead.id, costly.id, "the budget mission to end", (item) =>
    ["out-of-budget", "out-of-time", "done", "blocked"].includes(item.state),
  );
  assert.equal(outOfBudget.state, "out-of-budget");
  assert.equal(outOfBudget.turns, 2, "The used budget gives one final report turn.");
  check("A used token budget gives a final report turn and ends the mission", {
    tokens: outOfBudget.spent.tokens,
  });

  script.paused = [{ reply: "Started." }];
  writeScript();
  const paused = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Tidy the docs. SCRIPT:paused",
      criteria: ["The docs build"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "plan-percent", limit: 20 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: paused.id, action: "start" }));
  await waitMission(lead.id, paused.id, "the paused mission turn", (item) => item.turns >= 1);
  const pausedNow = await runCauseEffect(agents.missions.act({ missionId: paused.id, action: "pause" }));
  assert.equal(pausedNow.state, "paused");
  clock.advance(30 * 60_000);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(mission(lead.id, paused.id).turns, 1, "A paused mission starts no turn.");
  const refused = await runCauseEffect(agents.missions.act({ missionId: paused.id, action: "start" })).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.ok(refused?.includes("Only a draft can start"), `A paused mission cannot start again: ${refused}`);
  const stopped = await runCauseEffect(agents.missions.act({ missionId: paused.id, action: "stop" }));
  assert.equal(stopped.state, "stopped");
  await restart();
  assert.equal(mission(lead.id, paused.id).state, "stopped", "A stopped mission stays stopped after a restart.");
  check("The owner pauses and stops a mission; a paused mission starts no turn");

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  report.missions = agents
    .listAgents()
    .flatMap((agent) => agents.missions.list(agent.id))
    .map((item) => ({
      objective: item.objective,
      state: item.state,
      turns: item.turns,
      turnsWithoutProgress: item.turnsWithoutProgress,
      nextTurnAt: item.nextTurnAt,
      spent: item.spent,
      reason: item.blockedReason,
    }));
} finally {
  await runCauseEffect(agents.stop()).catch((error: unknown) => {
    process.stderr.write(`Could not stop the agent service: ${String(error)}\n`);
  });
  opened.database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
