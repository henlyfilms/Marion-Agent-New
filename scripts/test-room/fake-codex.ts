import { readFileSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";

export const LIVE_PROMPT = "LIVE-WORK";
export const LIVE_PLAN = ["Read the failing test", "Run the test suite", "Ship the fix"] as const;
export const LIVE_COMMAND = "bun run test:room-live";
export const LIVE_SUBAGENT_PROMPT = "Review the parser change and report problems.";
export const LIVE_QUESTION = "Which branch should I ship the fix to?";
export const LIVE_OPTIONS = ["Main branch", "Beta branch"] as const;
export const LIVE_DONE = "Shipped the fix to";
const FINISH_CHECK = "Marion Agent finish check.";
const LEARNING_REVIEW = "You keep the long-term memory of the agent in this profile.";

const fakeCodex = (logPath: string) => `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const LOG = ${JSON.stringify(logPath)};
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ ...entry, at: Date.now() }) + "\\n");
log({ started: process.pid });
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const PLAN = ${JSON.stringify(LIVE_PLAN)};
let buffer = "";
let threads = 0;
let turns = 0;
let requests = 0;
const answers = new Map();
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const ask = (method, params) => new Promise((done) => {
  const id = "room-" + ++requests;
  answers.set(id, done);
  write({ id, method, params });
});
const plan = (threadId, turnId, done) => write({ method: "turn/plan/updated", params: { threadId, turnId, explanation: null,
  plan: PLAN.map((step, index) => ({ step, status: index < done ? "completed" : index === done ? "inProgress" : "pending" })) } });
async function stream(threadId, turnId, itemId, text) {
  write({ method: "item/started", params: { threadId, turnId, item: { type: "agentMessage", id: itemId, text: "", phase: "final_answer" } } });
  const words = text.match(/\\S+\\s*/gu) || [text];
  for (const word of words) {
    write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta: word } });
    await pause(60);
  }
  write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: itemId, text, phase: "final_answer" } } });
}
async function liveTurn(threadId, turnId) {
  const parent = (method, item) => write({ method, params: { threadId, turnId, item } });
  plan(threadId, turnId, 0);
  await pause(300);
  plan(threadId, turnId, 1);
  const command = { type: "commandExecution", id: "command-" + turnId, command: ${JSON.stringify(LIVE_COMMAND)}, cwd: "/tmp", status: "inProgress" };
  parent("item/started", command);
  for (let part = 0; part < 4; part += 1) {
    write({ method: "item/commandExecution/outputDelta", params: { threadId, turnId, itemId: command.id, delta: "test " + part + " passed\\n" } });
    await pause(150);
  }
  const spawn = { type: "collabAgentToolCall", id: "spawn-" + turnId, tool: "spawnAgent", status: "inProgress", senderThreadId: threadId,
    receiverThreadIds: [], prompt: ${JSON.stringify(LIVE_SUBAGENT_PROMPT)}, model: "gpt-5.5", agentsStates: {} };
  parent("item/started", spawn);
  await pause(200);
  parent("item/completed", { ...spawn, status: "completed", receiverThreadIds: ["room-child-1"], agentsStates: { "room-child-1": { status: "running", message: null } } });
  log({ liveShown: turnId });
  const result = await ask("item/tool/requestUserInput", { threadId, turnId, itemId: "question-" + turnId, questions: [{ id: "branch", header: "Branch",
    question: ${JSON.stringify(LIVE_QUESTION)}, isOther: false, isSecret: false,
    options: ${JSON.stringify(LIVE_OPTIONS)}.map((label) => ({ label, description: "Ship to the " + label.toLowerCase() + "." })) }] });
  log({ questionAnswer: result });
  const chosen = JSON.stringify(result || {}).includes(${JSON.stringify(LIVE_OPTIONS[1])}) ? ${JSON.stringify(LIVE_OPTIONS[1])} : ${JSON.stringify(LIVE_OPTIONS[0])};
  parent("item/completed", { ...command, status: "completed", aggregatedOutput: "4 tests passed\\n", exitCode: 0 });
  parent("item/completed", { type: "collabAgentToolCall", id: "wait-" + turnId, tool: "wait", status: "completed", senderThreadId: threadId,
    receiverThreadIds: ["room-child-1"], agentsStates: { "room-child-1": { status: "completed", message: "No problems." } } });
  plan(threadId, turnId, 3);
  await stream(threadId, turnId, "message-" + turnId, ${JSON.stringify(LIVE_DONE)} + " the " + chosen.toLowerCase() + ".");
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
}
async function plainTurn(threadId, turnId, text) {
  const edit = /EDIT:([^\\s"\\\\]+)/u.exec(text)?.[1];
  if (edit) {
    const item = { type: "fileChange", id: "patch-" + turnId, changes: [{ path: edit, kind: { type: "update" }, diff: "" }], status: "inProgress" };
    write({ method: "item/started", params: { threadId, turnId, item } });
    fs.writeFileSync(edit, "changed by the Test Room bot\\n");
    write({ method: "item/completed", params: { threadId, turnId, item: { ...item, status: "completed" } } });
    log({ edited: edit });
  }
  await stream(threadId, turnId, "message-" + turnId, edit ? "I changed the file in the project." : "Hello from the Test Room. The answer streams word by word so the page shows it live.");
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
}
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5", supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "room-thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/name/set":
    case "thread/archive":
    case "thread/unarchive": return write({ id: message.id, result: {} });
    case "thread/backgroundTerminals/list":
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "room-turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const finishCheck = text.startsWith(${JSON.stringify(FINISH_CHECK)});
      const learningReview = text.startsWith(${JSON.stringify(LEARNING_REVIEW)});
      const live = !finishCheck && !learningReview && text.includes(${JSON.stringify(LIVE_PROMPT)});
      log({ turnStarted: turnId, live, finishCheck, learningReview });
      if (finishCheck) void stream(params.threadId, turnId, "message-" + turnId, JSON.stringify({ verdict: "done" })).then(() =>
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } }));
      else if (learningReview) void stream(params.threadId, turnId, "message-" + turnId, JSON.stringify({ operations: [] })).then(() =>
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } }));
      else if (live) void liveTurn(params.threadId, turnId);
      else void plainTurn(params.threadId, turnId, text);
      return;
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
      else if (answers.has(message.id)) {
        answers.get(message.id)(message.result ?? message.error);
        answers.delete(message.id);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

export async function replaceFakeCodex(executable: string, logPath: string): Promise<void> {
  await writeFile(logPath, "");
  await writeFile(executable, fakeCodex(logPath));
  await chmod(executable, 0o755);
}

export function codexLog(logPath: string): DynamicRecord[] {
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter(isDynamicRecord);
}
