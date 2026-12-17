import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentEvent, ConversationMessage, Mission, MissionAlert } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import type { SleepSafeClock } from "../src/backend/wake-clock";
import { type MissionCall, type MissionStep, missionCodexSource } from "./mission-fake-codex";
import { browser, OFF_PROVIDERS, prepareFolders, waitFor } from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/mission-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-mission-"));
const { userData, home, fakes } = prepareFolders(root);
const fakeCodex = join(fakes, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;

await writeFile(fakeCodex, missionCodexSource(fakes), { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

class FakeClock implements SleepSafeClock {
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

async function restart(whileStopped?: () => void): Promise<void> {
  await runCauseEffect(agents.stop());
  whileStopped?.();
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

  const codexLog = (): DynamicRecord[] =>
    readFileSync(join(fakes, "codex.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter(isDynamicRecord);
  const started = (key: string) => codexLog().filter((entry) => entry.key === key && entry.started === true);
  const promptsOf = (key: string) =>
    started(key).map((entry) =>
      typeof entry.text === "string" && /final report/iu.test(entry.text) ? "report" : "work",
    );

  const rough = await runCauseEffect(
    agents.createAgent({
      name: "Rough",
      description: "Works on a bad connection.",
      avatarSeed: "rough",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the Rough chat turn to end", () => idle(rough.id));
  script.flaky = [
    { fail: "stream disconnected before completion: 503 Service Unavailable" },
    { fail: "fetch failed" },
    { fail: "Connection reset by peer" },
    { hang: true },
    {
      calls: [
        { tool: "mission_close_criterion", arguments: { criterionId: "$OPEN", evidence: "The backup is complete." } },
      ],
      reply: "The backup is complete.",
    },
  ];
  writeScript();
  const flaky = await runCauseEffect(
    agents.missions.create({
      agentId: rough.id,
      objective: "Copy the backup. SCRIPT:flaky",
      criteria: ["The backup is complete"],
      deadline: new Date(clock.now() + 8 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: flaky.id, action: "start" }));
  const waits: number[] = [];
  for (const failure of [1, 2, 3]) {
    const waiting = await waitMission(
      rough.id,
      flaky.id,
      `failure ${failure} to wait for a retry`,
      (item) => item.turns >= failure && item.nextTurnAt !== null,
    );
    assert.equal(waiting.state, "running", "A network failure does not end or block the mission.");
    assert.equal(waiting.turnsWithoutProgress, 0, "A network failure is not a turn without progress.");
    waits.push(Math.round((Date.parse(waiting.nextTurnAt ?? "") - clock.now()) / 1_000));
    clock.advance(Date.parse(waiting.nextTurnAt ?? "") - clock.now() + 10);
  }
  for (const [index, limit] of [30, 60, 120].entries()) {
    const wait = waits[index] ?? 0;
    assert.ok(wait > limit - 10 && wait <= limit, `Retry ${index + 1} waits ${wait} of ${limit} seconds.`);
  }
  await waitFor("the fourth turn to run", () =>
    codexLog().some((entry) => entry.key === "flaky" && entry.hangs) ? true : null,
  );
  await restart();
  const recovered = await waitMission(rough.id, flaky.id, "the mission to finish after the restart", (item) => {
    if (item.state === "running" && item.nextTurnAt !== null)
      clock.advance(Math.max(0, Date.parse(item.nextTurnAt) - clock.now()) + 10);
    return item.state !== "running";
  });
  assert.equal(recovered.state, "done");
  assert.equal(recovered.turnsWithoutProgress, 0);
  assert.equal(started("flaky").length, 5, "Each turn starts one time.");
  check("A mission survives 3 network failures and a restart in the middle of a turn, and then finishes", {
    waits,
    providerTurns: started("flaky").length,
  });

  await waitFor("the Rough bot to be idle before its deadline", () => idle(rough.id));
  script.cutoff = [
    { calls: [{ tool: "approval", arguments: { command: "rm -rf build" } }], reply: "The turn ended." },
    {
      calls: [{ tool: "approval", arguments: { command: "rm -rf dist" } }],
      reply: "Final report: the build folder is still there.",
    },
  ];
  writeScript();
  const cutoff = await runCauseEffect(
    agents.missions.create({
      agentId: rough.id,
      objective: "Clean the build. SCRIPT:cutoff",
      criteria: ["The build folder is gone"],
      deadline: new Date(clock.now() + hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: cutoff.id, action: "start" }));
  const approval = await waitFor(
    "the approval of the mission turn",
    () => agents.getRuntimeSnapshot().pendingApprovals.find((item) => item.agentId === rough.id) ?? null,
  );
  await sleep(PROMPT_LIMIT_MS + 500);
  assert.equal(mission(rough.id, cutoff.id).turns, 0, "The turn waits for the approval before the deadline.");
  clock.advance(hour + 1_000);
  const closed = await waitMission(
    rough.id,
    cutoff.id,
    "the mission to close at its deadline",
    (item) => item.state !== "running",
  );
  assert.equal(closed.state, "out-of-time");
  assert.equal(closed.reportMissing, undefined, "The report arrived.");
  assert.deepEqual(promptsOf("cutoff"), ["work", "report"], "The running turn ends, then one report turn runs.");
  assert.equal(agents.getRuntimeSnapshot().pendingApprovals.filter((item) => item.agentId === rough.id).length, 0);
  const lateAnswer = await runCauseEffect(
    agents.respondToApproval({ requestId: approval.requestId, decision: "accept" }),
  ).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  assert.ok(lateAnswer, "An answer to an expired approval is refused.");
  const decisions = codexLog().flatMap((entry) =>
    isDynamicRecord(entry.toolResult) && typeof entry.toolResult.decision === "string"
      ? [entry.toolResult.decision]
      : [],
  );
  assert.equal(decisions.length, 2, "The provider gets one answer for each approval.");
  assert.ok(
    decisions.every((decision) => !decision.startsWith("accept")),
    `An expired approval never runs: ${decisions.join(", ")}`,
  );
  check("The deadline passes during a turn: its approval expires and never runs, and one report closes the mission", {
    turns: closed.turns,
    decisions,
    lateAnswer,
  });

  await waitFor("the Rough bot to be idle before the failed report", () => idle(rough.id));
  script.silent = [{ reply: "Looked around." }, { fail: "fetch failed" }];
  writeScript();
  const silent = await runCauseEffect(
    agents.missions.create({
      agentId: rough.id,
      objective: "Watch the server. SCRIPT:silent",
      criteria: ["The server is fixed"],
      deadline: new Date(clock.now() + hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: silent.id, action: "start" }));
  await waitMission(
    rough.id,
    silent.id,
    "the first silent turn",
    (item) => item.turns >= 1 && item.nextTurnAt !== null,
  );
  clock.advance(hour + 1_000);
  for (const turns of [2, 3]) {
    const waiting = await waitMission(
      rough.id,
      silent.id,
      `report try ${turns - 1} to wait`,
      (item) => item.turns >= turns && item.nextTurnAt !== null,
    );
    clock.advance(Date.parse(waiting.nextTurnAt ?? "") - clock.now() + 10);
  }
  const noReport = await waitMission(
    rough.id,
    silent.id,
    "the mission to close without a report",
    (item) => item.state !== "running",
  );
  assert.equal(noReport.state, "out-of-time");
  assert.equal(noReport.reportMissing, true);
  assert.deepEqual(promptsOf("silent"), ["work", "report", "report", "report"]);
  await restart();
  assert.equal(mission(rough.id, silent.id).reportMissing, true, "The card still says that the report is missing.");
  clock.advance(hour);
  await sleep(300);
  assert.equal(started("silent").length, 4, "No report turn runs after the mission closed.");
  check("A report that fails 3 times closes the mission as out of time without a report, and it says so", {
    turns: noReport.turns,
  });

  await waitFor("the Rough bot to be idle before the owner stop", () => idle(rough.id));
  script.halt = [{ hang: true }, { reply: "This turn must not run." }];
  writeScript();
  const halted = await runCauseEffect(
    agents.missions.create({
      agentId: rough.id,
      objective: "Sort the logs. SCRIPT:halt",
      criteria: ["The logs are sorted"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: halted.id, action: "start" }));
  const haltedTurn = await waitFor("the halted turn to run", () => {
    const entry = codexLog().find((item) => item.key === "halt" && item.hangs === true);
    return typeof entry?.turnId === "string" ? entry.turnId : null;
  });
  await runCauseEffect(agents.interrupt(rough.id, haltedTurn));
  const afterStop = await waitMission(
    rough.id,
    halted.id,
    "the stopped turn to pause",
    (item) => item.state !== "running",
  );
  assert.equal(afterStop.state, "paused", "An owner Stop pauses the mission.");
  clock.advance(hour);
  await sleep(300);
  assert.equal(started("halt").length, 1, "An owner Stop is never retried.");
  await runCauseEffect(agents.missions.act({ missionId: halted.id, action: "stop" }));
  check("An owner Stop pauses the mission and is never retried");

  await waitFor("the Rough bot to be idle before the old record", () => idle(rough.id));
  script.legacy = [
    { hang: true },
    {
      calls: [
        { tool: "mission_close_criterion", arguments: { criterionId: "$OPEN", evidence: "The list is sorted." } },
      ],
      reply: "Sorted.",
    },
  ];
  writeScript();
  const legacy = await runCauseEffect(
    agents.missions.create({
      agentId: rough.id,
      objective: "Sort the list. SCRIPT:legacy",
      criteria: ["The list is sorted"],
      deadline: new Date(clock.now() + 4 * hour).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: legacy.id, action: "start" }));
  await waitFor("the old turn to run", () =>
    codexLog().some((entry) => entry.key === "legacy" && entry.hangs) ? true : null,
  );
  const senderKinds = () =>
    opened.database.connection
      .prepare("SELECT DISTINCT sender_kind FROM projection_mailbox_messages WHERE text LIKE '%SCRIPT:legacy%'")
      .all()
      .map((row) => row.sender_kind);
  await restart(() => {
    assert.deepEqual(senderKinds(), ["mission"], "A mission turn is stored with its own sender kind.");
    opened.database.connection
      .prepare(
        "UPDATE projection_mailbox_messages SET sender_kind = 'user', message_json = json_set(message_json, '$.sender', json('{\"kind\":\"user\"}')) WHERE text LIKE '%SCRIPT:legacy%'",
      )
      .run();
  });
  const oldTurns = (await missionTurnMessages(rough.id)).filter((message) => message.mission?.missionId === legacy.id);
  assert.equal(oldTurns.length, 1, "The old record still loads as a mission message.");
  const legacyDone = await waitMission(rough.id, legacy.id, "the old mission to finish", (item) => {
    if (item.state === "running" && item.nextTurnAt !== null)
      clock.advance(Math.max(0, Date.parse(item.nextTurnAt) - clock.now()) + 10);
    return item.state !== "running";
  });
  assert.equal(legacyDone.state, "done");
  check("A mission turn that an older version stored as an owner message still loads, and the mission goes on", {
    turns: legacyDone.turns,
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
