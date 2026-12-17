import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CONVERSATION_SNAPSHOT_MESSAGE_LIMIT,
  type ConversationWorkRun,
  type QueueDelivery,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import { endWorkRun } from "../src/backend/agent/work-run-cards";
import {
  browser,
  FakeBuilders,
  fakeCodexSource,
  OFF_PROVIDERS,
  prepareFolders,
  release,
  type ScriptCall,
  type ScriptStep,
  waitFor,
  writeScript,
} from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/teammate-reply-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-teammate-reply-"));
const { userData, home, fakes } = prepareFolders(root);
const fakeCodex = join(fakes, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
await writeFile(fakeCodex, fakeCodexSource(fakes), { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { StoredStateFailure } = await import("../src/backend/stored-state-effects");
const { MarionDatabase } = await import("../src/backend/marion-database");

type Service = InstanceType<typeof AgentService>;
const report: {
  checks: Array<{ name: string; oldCodePath: string; detail?: unknown }>;
  passed: boolean;
  error?: string;
  queues?: unknown;
} = { checks: [], passed: false };
const script: Record<string, ScriptStep[]> = {};
const only = process.env.TEAMMATE_REPLY_ONLY?.split(",") ?? null;
const selected = (key: string) => only === null || only.includes(key);

function open(builders: FakeBuilders) {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: OFF_PROVIDERS,
    personalTools: builders.host,
  });
  return { database, mailbox, agents };
}

let builders = new FakeBuilders();
let opened = open(builders);
let agents: Service = opened.agents;

const ended = (status: string) => !["queued", "starting", "running"].includes(status);
const idle = (agentId: string) => agents.listQueue(agentId).deliveries.every((delivery) => ended(delivery.status));

async function createAgent(name: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Checks teammate replies.",
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name} to finish the first turn`, () => idle(agent.id));
  return agent;
}

function answersTo(leadId: string, requestId: string, fromId: string): QueueDelivery[] {
  return agents
    .listQueue(leadId)
    .deliveries.filter(
      (delivery) =>
        delivery.replyToMessageId === requestId &&
        delivery.sender.kind === "agent" &&
        delivery.sender.agentId === fromId,
    );
}

function requestFrom(teamId: string, leadId: string, before: ReadonlySet<string>): QueueDelivery | null {
  return (
    agents
      .listQueue(teamId)
      .deliveries.find(
        (delivery) =>
          !before.has(delivery.id) &&
          delivery.sender.kind === "agent" &&
          delivery.sender.agentId === leadId &&
          delivery.expectsReply !== false,
      ) ?? null
  );
}

async function ask(leadId: string, teamId: string, key: string, team: ScriptStep[]): Promise<QueueDelivery> {
  script[`lead-${key}`] = [
    {
      calls: [
        {
          tool: "send_message",
          arguments: { recipientAgentIds: [teamId], text: `SCRIPT:team-${key} Please do ${key}.`, expectsReply: true },
        },
      ],
      reply: `Asked for ${key}.`,
    },
  ];
  script[`team-${key}`] = team;
  writeScript(fakes, script);
  const before = new Set(agents.listQueue(teamId).deliveries.map((delivery) => delivery.id));
  await runCauseEffect(agents.sendMessage({ agentId: leadId, text: `SCRIPT:lead-${key}` }));
  return waitFor(`the ${key} request to reach the teammate`, () => requestFrom(teamId, leadId, before));
}

function askCoder(folder: string, prompt: string): ScriptCall {
  return { tool: "ask_coder", arguments: { provider: "codex", folder, prompt } };
}

async function settled(leadId: string, teamId: string): Promise<void> {
  await waitFor("both agents to be idle", () => idle(leadId) && idle(teamId));
  await new Promise((done) => setTimeout(done, 300));
  await waitFor("both agents to stay idle", () => idle(leadId) && idle(teamId));
}

async function exactlyOneAnswer(leadId: string, teamId: string, requestId: string, label: string) {
  const answer = await waitFor(`the answer to ${label}`, () => answersTo(leadId, requestId, teamId)[0]);
  await settled(leadId, teamId);
  const all = answersTo(leadId, requestId, teamId);
  assert.equal(all.length, 1, `${label}: the request has exactly one answer, not ${all.length}.`);
  return answer;
}

function builderRunsOf(agentId: string): string[] {
  return builders.host.coder
    .running()
    .filter((run) => run.agentId === agentId)
    .map((run) => run.runId);
}

async function restart(): Promise<void> {
  await runCauseEffect(agents.stop());
  opened.database.close();
  builders = new FakeBuilders(builders.unsettled);
  opened = open(builders);
  agents = opened.agents;
  await runCauseEffect(agents.initialize());
}

function check(name: string, oldCodePath: string, detail?: unknown) {
  report.checks.push({ name, oldCodePath, ...(detail === undefined ? {} : { detail }) });
}

try {
  writeScript(fakes, script);
  await runCauseEffect(agents.initialize());
  const lead = await createAgent("Lead");
  const team = await createAgent("Team");
  const folder = agents.listAgents().find((agent) => agent.id === team.id)?.workspacePath;
  assert.ok(folder, "The teammate has a workspace folder.");

  if (selected("a")) {
    const request = await ask(lead.id, team.id, "a", [
      { calls: [askCoder(folder, "Fix the bug A.")], reply: "Started a Builder for this." },
      { reply: "FINAL REPORT A: the bug is fixed." },
    ]);
    const [runId] = await waitFor(
      "the Builder to start",
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    assert.equal(answersTo(lead.id, request.messageId, team.id).length, 0, "The start note is not sent as the answer.");
    await builders.finish(runId ?? "", "completed", "The Builder fixed bug A. SCRIPT:team-a");
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the Builder request");
    assert.match(answer.text, /FINAL REPORT A/u);
    check(
      "A Builder started in the turn holds the answer, and the final report turn answers the request once",
      "Old code relayed 'Started a Builder for this.' at once, so the 'no answer before the Builder ends' assertion fails.",
    );
  }

  if (selected("b")) {
    const request = await ask(lead.id, team.id, "b", [
      {
        calls: [askCoder(folder, "Fix part one."), askCoder(folder, "Fix part two.")],
        reply: "Started two Builders.",
      },
      { reply: "REPORT ONE" },
      { reply: "REPORT TWO" },
    ]);
    const runIds = await waitFor(
      "both Builders to start",
      () => builderRunsOf(team.id).length === 2 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    await builders.finish(runIds[0] ?? "", "completed", "Part one done. SCRIPT:team-b");
    await settled(lead.id, team.id);
    assert.equal(answersTo(lead.id, request.messageId, team.id).length, 0, "The answer waits for the second Builder.");
    await builders.finish(runIds[1] ?? "", "completed", "Part two done. SCRIPT:team-b");
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the two-Builder request");
    assert.match(answer.text, /REPORT ONE/u);
    assert.match(answer.text, /REPORT TWO/u);
    check(
      "Two Builders: the answer waits for both reports and holds both",
      "Old code relayed the start note and dropped both reports.",
    );
  }

  if (selected("c")) {
    const request = await ask(lead.id, team.id, "c", [
      { calls: [askCoder(folder, "Fix bug C.")], reply: "Started a Builder." },
    ]);
    const [runId] = await waitFor(
      "the C Builder to start",
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    script["team-c-report"] = [
      {
        calls: [
          {
            tool: "send_message",
            arguments: {
              recipientAgentIds: [lead.id],
              replyToMessageId: request.messageId,
              text: "EXPLICIT ANSWER C",
              expectsReply: false,
            },
          },
        ],
        reply: "I sent the answer.",
      },
    ];
    writeScript(fakes, script);
    await builders.finish(runId ?? "", "completed", "Bug C fixed. SCRIPT:team-c-report");
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the request with send_message");
    assert.match(answer.text, /EXPLICIT ANSWER C/u);
    check("No double relay when the bot also used send_message", "Old code sent the start note first.");
  }

  for (const [key, outcome, pattern] of [
    ["d", "failed", /Builder that the teammate started for this request failed/u],
    ["e", "stopped", /was stopped before it finished/u],
  ] as const) {
    if (!selected(key)) continue;
    const request = await ask(lead.id, team.id, key, [
      { calls: [askCoder(folder, `Fix bug ${key}.`)], reply: "Started a Builder." },
      { reply: `Report ${key}.` },
    ]);
    const [runId] = await waitFor(
      `the ${key} Builder to start`,
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    if (outcome === "stopped") await runCauseEffect(agents.stopBuilderRuns(team.id, runId));
    else await builders.finish(runId ?? "", "failed", `The Builder failed. SCRIPT:team-${key}`);
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, `the ${outcome} Builder request`);
    assert.match(answer.text, pattern);
    check(
      `A Builder that ${outcome === "failed" ? "fails" : "is stopped"} gives one failure note`,
      "Old code sent only the start note.",
    );
  }

  if (selected("f")) {
    let restartCard: { card: ConversationWorkRun; turnId: string; threadId: string } | null = null;
    let restartRequest = "";
    let lostCard: { card: ConversationWorkRun; turnId: string; threadId: string } | null = null;
    let lostRequest = "";
    for (const key of ["f", "g"]) {
      const request = await ask(lead.id, team.id, key, [
        { calls: [askCoder(folder, `Fix bug ${key}.`)], reply: "Started a Builder." },
        { reply: `REPORT AFTER RESTART ${key.toUpperCase()}` },
      ]);
      await waitFor(`the ${key} Builder to start`, () => builderRunsOf(team.id).length === 1);
      await settled(lead.id, team.id);
      const conversation = await runCauseEffect(agents.readConversation(team.id));
      const message = conversation.messages.findLast(
        (item) => item.workRun?.kind === "coder" && item.workRun.status === "running",
      );
      assert.ok(message?.workRun && message.turnId && conversation.threadId, "The running Builder card is saved.");
      const saved = { card: message.workRun, turnId: message.turnId, threadId: conversation.threadId };
      builders.runs.clear();
      if (key === "f") {
        restartCard = saved;
        restartRequest = request.messageId;
      } else {
        lostCard = saved;
        lostRequest = request.messageId;
      }
    }
    await restart();
    assert.ok(restartCard && lostCard);
    await runCauseEffect(
      agents.reportBuilderThreadRun(team.id, {
        ...restartCard,
        handoff: "Fix bug f.",
        completion: {
          card: endWorkRun(restartCard.card, { status: "completed", error: null }),
          text: "The Builder finished after the restart. SCRIPT:team-f",
        },
      }),
    );
    const afterRestart = await exactlyOneAnswer(lead.id, team.id, restartRequest, "the request after a restart");
    assert.match(afterRestart.text, /REPORT AFTER RESTART F/u);
    check("The Builder hold survives an app restart and the report answers the request", "Old code kept no hold.");
    await runCauseEffect(agents.recoverCoderRun(team.id, { ...lostCard, handoff: "Fix bug g." }));
    const lost = await exactlyOneAnswer(lead.id, team.id, lostRequest, "the request of a lost Builder");
    assert.match(lost.text, /stopped when Marion Agent restarted/u);
    check("A Builder lost in a restart gives one failure note", "Old code sent only the start note.");
  }

  if (selected("h")) {
    const request = await ask(lead.id, team.id, "h", [{ ghost: true }]);
    const turnId = await waitFor("the ghost turn to start", () => {
      const delivery = agents.listQueue(team.id).deliveries.find((item) => item.id === request.id);
      return delivery?.status === "running" && delivery.turnId;
    });
    await runCauseEffect(agents.interrupt(team.id, turnId));
    const note = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the orphaned turn");
    assert.match(note.text, /Marion Agent note/u);
    check(
      "settleOrphanedTurn answers the requester with one failure note",
      "Old code marked the delivery interrupted and sent nothing, so waitFor times out.",
    );
  }

  if (selected("i")) {
    const request = await ask(lead.id, team.id, "i", [{ early: true }]);
    const note = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the early turn/completed race");
    assert.match(note.text, /Marion Agent note/u);
    check(
      "An early turn/completed before turn/start returns gives one failure note",
      "Old code marked the delivery interrupted in DrainScheduler and sent nothing.",
    );
  }

  if (selected("j")) {
    const request = await ask(lead.id, team.id, "j", [{ gate: "j" }]);
    script["team-j"] = [
      {
        calls: [
          {
            tool: "send_message",
            arguments: {
              recipientAgentIds: [lead.id],
              replyToMessageId: request.messageId,
              text: "SCRIPT:lead-j-answer Which file should I change?",
              expectsReply: true,
            },
          },
        ],
        reply: "I asked Lead a question.",
      },
    ];
    script["lead-j-answer"] = [{ reply: "Change main.ts." }];
    writeScript(fakes, script);
    release(fakes, "j");
    const followUp = await waitFor("the follow-up question to reach Lead", () =>
      agents
        .listQueue(lead.id)
        .deliveries.find(
          (delivery) =>
            delivery.replyToMessageId === request.messageId &&
            delivery.sender.kind === "agent" &&
            delivery.sender.agentId === team.id &&
            delivery.expectsReply !== false,
        ),
    );
    const answer = await exactlyOneAnswer(team.id, lead.id, followUp.messageId, "the multi-round follow-up");
    assert.match(answer.text, /main\.ts/u);
    check(
      "A follow-up question to the agent that started the thread gets its answer",
      "Old code suppressed the relay because chainOriginAgentId was the answering agent.",
    );
  }

  if (selected("k")) {
    const first = await ask(lead.id, team.id, "k", [{ hold: "k", reply: "Done with the first request." }]);
    await waitFor("the first request turn to run", () =>
      agents.listQueue(team.id).deliveries.some((item) => item.id === first.id && item.status === "running"),
    );
    const helper = await createAgent("Helper");
    const second = await ask(helper.id, team.id, "l", [{ reply: "Not used." }]);
    await waitFor("the second request to be steered", () =>
      agents.listQueue(team.id).deliveries.some((item) => item.id === second.id && item.status === "running"),
    );
    release(fakes, "k");
    const firstAnswer = await exactlyOneAnswer(lead.id, team.id, first.messageId, "the first request");
    assert.match(firstAnswer.text, /Done with the first request/u);
    const note = await exactlyOneAnswer(helper.id, team.id, second.messageId, "the steered request");
    assert.match(note.text, /went into a running turn/u);
    check(
      "A steered request on a turn that completes without answering it gets one failure note",
      "Old code never called answerFailedRequest for a completed turn.",
    );
  }

  if (selected("m")) {
    const request = await ask(lead.id, team.id, "m", [
      { calls: [askCoder(folder, "Fix bug M fast.")], hold: "m", reply: "Started a Builder." },
      { reply: "FAST REPORT M" },
    ]);
    const [runId] = await waitFor(
      "the fast Builder to start",
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await builders.finish(runId ?? "", "completed", "Bug M fixed fast. SCRIPT:team-m");
    await waitFor("the report of the fast Builder", () =>
      agents.listQueue(team.id).deliveries.some((item) => item.text.includes("Bug M fixed fast.")),
    );
    release(fakes, "m");
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the fast Builder request");
    assert.match(answer.text, /FAST REPORT M/u);
    check(
      "A Builder that ends while its start turn still runs gives one answer, no hang",
      "HEAD answers with the start note. The round 1 hold code held the run again (found in review).",
    );
  }

  if (selected("n")) {
    const request = await ask(lead.id, team.id, "n", [
      { calls: [askCoder(folder, "Fix bug N.")], reply: "Started a Builder." },
      { hold: "n", reply: "Not reached." },
    ]);
    const [runId] = await waitFor(
      "the N Builder to start",
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    await builders.finish(runId ?? "", "completed", "Bug N fixed. SCRIPT:team-n");
    await waitFor("the report turn to run", () =>
      agents
        .listQueue(team.id)
        .deliveries.some((item) => item.text.includes("Bug N fixed.") && item.status === "running"),
    );
    await restart();
    const note = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the orphan hold at boot");
    assert.match(note.text, /Marion Agent note/u);
    check(
      "A hold whose report turn a restart cut off ends in one failure note at boot",
      "HEAD answers with the start note. The round 1 hold code kept the hold open.",
    );
  }

  if (selected("p")) {
    const request = await ask(lead.id, team.id, "p", [
      {
        calls: [askCoder(folder, "Fix part P one."), askCoder(folder, "Fix part P two.")],
        reply: "Started two Builders.",
      },
      { reply: "The first part failed at the build." },
      { reply: "REPORT P TWO is done." },
    ]);
    const runIds = await waitFor(
      "both P Builders to start",
      () => builderRunsOf(team.id).length === 2 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    await builders.finish(runIds[0] ?? "", "failed", "The first P Builder failed. SCRIPT:team-p");
    await settled(lead.id, team.id);
    assert.equal(answersTo(lead.id, request.messageId, team.id).length, 0, "The answer waits for the running sibling.");
    await builders.finish(runIds[1] ?? "", "completed", "Part P two done. SCRIPT:team-p");
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the request with one failed sibling");
    assert.match(answer.text, /REPORT P TWO is done/u);
    assert.match(answer.text, /The first part failed at the build/u);
    assert.match(answer.text, /1 of 2 Builders for this request did not finish/u);
    check(
      "One failed Builder does not end its running sibling, and one answer tells both outcomes",
      "Old code sent the failure note at once and dropped the report of the sibling.",
    );
  }

  if (selected("q")) {
    const request = await ask(lead.id, team.id, "q", [
      { calls: [askCoder(folder, "Fix bug Q.")], reply: "Started a Builder." },
    ]);
    const [runId] = await waitFor(
      "the Q Builder to start",
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    const conversation = await runCauseEffect(agents.readConversation(team.id));
    const card = conversation.messages.find((message) => message.workRun?.id === runId);
    const { threadId } = conversation;
    assert.ok(card?.workRun && threadId, "The running Q card is saved.");
    const stoppedCard = { ...card, workRun: endWorkRun(card.workRun, { status: "stopped", error: null }) };
    const later = Array.from({ length: 130 }, (_, index) => ({
      id: `later-${index}`,
      author: "assistant" as const,
      status: "completed" as const,
      createdAt: new Date(Date.now() + index).toISOString(),
      text: `Later message ${index}`,
    }));
    opened.database.persistConversationChanges({
      agentId: team.id,
      threadId,
      activeTurnId: null,
      changedMessages: [stoppedCard, ...later],
      eventType: "test.later-messages",
    });
    builders.runs.clear();
    builders.unsettled.clear();
    await restart();
    const { messages } = await runCauseEffect(agents.readConversation(team.id));
    const newer = messages.length - 1 - messages.findIndex((message) => message.id === card.id);
    assert.ok(newer > CONVERSATION_SNAPSHOT_MESSAGE_LIMIT, `Only ${newer} messages are newer than the card.`);
    const note = await exactlyOneAnswer(lead.id, team.id, request.messageId, "the stopped Builder behind 130 messages");
    assert.match(note.text, /was stopped before it finished/u);
    check(
      "After a restart, a stopped Builder whose card is older than the loaded messages still gives one answer",
      "Old code ignored stopped cards and looked only at the loaded messages, so the request stayed open.",
    );
  }

  for (const [key, failure] of [
    ["r", "before"],
    ["s", "after"],
    ["t", "restart"],
  ] as const) {
    if (!selected(key)) continue;
    const request = await ask(lead.id, team.id, key, [
      { calls: [askCoder(folder, `Fix bug ${key}.`)], reply: "Started a Builder." },
      { reply: `REPORT ${key.toUpperCase()}` },
    ]);
    const [runId] = await waitFor(
      `the ${key} Builder to start`,
      () => builderRunsOf(team.id).length === 1 && builderRunsOf(team.id),
    );
    await settled(lead.id, team.id);
    const { mailbox } = opened;
    const enqueue = mailbox.enqueue;
    let failures = 0;
    mailbox.enqueue = (input) => {
      if (input.replyToMessageId !== request.messageId || (failure !== "restart" && failures > 0))
        return enqueue(input);
      failures += 1;
      const refused = Effect.fail(new StoredStateFailure({ cause: new Error("The disk is full.") }));
      return failure === "after" ? enqueue(input).pipe(Effect.andThen(refused)) : refused;
    };
    await builders.finish(runId ?? "", "completed", `Bug ${key} fixed. SCRIPT:team-${key}`);
    await waitFor("the failed send", () => failures > 0);
    if (failure === "restart") {
      await settled(lead.id, team.id);
      assert.equal(answersTo(lead.id, request.messageId, team.id).length, 0, "Nothing was sent before the restart.");
      await restart();
    }
    const answer = await exactlyOneAnswer(lead.id, team.id, request.messageId, `the answer after a failed send ${key}`);
    assert.match(answer.text, new RegExp(`REPORT ${key.toUpperCase()}`, "u"));
    await new Promise((done) => setTimeout(done, 3_000));
    assert.equal(answersTo(lead.id, request.messageId, team.id).length, 1, "A retry sent the answer again.");
    check(
      failure === "before"
        ? "A held answer whose send failed is sent again and arrives once"
        : failure === "after"
          ? "A send that failed after the message was saved is not repeated"
          : "A held answer whose send failed arrives once after a restart",
      "Old code removed the hold before the send, so a failed send lost the answer.",
    );
  }

  if (selected("o")) {
    script["team-o"] = [
      {
        calls: [
          {
            tool: "ask_user",
            arguments: {
              questions: [
                {
                  id: "color",
                  header: "Color",
                  question: "Which color do you want?",
                  options: [
                    { label: "Blue", description: "A calm color." },
                    { label: "Green", description: "A fresh color." },
                  ],
                },
              ],
            },
          },
        ],
        hold: "o-never",
        reply: "Not reached.",
      },
      { reply: "Blue it is." },
    ];
    writeScript(fakes, script);
    await runCauseEffect(agents.sendMessage({ agentId: team.id, text: "SCRIPT:team-o Pick a color for me." }));
    const teamPrompt = () => agents.getRuntimeSnapshot().pendingPrompts.find((prompt) => prompt.agentId === team.id);
    await waitFor("the owner decision card", teamPrompt);
    await restart();
    const restored = await waitFor("the owner decision card after a restart", teamPrompt);
    const card = (await runCauseEffect(agents.readConversation(team.id))).messages.find(
      (message) => message.questionPrompt?.requestId === restored.requestId,
    );
    assert.equal(card?.questionPrompt?.resolution, null, "The card in the chat is still open after a restart.");
    assert.equal(restored.detached, true, "The restored card waits for a late answer.");
    const before = new Set(agents.listQueue(team.id).deliveries.map((delivery) => delivery.id));
    await runCauseEffect(agents.respondToPrompt({ requestId: restored.requestId, answers: { color: ["Blue"] } }));
    const lateAnswers = () =>
      agents
        .listQueue(team.id)
        .deliveries.filter((delivery) => !before.has(delivery.id) && delivery.text.includes("Blue"));
    await waitFor("the late answer to reach the bot", () => lateAnswers().length > 0 && idle(team.id));
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(lateAnswers().length, 1, `The bot gets the answer once, not ${lateAnswers().length} times.`);
    assert.equal(teamPrompt(), undefined, "The answered card leaves the attention list.");
    await restart();
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(teamPrompt(), undefined, "A second restart does not show the answered card again.");
    const resolved = (await runCauseEffect(agents.readConversation(team.id))).messages.find(
      (message) => message.id === card?.id,
    );
    assert.equal(resolved?.questionPrompt?.resolution?.status, "answered", "The card in the chat shows the answer.");
    check(
      "An owner decision card survives a restart, and the late answer reaches the bot once",
      "HEAD expires the card at boot.",
    );
  }

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  report.queues = agents.listAgents().map((agent) => ({
    name: agent.name,
    deliveries: agents
      .listQueue(agent.id)
      .deliveries.slice(-4)
      .map((delivery) => `${delivery.status} ${delivery.text.slice(0, 60)}`),
  }));
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  opened.database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
