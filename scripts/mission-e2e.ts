import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentEvent, ConversationMessage, Mission, MissionAlert } from "@marion/contracts/ipc";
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
  tool: "mission_get" | "mission_close_criterion" | "mission_progress" | "mission_block" | "ask";
  arguments: Record<string, string>;
}

interface MissionStep {
  calls?: MissionCall[];
  reply?: string;
  limitOnce?: boolean;
  planBump?: number;
}

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const DIR = ${JSON.stringify(fakes)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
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
  const limitFlag = DIR + "/limited-" + key + "-" + index;
  if (chosen.limitOnce && !existsSync(limitFlag)) {
    writeFileSync(limitFlag, "1");
    counts[key] = index;
    writeFileSync(DIR + "/counts.json", JSON.stringify(counts));
    writeFileSync(DIR + "/limited-until", String(Date.now() + 2500));
    return { key, index, limited: true };
  }
  const open = [...text.matchAll(/- \\[open\\] (c-[0-9a-f]+):/g)].map((match) => match[1]);
  const calls = (chosen.calls ?? []).map((call) => ({
    ...call,
    arguments: Object.fromEntries(Object.entries(call.arguments || {}).map(([name, value]) => [name, value === "$OPEN" ? open[0] : value])),
  }));
  return { key, index, reply: chosen.reply, calls, planBump: chosen.planBump ?? 0 };
};
const limitedUntil = () => existsSync(DIR + "/limited-until") ? Number(readFileSync(DIR + "/limited-until", "utf8")) : 0;
const planUsed = () => existsSync(DIR + "/plan-used") ? Number(readFileSync(DIR + "/plan-used", "utf8")) : 10;
const rateLimits = () => {
  const until = limitedUntil();
  const spent = until > Date.now();
  const primary = { usedPercent: spent ? 100 : planUsed(), windowDurationMins: 300, resetsAt: Math.ceil((spent ? until : Date.now() + 3600000) / 1000) };
  return { rateLimits: { limitId: "codex", primary, secondary: null }, rateLimitsByLimitId: null };
};
const finish = (turn) => {
  const { threadId, turnId } = turn;
  const saved = existsSync(DIR + "/totals.json") ? JSON.parse(readFileSync(DIR + "/totals.json", "utf8")) : {};
  const total = (saved[threadId] ?? 0) + 1500;
  saved[threadId] = total;
  writeFileSync(DIR + "/totals.json", JSON.stringify(saved));
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { inputTokens: total - total / 5, cachedInputTokens: 0, outputTokens: total / 5, totalTokens: total }, last: { inputTokens: 1200, cachedInputTokens: 0, outputTokens: 300, totalTokens: 1500 }, modelContextWindow: 200000 } } });
  if (turn.planBump) {
    writeFileSync(DIR + "/plan-used", String(planUsed() + turn.planBump));
    write({ method: "account/rateLimits/updated", params: rateLimits() });
  }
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
  if (call.tool === "ask") {
    log({ turnId: turn.turnId, asked: id });
    const questions = [{ id: "pick", header: "Pick", question: call.arguments.question || "Which one?", options: [{ label: "Yes", description: "Do it" }, { label: "No", description: "Do not do it" }] }];
    return write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: "ask_user", arguments: { questions } } });
  }
  write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: call.tool, arguments: call.arguments || {} } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: rateLimits() });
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
      if (turn.planBump) write({ method: "account/rateLimits/updated", params: rateLimits() });
      if (turn.limited) {
        const error = { message: "You've hit your usage limit. Try again later.", codexErrorInfo: "usageLimitExceeded" };
        log({ turnId, key: turn.key, limited: true });
        return setTimeout(() => {
          write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
        }, 20);
      }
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

const PROMPT_LIMIT_MS = 1_500;
const RESET_WAIT_MS = 60_000;
const MISSION_TEXT = /^Marion Agent mission/;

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
    promptAnswerLimitMs: PROMPT_LIMIT_MS,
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

function awake(): boolean {
  return agents.hasActiveWork().includes("overnight-mission");
}

function storedMessage(messageId: string): { itemType: string | null; message: ConversationMessage } | null {
  const row = opened.database.connection
    .prepare("SELECT item_type, message_json FROM projection_thread_messages WHERE message_id = ?")
    .get(messageId);
  if (!row || typeof row.message_json !== "string") return null;
  return {
    itemType: typeof row.item_type === "string" ? row.item_type : null,
    message: JSON.parse(row.message_json),
  };
}

async function missionTurnMessages(agentId: string): Promise<ConversationMessage[]> {
  const conversation = await runCauseEffect(agents.readConversation(agentId));
  return conversation.messages.filter((message) => message.author === "user" && MISSION_TEXT.test(message.text));
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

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
  assert.ok(!awake(), "A done mission lets the Mac sleep.");
  check("The owner answers the block, the Lead closes the last criterion, and the mission is done", {
    turns: done.turns,
  });

  const turnMessages = await missionTurnMessages(lead.id);
  assert.ok(turnMessages.length >= done.turns, "Each mission turn has a message in the chat.");
  assert.equal(new Set(turnMessages.map((message) => message.id)).size, turnMessages.length);
  for (const message of turnMessages) {
    assert.equal(message.mission?.missionId, created.id, "A mission turn message carries the mission mark.");
    assert.equal(message.itemType, "mission", "A mission turn message is not a plain owner message.");
  }
  const kinds = new Set<string>(turnMessages.flatMap((message) => (message.mission ? [message.mission.kind] : [])));
  for (const kind of ["start", "continue", "reason", "answer"]) assert.ok(kinds.has(kind), `A ${kind} mark.`);
  const ownerMessages = (await runCauseEffect(agents.readConversation(lead.id))).messages.filter(
    (message) => message.author === "user" && message.mission === undefined,
  );
  assert.ok(
    ownerMessages.every((message) => !message.text.includes("Acceptance criteria")),
    "No owner message in the chat holds the mission instructions.",
  );
  await restart();
  const storedMarks = turnMessages.map((message) => storedMessage(message.id));
  assert.ok(
    storedMarks.every((stored) => stored?.itemType === "mission" && stored.message.mission?.missionId === created.id),
    "The stored chat messages keep the mission mark after a restart.",
  );
  const search = opened.database.searchConversationMessages("acceptance criteria", lead.id);
  assert.equal(search.total, 0, "Chat search does not show mission instructions.");
  check("Mission turns carry a typed mark, stay marked after a restart, and stay out of the owner's chat and search", {
    marks: [...kinds],
    messages: turnMessages.length,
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

  const progress: MissionCall = { tool: "mission_progress", arguments: { note: "Rewrote one page." } };
  script.percent = [
    { planBump: 3, calls: [progress], reply: "Started the docs." },
    { planBump: 3, calls: [progress], reply: "More docs." },
    { planBump: 3, calls: [progress], reply: "Even more docs." },
    { planBump: 3, calls: [progress], reply: "Still more docs." },
    { reply: "Final report: the plan share is used." },
  ];
  writeScript();
  const percent = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Rewrite the docs. SCRIPT:percent",
      criteria: ["The docs are rewritten"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "plan-percent", limit: 5 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: percent.id, action: "start" }));
  let percentEnded: Mission | null = null;
  for (let step = 0; step < 6 && !percentEnded; step++) {
    clock.advance(15 * 60_000);
    percentEnded = await waitFor("the next plan-percent turn", () => {
      const item = mission(lead.id, percent.id);
      if (["out-of-budget", "out-of-time", "done", "blocked"].includes(item.state)) return item;
      return item.turns > step ? true : null;
    }).then((value) => (value === true ? null : value));
  }
  assert.ok(percentEnded, "The plan-percent mission ends.");
  assert.equal(percentEnded.state, "out-of-budget", "A used plan share ends the mission.");
  assert.ok(
    percentEnded.spent.planPercent >= 5,
    `The mission counts the plan share: ${percentEnded.spent.planPercent}`,
  );
  assert.ok(!awake(), "An ended mission lets the Mac sleep.");
  check("A plan-percent budget counts the plan share of each turn and ends with a final report", {
    turns: percentEnded.turns,
    planPercent: percentEnded.spent.planPercent,
  });

  script.hold = [
    { limitOnce: true, reply: "This turn runs after the reset." },
    { reply: "Still working after the reset." },
  ];
  writeScript();
  const night = await runCauseEffect(
    agents.createAgent({
      name: "Night",
      description: "Works while the owner sleeps.",
      avatarSeed: "night",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the Night chat turn to end", () => idle(night.id));
  await runCauseEffect(agents.updateAgent({ agentId: night.id, failoverPolicy: "inherit" }));
  const held = await runCauseEffect(
    agents.missions.create({
      agentId: night.id,
      objective: "Clean the inbox. SCRIPT:hold",
      criteria: ["The inbox is empty"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: held.id, action: "start" }));
  await waitFor("the usage limit to hold the mission turn", () =>
    agents.getRuntimeSnapshot().usageLimits?.some((limit) => limit.agentId === night.id) ? true : null,
  );
  const whileHeld = mission(night.id, held.id);
  assert.equal(whileHeld.state, "running", "A usage limit does not end or block the mission.");
  assert.equal(whileHeld.turns, 0, "The held turn is not counted as done.");
  assert.ok(awake(), "A mission that waits for the reset keeps the Mac awake.");
  const afterReset = await waitFor(
    "the held turn to run after the reset",
    () => {
      const item = mission(night.id, held.id);
      return item.turns >= 1 ? item : null;
    },
    RESET_WAIT_MS,
  );
  assert.equal(afterReset.state, "running");
  const heldTurns = (await missionTurnMessages(night.id)).filter((message) => message.mission?.missionId === held.id);
  assert.equal(heldTurns.length, 1, "The held turn runs again in the same message, no turn is lost or doubled.");
  assert.equal(heldTurns[0]?.mission?.kind, "start");
  check("Failover hold: a mission turn at a usage limit waits for the reset and then goes on by itself", {
    turns: afterReset.turns,
  });
  const nightPause = await runCauseEffect(agents.missions.act({ missionId: held.id, action: "pause" }));
  assert.equal(nightPause.state, "paused");
  assert.ok(!awake(), "A paused mission lets the Mac sleep.");
  await runCauseEffect(agents.missions.act({ missionId: held.id, action: "stop" }));
  check("Keep-awake is off while a mission is paused, blocked or done");

  script.cancel = [{ limitOnce: true, reply: "This turn should not run." }, { reply: "Working again." }];
  writeScript();
  await waitFor("the Night agent to be idle before the cancel", () => idle(night.id));
  const canceling = await runCauseEffect(
    agents.missions.create({
      agentId: night.id,
      objective: "Sort the photos. SCRIPT:cancel",
      criteria: ["The photos are sorted"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: canceling.id, action: "start" }));
  const queuedTurn = await waitFor(
    "the mission turn to wait in the queue",
    () =>
      agents
        .listQueue(night.id)
        .deliveries.find((delivery) => delivery.status === "queued" && delivery.mission?.missionId === canceling.id) ??
      null,
  );
  assert.equal(queuedTurn.mission?.kind, "start", "The queued mission turn carries its typed mark.");
  await runCauseEffect(agents.cancelQueuedMessage(night.id, queuedTurn.id));
  const canceled = await waitMission(
    night.id,
    canceling.id,
    "the canceled mission to pause",
    (item) => item.state === "paused",
  );
  assert.equal(canceled.turns, 0, "A canceled turn that never ran is not counted.");
  clock.advance(30 * 60_000);
  await sleep(300);
  assert.equal(mission(night.id, canceling.id).state, "paused", "A canceled mission turn starts no new turn.");
  assert.ok(
    !agents
      .listQueue(night.id)
      .deliveries.some((delivery) => !ended(delivery.status) && delivery.mission?.missionId === canceling.id),
    "No mission turn waits after the cancel.",
  );
  const resumed = await runCauseEffect(agents.missions.act({ missionId: canceling.id, action: "resume" }));
  assert.equal(resumed.state, "running");
  const resumedTurn = await waitFor(
    "the resumed mission turn",
    () =>
      agents
        .listQueue(night.id)
        .deliveries.find((delivery) => !ended(delivery.status) && delivery.mission?.missionId === canceling.id) ?? null,
  );
  assert.equal(resumedTurn.mission?.kind, "continue", "Resume sends a new continue turn.");
  await runCauseEffect(agents.missions.act({ missionId: canceling.id, action: "stop" }));
  if (resumedTurn.status === "queued") await runCauseEffect(agents.cancelQueuedMessage(night.id, resumedTurn.id));
  assert.equal(mission(night.id, canceling.id).state, "stopped", "A stopped mission stays stopped after a cancel.");
  check("A canceled mission turn in the queue pauses the mission, and resume sends a new turn", {
    turns: canceled.turns,
  });

  script.ask = [{ calls: [{ tool: "ask", arguments: { question: "Ship the build?" } }], reply: "Answered." }];
  writeScript();
  await waitFor("the Lead to be idle before the question", () => idle(lead.id));
  const asking = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Ask before you ship. SCRIPT:ask",
      criteria: ["The owner answered"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: asking.id, action: "start" }));
  const prompt = await waitFor(
    "the mission question",
    () => agents.getRuntimeSnapshot().pendingPrompts.find((item) => item.agentId === lead.id) ?? null,
  );
  assert.ok(agents.missions.ownsTurn(lead.id, prompt.turnId), "The question belongs to a mission turn.");
  await sleep(PROMPT_LIMIT_MS * 3);
  const stillOpen = agents.getRuntimeSnapshot().pendingPrompts.find((item) => item.requestId === prompt.requestId);
  assert.ok(stillOpen, "A question in a mission turn does not expire after the answer limit.");
  await runCauseEffect(agents.respondToPrompt({ requestId: prompt.requestId, answers: { pick: ["Yes"] } }));
  await waitMission(lead.id, asking.id, "the asked turn to end", (item) => item.turns >= 1);
  await runCauseEffect(agents.missions.act({ missionId: asking.id, action: "stop" }));
  script["chat-ask"] = [{ calls: [{ tool: "ask", arguments: { question: "Lunch?" } }], reply: "Ok." }];
  writeScript();
  await waitFor("the Lead to be idle before the chat question", () => idle(lead.id));
  await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "Ask me. SCRIPT:chat-ask" }));
  const chatPrompt = await waitFor(
    "the chat question",
    () => agents.getRuntimeSnapshot().pendingPrompts.find((item) => item.agentId === lead.id) ?? null,
  );
  assert.ok(!agents.missions.ownsTurn(lead.id, chatPrompt.turnId), "A chat question is not a mission question.");
  await sleep(PROMPT_LIMIT_MS * 3);
  const chatOpen = agents
    .getRuntimeSnapshot()
    .pendingPrompts.find((item) => item.requestId === chatPrompt.requestId && item.detached !== true);
  assert.equal(chatOpen, undefined, "A chat question leaves the turn after the answer limit, as before.");
  check("A question in a mission turn never expires; the owner answers it later", {
    waitedMs: PROMPT_LIMIT_MS * 3,
    detached: stillOpen.detached === true,
  });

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
