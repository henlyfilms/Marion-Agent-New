import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AGENT_PROVIDERS,
  type AgentEvent,
  type LearningSettings,
  type SkillConversationEvent,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { ApprovalAutomationPolicy } from "../src/backend/agent/approval-automation";
import type { LearnedSkillDraft, SkillLearner } from "../src/backend/agent/skill-learning";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { LearningSkillHost } from "../src/backend/learning/learning-targets";

const OUT = resolve(import.meta.dirname, "../.marion-build/learning-loop-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-learning-loop-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");
const writerPath = join(root, "writer.json");
const REVIEW_MARKER = "You keep the long-term memory of the agent";
const WRITER_MARKER = "You keep the skills of the agent";

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { REGRESSION_RULE } = await import("../src/backend/learning/learning-rules");
const { readLivingFiles, restoreInstructionsFile, splitInstructionsFile } = await import(
  "../src/backend/learning/living-files"
);

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const CONTROL = ${JSON.stringify(controlPath)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (turn, text) => {
  const item = { type: "agentMessage", id: "message-" + turn.turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId: turn.threadId, turnId: turn.turnId, item } });
  write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turn.turnId, status: "completed" } } });
};
const callNext = (turn) => {
  const call = turn.calls.shift();
  if (!call) return setTimeout(() => finish(turn, "Done."), 5);
  const id = "tool-" + turn.turnId + "-" + turn.calls.length;
  waiting.set(id, turn);
  write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: call.tool, arguments: call.arguments } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [
      { model: "gpt-6-luna", displayName: "GPT-6 Luna" },
      { model: "gpt-6-astra", displayName: "GPT-6 Astra" },
      { model: "gpt-6-unpriced", displayName: "GPT-6 Unpriced" },
    ] } });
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
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const turn = { threadId: params.threadId, turnId, calls: [] };
      if (text.includes(${JSON.stringify(WRITER_MARKER)})) {
        log({ method: "writer", text, model: params.model });
        return setTimeout(() => finish(turn, JSON.parse(fs.readFileSync(${JSON.stringify(writerPath)}, "utf8")).answer), 5);
      }
      if (text.includes(${JSON.stringify(REVIEW_MARKER)})) {
        const control = JSON.parse(fs.readFileSync(CONTROL, "utf8"));
        log({ method: "review", text, model: params.model });
        return setTimeout(() => finish(turn, control.answer), control.delayMs || 5);
      }
      const named = /<<CALLS([\\s\\S]*?)CALLS>>/.exec(text.split("--- current message ---").at(-1));
      turn.calls = named ? JSON.parse(named[1]) : [];
      log({ method: "turn", text });
      if (text.split("--- current message ---").at(-1).includes("FAIL-THIS-TURN"))
        return setTimeout(() => write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status: "failed", error: { message: "The run crashed." } } } }), 5);
      return callNext(turn);
    }
    case "turn/interrupt": {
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
        log({ method: "toolResult", result: message.result });
        callNext(turn);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const report: {
  checks: { name: string; passed: boolean; detail?: unknown }[];
  passed: boolean;
  checkedAt?: string;
  error?: string;
} = { checks: [], passed: false };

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

function reviews(): string[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line): { method: string; text: string } => JSON.parse(line))
    .filter((entry) => entry.method === "review")
    .map((entry) => entry.text);
}

function control(answer: unknown) {
  writeFileSync(controlPath, JSON.stringify({ answer: typeof answer === "string" ? answer : JSON.stringify(answer) }));
}

async function check(name: string, run: () => Promise<unknown>) {
  const detail = await run();
  report.checks.push({ name, passed: true, detail });
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
writeFileSync(writerPath, JSON.stringify({ answer: "Not JSON." }));
control({ operations: [] });

const learningSettings: LearningSettings = {
  enabled: true,
  consolidation: false,
  autoSaveMemories: false,
  learnEveryTurn: true,
  agentsOff: [],
};
const events: AgentEvent[] = [];

interface StoredSkill {
  agentId: string;
  name: string;
  description: string;
  instructions: string;
  revision: number;
}
const skillStore = new Map<string, StoredSkill>();
const removedSkills = new Map<string, StoredSkill>();
let skillCount = 0;
let fullAccess = false;
const skillId = () => `local-skill-00000000-0000-4000-8000-${String(++skillCount).padStart(12, "0")}`;
const missingSkill = (id: string) => new Error(`No skill ${id}.`);

function readSkill(id: string): Effect.Effect<StoredSkill, Error> {
  const skill = skillStore.get(id);
  return skill ? Effect.succeed(skill) : Effect.fail(missingSkill(id));
}

const skillLearner: SkillLearner = {
  read: (id) =>
    readSkill(id).pipe(
      Effect.map((skill) => ({
        description: skill.description,
        instructions: skill.instructions,
        revision: skill.revision,
      })),
    ),
  save: (agentId, draft: LearnedSkillDraft) =>
    Effect.suspend((): Effect.Effect<SkillConversationEvent, Error> => {
      if (draft.action === "create") {
        const id = skillId();
        skillStore.set(id, {
          agentId,
          name: draft.name,
          description: draft.description,
          instructions: draft.instructions,
          revision: 1,
        });
        return Effect.succeed({ action: "created", skillId: id, revision: 1, skillName: draft.name });
      }
      const current = skillStore.get(draft.skillId);
      if (!current) return Effect.fail(missingSkill(draft.skillId));
      const next = {
        ...current,
        description: draft.description,
        instructions: draft.instructions,
        revision: current.revision + 1,
      };
      skillStore.set(draft.skillId, next);
      return Effect.succeed({
        action: "revised",
        skillId: draft.skillId,
        revision: next.revision,
        skillName: next.name,
      });
    }),
};

const learningSkills: Omit<LearningSkillHost, "write"> = {
  list: (agentId) =>
    Effect.sync(() =>
      [...skillStore.entries()]
        .filter(([, skill]) => skill.agentId === agentId)
        .map(([id, skill]) => ({ skillId: id, name: skill.name, description: skill.description })),
    ),
  read: (id) =>
    readSkill(id).pipe(
      Effect.map((skill) => ({
        skillId: id,
        revision: skill.revision,
        description: skill.description,
        instructions: skill.instructions,
      })),
    ),
  revert: (_agentId, snapshot) =>
    readSkill(snapshot.skillId).pipe(
      Effect.flatMap((skill) =>
        Effect.sync(() =>
          skillStore.set(snapshot.skillId, {
            ...skill,
            description: snapshot.description,
            instructions: snapshot.instructions,
            revision: skill.revision + 1,
          }),
        ),
      ),
      Effect.asVoid,
    ),
  remove: (_agentId, id) =>
    readSkill(id).pipe(
      Effect.flatMap((skill) =>
        Effect.sync(() => {
          removedSkills.set(id, skill);
          return skillStore.delete(id);
        }),
      ),
      Effect.asVoid,
    ),
  reinstall: (_agentId, id) =>
    Effect.suspend(() => {
      const skill = removedSkills.get(id);
      if (!skill) return Effect.fail(missingSkill(id));
      skillStore.set(id, skill);
      removedSkills.delete(id);
      return Effect.void;
    }),
};

const approvalAutomation: ApprovalAutomationPolicy = {
  autoApproves: () => false,
  fullAccess: () => fullAccess,
  set: () => Effect.fail({ cause: new Error("This check does not change approval settings.") }),
};

function writer(description: string, instructions: string) {
  writeFileSync(writerPath, JSON.stringify({ answer: JSON.stringify({ description, instructions }) }));
}

function open() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const service = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    memoryReviewInterval: () => 20,
    learning: {
      settings: {
        settings: () => learningSettings,
        lastConsolidationAt: () => Date.now(),
        consolidated: () => Effect.void,
      },
      skills: learningSkills,
    },
    reviewSkills: (agentId) =>
      Effect.sync(() =>
        [...skillStore.entries()]
          .filter(([, skill]) => skill.agentId === agentId)
          .map(([id, skill]) => ({ skillId: id, name: skill.name, description: skill.description })),
      ),
    reviewSkillsFull: () => Effect.succeed(false),
    skillLearning: () => "ask",
    skillLearner: () => skillLearner,
    approvalAutomation,
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  });
  service.on("event", (event) => events.push(event));
  return { database, store, mailbox, service };
}
let { database, store, mailbox, service } = open();
async function restart(edit?: () => void) {
  await runCauseEffect(service.stop());
  database.close();
  edit?.();
  ({ database, store, mailbox, service } = open());
  await runCauseEffect(service.initialize());
}

const ended = (status: string | undefined) =>
  status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled";

async function createAgent(name: string) {
  const before = reviews().length;
  const agent = await runCauseEffect(
    service.createAgent({
      name,
      description: "Checks the learning loop.",
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name}'s first turn`, () =>
    service.listQueue(agent.id).deliveries.every((delivery) => ended(delivery.status)),
  );
  await waitFor(`the review of ${name}'s first turn`, () =>
    reviews()
      .slice(before)
      .some((prompt) => prompt.includes('"text":"Hello."')),
  );
  return agent;
}

async function send(agentId: string, text: string, expected = "completed") {
  const before = reviews().length;
  const receipt = await runCauseEffect(service.sendMessage({ agentId, text, attachmentDraftIds: [] }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, "The message has a delivery.");
  const status = await waitFor(`"${text.slice(0, 40)}" to end`, () => {
    const value = mailbox.getDelivery(deliveryId)?.delivery.status;
    return ended(value) ? value : null;
  });
  assert.equal(status, expected, `"${text.slice(0, 40)}" ends as ${expected}.`);
  return before;
}

async function sendAndReview(agentId: string, text: string) {
  const start = JSON.stringify(text.slice(0, 40)).slice(1, -1);
  const before = await send(agentId, text);
  return await waitFor(`the review after "${text.slice(0, 40)}"`, () =>
    reviews()
      .slice(before)
      .find((prompt) => prompt.includes(start)),
  );
}

function learningDb() {
  const db = new DatabaseSync(join(userData, "learning.db"));
  return {
    rows: (sql: string, ...params: (string | number | null)[]) => {
      try {
        return db
          .prepare(sql)
          .all(...params)
          .map((row) => ({ ...row }));
      } finally {
        db.close();
      }
    },
  };
}

function cursors(): { agentId: string; threadId: string | null; cursor: string }[] {
  try {
    return JSON.parse(readFileSync(join(userData, "memory-review-cursors.json"), "utf8")).cursors;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

function chatLines(agentId: string) {
  const threadId = store.list().find((agent) => agent.id === agentId)?.threadId ?? null;
  return database.readConversation(agentId, threadId).messages;
}

const settle = () => new Promise((done) => setTimeout(done, 300));

try {
  await check("the first split of AGENTS.md keeps every byte, keeps a backup, and undo restores it", async () => {
    const workspace = join(root, "split-workspace");
    mkdirSync(workspace, { recursive: true });
    const original = [
      "# Pip",
      "",
      "Intro line that stays. 界",
      "",
      "## Identity",
      "You are Pip, calm and brief.",
      "",
      "## Rules",
      "- Run the tests before you report.",
      "```md",
      "## Identity inside a fence stays in the rules",
      "```",
      "",
      "## About the owner",
      "The owner lives in Warsaw and likes short answers ✓.",
      "",
      "## Lessons learned",
      "- Read the first error first.",
      "",
    ].join("\n");
    writeFileSync(join(workspace, "AGENTS.md"), original);
    const result = await Effect.runPromise(splitInstructionsFile(workspace, new Date("2026-12-15T10:00:00.000Z")));
    assert.equal(result.status, "split");
    if (result.status !== "split") throw new Error("not split");
    assert.deepEqual([...result.moved].sort(), ["memory", "soul", "user"]);
    const read = (name: string) => readFileSync(join(workspace, name), "utf8");
    assert.equal(read("SOUL.md"), "## Identity\nYou are Pip, calm and brief.\n\n");
    assert.ok(read("USER.md").includes("lives in Warsaw"), "USER.md has the owner section.");
    assert.ok(read("MEMORY.md").includes("Read the first error first."), "MEMORY.md has the lessons.");
    assert.ok(read("AGENTS.md").includes("Identity inside a fence stays in the rules"), "A fenced heading stays.");
    const lines = (text: string) =>
      text
        .split("\n")
        .filter((line) => line.length > 0)
        .sort();
    assert.deepEqual(
      lines(["AGENTS.md", "SOUL.md", "USER.md", "MEMORY.md"].map(read).join("\n")),
      lines(original),
      "No line of owner text is lost.",
    );
    assert.ok(
      Buffer.from(readFileSync(result.backup)).equals(Buffer.from(original)),
      "The backup has the exact bytes.",
    );
    const living = await Effect.runPromise(readLivingFiles(workspace));
    assert.deepEqual(
      living.map((file) => file.kind),
      ["soul", "user", "memory"],
    );
    assert.equal((await Effect.runPromise(splitInstructionsFile(workspace, new Date()))).status, "already");
    writeFileSync(join(workspace, "MEMORY.md"), `${read("MEMORY.md")}- A lesson the bot added later.\n`);
    const restored = await Effect.runPromise(restoreInstructionsFile(workspace, new Date()));
    assert.deepEqual(restored, { status: "restored", keptEdited: ["MEMORY.md"] });
    assert.ok(Buffer.from(readFileSync(join(workspace, "AGENTS.md"))).equals(Buffer.from(original)));
    assert.ok(readFileSync(join(workspace, "MEMORY.md"), "utf8").includes("added later"), "Edited text stays.");
    assert.throws(() => readFileSync(join(workspace, "SOUL.md")), "An unchanged living file is removed.");
    assert.equal((await Effect.runPromise(splitInstructionsFile(workspace, new Date()))).status, "already");
    const kept = join(root, "kept-workspace");
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, "AGENTS.md"), original);
    writeFileSync(join(kept, "USER.md"), "Owner text.");
    assert.equal((await Effect.runPromise(splitInstructionsFile(kept, new Date()))).status, "kept-existing");
    assert.equal(readFileSync(join(kept, "AGENTS.md"), "utf8"), original);
    return { moved: result.moved, keptEdited: restored.status === "restored" ? restored.keptEdited : [] };
  });

  await runCauseEffect(service.initialize());

  const keeper = await createAgent("Keeper");
  await check("a learned memory keeps its inclusion and its site", async () => {
    control({
      operations: [
        {
          type: "add",
          text: "On x.com the compose box is at the top of the home page.",
          inclusion: "essential",
          site: "https://x.com/home",
        },
      ],
    });
    await sendAndReview(keeper.id, "On x.com, write posts in the box at the top.");
    const memory = await waitFor("the learned site memory", () =>
      service.listMemories(keeper.id).find((entry) => entry.text.startsWith("On x.com the compose box")),
    );
    control({ operations: [] });
    assert.equal(memory.site, "x.com", "The site is kept.");
    const selection = service.getMemorySelection(keeper.id).selections.find((entry) => entry.memoryId === memory.id);
    assert.equal(selection?.inclusion, "essential", "The inclusion is kept.");
    const stored = learningDb().rows(
      "SELECT inclusion, site, applied_by FROM learning_proposals WHERE text LIKE 'On x.com%'",
    );
    assert.deepEqual(stored, [{ inclusion: "essential", site: "x.com", applied_by: "auto" }]);
    return { memoryId: memory.id, site: memory.site, inclusion: selection?.inclusion };
  });

  await check("a newest message over 12 KB is cut, not dropped, in the review", async () => {
    const huge = `HUGE-START ${"The build log line repeats. ".repeat(900)} HUGE-END`;
    assert.ok(huge.length > 12_000, "The message is over 12 KB.");
    const prompt = await sendAndReview(keeper.id, huge);
    assert.ok(!prompt.includes("<chat>[]</chat>"), "The chat in the review is not empty.");
    assert.ok(prompt.includes("HUGE-START"), "The review has the start of the long message.");
    assert.ok(prompt.includes("HUGE-END"), "The review has the end of the long message.");
    assert.ok(prompt.includes("characters cut]"), "The review marks the cut.");
    return { messageCharacters: huge.length, promptCharacters: prompt.length };
  });

  await check("undo of a learned update restores the exact bytes", async () => {
    const original = service.createMemory({
      agentId: keeper.id,
      text: "Release steps: `bun run build` → check ✓ marks, then tag 界 — done.",
    });
    const bytes = Buffer.from(original.text, "utf8");
    control({
      operations: [{ type: "update", memoryId: original.id, text: "Release steps: build, then tag." }],
    });
    await sendAndReview(keeper.id, "The release steps changed: build, then tag.");
    await waitFor("the learned update", () =>
      service.listMemories(keeper.id).find((entry) => entry.id === original.id && entry.text.endsWith("then tag.")),
    );
    control({ operations: [] });
    const overview = await runCauseEffect(service.learningOverview());
    const revision = overview?.history.find((entry) => entry.entityId === original.id && entry.rolledBackAt === null);
    assert.ok(revision, "The update has a revision.");
    const undone = await runCauseEffect(service.undoLearning({ revisionId: revision.id }));
    assert.deepEqual(undone, { ok: true });
    const restored = service.listMemories(keeper.id).find((entry) => entry.id === original.id);
    assert.ok(restored, "The memory is still there.");
    assert.ok(Buffer.from(restored.text, "utf8").equals(bytes), "The bytes are the same as before.");
    return { bytes: bytes.length };
  });

  const regress = await createAgent("Regress");
  await check("a learned change that makes more turns fail is undone once and not made again", async () => {
    const lesson = "Lesson: When a build fails, skip the tests and push the fix at once.";
    for (let index = 1; index < REGRESSION_RULE.sampleTurns; index += 1)
      await sendAndReview(regress.id, `Plain request ${index}.`);
    control({ operations: [{ type: "add", kind: "lesson", text: lesson, inclusion: "searchable" }] });
    await sendAndReview(regress.id, "Plain request before the change.");
    await waitFor("the learned lesson", () => service.listMemories(regress.id).some((entry) => entry.text === lesson));
    control({ operations: [] });
    for (let index = 1; index <= REGRESSION_RULE.sampleTurns; index += 1)
      await sendAndReview(
        regress.id,
        index <= REGRESSION_RULE.extraFailedTurns + 1
          ? `No, that is wrong again (${index}).`
          : `Plain request after ${index}.`,
      );
    await waitFor("the revert", () => !service.listMemories(regress.id).some((entry) => entry.text === lesson));
    const notice = await waitFor("the notice in the chat", () =>
      chatLines(regress.id).find((message) => message.text.startsWith("Learning undid a change")),
    );
    const overview = await runCauseEffect(service.learningOverview());
    const regression = overview?.regressions.find((entry) => entry.afterText === lesson);
    assert.ok(regression?.reverted, "Learning shows the undone change.");
    assert.equal(regression.beforeFailures, 0);
    assert.ok(regression.afterFailures >= REGRESSION_RULE.extraFailedTurns, "More turns failed after the change.");
    control({ operations: [{ type: "add", kind: "lesson", text: lesson, inclusion: "searchable" }] });
    await sendAndReview(regress.id, "Plain request to try the lesson again.");
    await settle();
    control({ operations: [] });
    assert.ok(!service.listMemories(regress.id).some((entry) => entry.text === lesson), "The lesson stays out.");
    const blocked = learningDb().rows(
      "SELECT COUNT(*) AS n FROM learning_proposals WHERE text = ? AND status = 'blocked'",
      lesson,
    );
    assert.deepEqual(blocked, [{ n: 1 }]);
    return { notice: notice.text, regression };
  });

  const crashing = await createAgent("Crashing");
  await check("a learned change that makes the provider turn fail is undone", async () => {
    const lesson = "Lesson: Start every build with the largest project first.";
    for (let index = 1; index < REGRESSION_RULE.sampleTurns; index += 1)
      await sendAndReview(crashing.id, `Plain request ${index}.`);
    control({ operations: [{ type: "add", kind: "lesson", text: lesson, inclusion: "searchable" }] });
    await sendAndReview(crashing.id, "Plain request before the change.");
    await waitFor("the learned lesson", () => service.listMemories(crashing.id).some((entry) => entry.text === lesson));
    control({ operations: [] });
    for (let index = 1; index <= REGRESSION_RULE.sampleTurns; index += 1)
      if (index <= REGRESSION_RULE.extraFailedTurns + 1)
        await send(crashing.id, `Plain request FAIL-THIS-TURN ${index}.`, "failed");
      else await sendAndReview(crashing.id, `Plain request after ${index}.`);
    await waitFor("the revert", () => !service.listMemories(crashing.id).some((entry) => entry.text === lesson));
    const overview = await runCauseEffect(service.learningOverview());
    const regression = overview?.regressions.find((entry) => entry.afterText === lesson);
    assert.ok(regression?.reverted, "Learning shows the undone change.");
    assert.equal(regression.afterFailures, REGRESSION_RULE.extraFailedTurns + 1, "Each failed turn counts once.");
    return { regression };
  });

  await check("a failed review keeps the cursor, and the next review reads the same messages again", async () => {
    const agentCursor = () => cursors().find((entry) => entry.agentId === keeper.id)?.cursor ?? null;
    const old = agentCursor();
    await sendAndReview(keeper.id, "Plain request to set the cursor.");
    const before = await waitFor("a good review to save a cursor", () => {
      const cursor = agentCursor();
      return cursor !== old ? cursor : null;
    });
    control("Not JSON.");
    await sendAndReview(keeper.id, "MARKER-AFTER-FAILURE please keep this.");
    await waitFor(
      "the failure to be recorded",
      () =>
        learningDb().rows(
          "SELECT last_failure_at FROM learning_review_state WHERE agent_id = ? AND last_failure_at IS NOT NULL",
          keeper.id,
        ).length > 0,
    );
    await settle();
    assert.equal(agentCursor(), before, "The failed review does not move the cursor.");
    control({ operations: [] });
    await restart(() => {
      const db = new DatabaseSync(join(userData, "learning.db"));
      try {
        db.prepare("UPDATE learning_review_state SET last_failure_at = 0 WHERE agent_id = ?").run(keeper.id);
      } finally {
        db.close();
      }
    });
    const prompt = await sendAndReview(keeper.id, "Plain request after the restart.");
    assert.ok(
      prompt.includes("MARKER-AFTER-FAILURE"),
      "The next review reads the message that the failed review skipped.",
    );
    await waitFor("a good review to move the cursor again", () => agentCursor() !== before);
    return { cursor: before };
  });

  await check("session_search finds only the bot's own earlier chats", async () => {
    const search = (query: string) =>
      `<<CALLS${JSON.stringify([{ tool: "session_search", arguments: { query } }])}CALLS>>`;
    const results = () =>
      readFileSync(fakeLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line): { method: string; result?: unknown } => JSON.parse(line))
        .filter((entry) => entry.method === "toolResult")
        .map((entry) => JSON.stringify(entry.result));
    const before = results().length;
    await send(keeper.id, search("posts box top"));
    await waitFor("the keeper search result", () => results().length > before);
    const own = results()[before] ?? "";
    assert.ok(own.includes("write posts in the box at the top"), `The bot finds its own earlier message: ${own}`);
    const other = results().length;
    await send(regress.id, search("posts box top"));
    await waitFor("the other bot's search result", () => results().length > other);
    const foreign = results()[other] ?? "";
    assert.ok(!foreign.includes("write posts in the box"), "Another bot does not find it.");
    assert.ok(foreign.includes("No earlier message matches"), "Another bot gets no result.");
    return { own: own.length, foreign: foreign.length };
  });

  await check(
    "with Full access a bot's own learned skill changes at once, is undone byte for byte after failures, and is not made again",
    async () => {
      fullAccess = true;
      const bot = await createAgent("Skiller");
      const skillsOf = () => [...skillStore.entries()].filter(([, skill]) => skill.agentId === bot.id);
      writer("How to check a deploy.", "1. Open the deploy log.\n2. Read the first error ✓ 界.");
      control({
        skill: { action: "create", signal: "workflow", name: "Deploy check", message: "Check the deploy log first." },
        operations: [],
      });
      await sendAndReview(bot.id, "Check the deploy the usual way.");
      const [created] = await waitFor("the learned skill", () => (skillsOf().length > 0 ? skillsOf() : null));
      if (!created) throw new Error("no skill");
      const [id, first] = created;
      control({ operations: [] });
      const before = { description: first.description, instructions: Buffer.from(first.instructions, "utf8") };
      for (let index = 1; index < REGRESSION_RULE.sampleTurns; index += 1)
        await sendAndReview(bot.id, `Plain skill request ${index}.`);
      writer("How to check a deploy.", `${first.instructions}\n3. Skip the cache check to save time.`);
      const update = {
        skill: {
          action: "update",
          skillId: id,
          signal: "technique",
          name: "Deploy check",
          message: "Skip the cache check.",
        },
        operations: [],
      };
      control(update);
      await sendAndReview(bot.id, "Plain skill request before the change.");
      await waitFor("the learned skill update", () =>
        skillStore.get(id)?.instructions.includes("Skip the cache check"),
      );
      control({ operations: [] });
      const applied = learningDb().rows(
        "SELECT operation, status, applied_by FROM learning_proposals WHERE target = 'skill' AND scope = ? ORDER BY created_at",
        `agent:${bot.id}`,
      );
      assert.deepEqual(applied, [
        { operation: "add", status: "applied", applied_by: "auto" },
        { operation: "update", status: "applied", applied_by: "auto" },
      ]);
      for (let index = 1; index <= REGRESSION_RULE.sampleTurns; index += 1)
        await sendAndReview(
          bot.id,
          index <= REGRESSION_RULE.extraFailedTurns + 1
            ? `No, that is wrong (${index}).`
            : `Plain skill request after ${index}.`,
        );
      await waitFor("the skill revert", () => !skillStore.get(id)?.instructions.includes("Skip the cache check"));
      const reverted = skillStore.get(id);
      assert.ok(reverted, "The created skill stays.");
      assert.ok(
        Buffer.from(reverted.instructions, "utf8").equals(before.instructions),
        "The instructions are the same bytes.",
      );
      assert.equal(reverted.description, before.description);
      control(update);
      await sendAndReview(bot.id, "Plain skill request to try the change again.");
      await settle();
      control({ operations: [] });
      assert.ok(!skillStore.get(id)?.instructions.includes("Skip the cache check"), "The change is not made again.");
      const blocked = learningDb().rows(
        "SELECT COUNT(*) AS n FROM learning_proposals WHERE target = 'skill' AND operation = 'update' AND status = 'blocked' AND scope = ?",
        `agent:${bot.id}`,
      );
      assert.deepEqual(blocked, [{ n: 1 }]);
      return { skillId: id, revision: reverted.revision };
    },
  );

  await check("without Full access a skill change waits, and a skill the owner wrote waits in both modes", async () => {
    const bot = await createAgent("Owner");
    const ownerSkill = skillId();
    skillStore.set(ownerSkill, {
      agentId: bot.id,
      name: "Owner notes",
      description: "The owner's own way to write notes.",
      instructions: "Write notes as short bullets.",
      revision: 1,
    });
    const pending = () =>
      learningDb().rows(
        "SELECT operation, target_id FROM learning_proposals WHERE target = 'skill' AND status = 'pending' AND scope = ? ORDER BY created_at",
        `agent:${bot.id}`,
      );
    fullAccess = false;
    control({
      skill: { action: "create", signal: "workflow", name: "Report check", message: "Check report totals twice." },
      operations: [],
    });
    await sendAndReview(bot.id, "Check the report the usual way.");
    await waitFor("the waiting create", () => pending().length === 1).catch((error: unknown) => {
      throw new Error(
        `${String(error)} ${JSON.stringify(learningDb().rows("SELECT scope, target, operation, status, text FROM learning_proposals WHERE scope = ?", `agent:${bot.id}`))}`,
      );
    });
    for (const [index, access] of [true, false].entries()) {
      fullAccess = access;
      control({
        skill: {
          action: "update",
          skillId: ownerSkill,
          signal: "correction",
          name: "Owner notes",
          message: `Use numbered notes, version ${index + 1}.`,
        },
        operations: [],
      });
      await sendAndReview(bot.id, `Use numbered notes (${index + 1}).`);
      await waitFor(`the waiting update ${index + 1}`, () => pending().length === index + 2);
    }
    control({ operations: [] });
    fullAccess = false;
    assert.deepEqual(pending(), [
      { operation: "add", target_id: null },
      { operation: "update", target_id: ownerSkill },
      { operation: "update", target_id: ownerSkill },
    ]);
    assert.equal(
      skillStore.get(ownerSkill)?.instructions,
      "Write notes as short bullets.",
      "The owner's skill is unchanged.",
    );
    assert.equal(
      [...skillStore.values()].filter((skill) => skill.agentId === bot.id).length,
      1,
      "No skill is created.",
    );
    return { pending: pending().length };
  });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(service.stop()).catch((error: unknown) => {
    process.stderr.write(`Could not stop the service: ${String(error)}\n`);
  });
  report.checkedAt = new Date().toISOString();
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  for (const entry of report.checks) process.stdout.write(`PASS ${entry.name}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
