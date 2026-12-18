const { appendFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const NL = "\n";
const STREAM_STEP_MS = 120;
const STREAM_STEPS = 3000;
const APPROVAL_DELAY_MS = 15000;
const COMMAND_EVERY = 12;
const args = process.argv.slice(2);

function log(entry) {
  if (process.env.PHONE_CODE_FAKE_LOG)
    appendFileSync(process.env.PHONE_CODE_FAKE_LOG, `${JSON.stringify({ pid: process.pid, ...entry })}${NL}`);
}

log({ argv: args });
if (args.includes("--version")) {
  process.stdout.write(`codex-cli 0.177.4${NL}`);
  process.exit(0);
}

const write = (message) => process.stdout.write(`${JSON.stringify(message)}${NL}`);
const folders = new Map();
const active = new Map();
const pending = new Map();
let threads = 0;
let turns = 0;
let requests = 0;

function text(params) {
  const input = params && Array.isArray(params.input) ? params.input : [];
  return input.map((item) => (item && typeof item.text === "string" ? item.text : "")).join(NL);
}

function finishTurn(threadId, turnId, status, answer) {
  const turn = active.get(threadId);
  if (turn?.timer) clearInterval(turn.timer);
  active.delete(threadId);
  if (answer !== null) {
    const item = { type: "agentMessage", id: `final-${turnId}`, text: answer, phase: "final_answer" };
    write({ method: "item/started", params: { threadId, turnId, item: { ...item, text: "" } } });
    write({ method: "item/completed", params: { threadId, turnId, item } });
  }
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, items: [], status } } });
}

function stream(threadId, turnId) {
  const itemId = `stream-${turnId}`;
  write({
    method: "item/started",
    params: { threadId, turnId, item: { type: "agentMessage", id: itemId, text: "", phase: "final_answer" } },
  });
  let step = 0;
  const turn = { turnId, itemId, timer: null, text: "" };
  turn.timer = setInterval(() => {
    step += 1;
    const delta = `live${step} `;
    turn.text += delta;
    write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta } });
    if (step % COMMAND_EVERY === 0) {
      const command = {
        type: "commandExecution",
        id: `command-${turnId}-${step}`,
        command: `echo live${step}`,
        cwd: folders.get(threadId) ?? process.cwd(),
        status: "completed",
        commandActions: [{ type: "unknown", command: `echo live${step}` }],
        aggregatedOutput: `live${step}${NL}`,
        exitCode: 0,
        durationMs: 5,
      };
      write({ method: "item/started", params: { threadId, turnId, item: { ...command, status: "inProgress" } } });
      write({ method: "item/completed", params: { threadId, turnId, item: command } });
    }
    if (step >= STREAM_STEPS) {
      write({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: { type: "agentMessage", id: itemId, text: turn.text, phase: "final_answer" },
        },
      });
      finishTurn(threadId, turnId, "completed", "STREAM DONE");
    }
  }, STREAM_STEP_MS);
  active.set(threadId, turn);
}

function askApproval(threadId, turnId) {
  requests += 1;
  const id = `approval-${process.pid}-${requests}`;
  pending.set(id, { threadId, turnId });
  log({ method: "approval-asked", threadId });
  active.set(threadId, { turnId, itemId: `command-${turnId}`, timer: null, text: "" });
  write({
    id,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId,
      turnId,
      itemId: `command-${turnId}`,
      kind: "command",
      startedAtMs: Date.now(),
      command: "rm -rf dist",
      cwd: folders.get(threadId) ?? process.cwd(),
      reason: "Clean the build folder before the release build.",
    },
  });
}

function threadAnswer(threadId, params) {
  const cwd = params?.cwd || process.cwd();
  const now = Math.floor(Date.now() / 1000);
  return {
    thread: {
      id: threadId,
      sessionId: threadId,
      projectId: null,
      preview: "",
      ephemeral: false,
      modelProvider: "openai",
      createdAt: now,
      updatedAt: now,
      status: { type: "idle" },
      cwd,
      cliVersion: "0.177.4",
      source: "appServer",
      turns: [],
    },
    model: params?.model || "gpt-5.5",
    modelProvider: "openai",
    cwd,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: { type: "workspaceWrite" },
  };
}

function answer(id, method, params) {
  switch (method) {
    case "initialize":
      write({
        id,
        result: {
          codexHome: process.env.CODEX_HOME || join(homedir(), ".codex"),
          platformFamily: "unix",
          platformOs: "macos",
          userAgent: "codex/0.177.4",
        },
      });
      return;
    case "account/read":
      write({ id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
      return;
    case "model/list":
      write({
        id,
        result: {
          data: [
            {
              id: "gpt-5.5",
              model: "gpt-5.5",
              displayName: "GPT-5.5",
              description: "Test model",
              hidden: false,
              isDefault: true,
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Low" },
                { reasoningEffort: "medium", description: "Medium" },
                { reasoningEffort: "high", description: "High" },
              ],
            },
          ],
          nextCursor: null,
        },
      });
      return;
    case "skills/list":
      write({ id, result: { data: [] } });
      return;
    case "thread/start":
    case "thread/resume": {
      const resumed = method === "thread/resume" && params ? params.threadId : null;
      if (!resumed) threads += 1;
      const threadId = resumed || `thread-${process.pid}-${threads}`;
      folders.set(threadId, params?.cwd || process.cwd());
      log({ method, threadId });
      write({ id, result: threadAnswer(threadId, params) });
      return;
    }
    case "turn/start": {
      turns += 1;
      const threadId = params?.threadId || "";
      const turnId = `turn-${process.pid}-${turns}`;
      const prompt = text(params);
      log({ method, threadId, prompt });
      write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId, items: [], status: "inProgress" } } });
      if (prompt.includes("PHONE:STREAM")) return stream(threadId, turnId);
      if (prompt.includes("PHONE:APPROVE")) {
        active.set(threadId, { turnId, itemId: `command-${turnId}`, timer: null, text: "" });
        setTimeout(() => askApproval(threadId, turnId), APPROVAL_DELAY_MS);
        return;
      }
      finishTurn(threadId, turnId, "completed", `NOTED ${prompt.split(NL).pop()}`);
      return;
    }
    case "turn/steer": {
      const threadId = params?.threadId || "";
      const turn = active.get(threadId);
      const steer = text(params);
      log({ method, threadId, prompt: steer });
      if (!turn) {
        write({ id, error: { code: -32600, message: "No active turn." } });
        return;
      }
      write({ id, result: { turnId: turn.turnId } });
      write({
        method: "item/agentMessage/delta",
        params: { threadId, turnId: turn.turnId, itemId: turn.itemId, delta: `STEERED ${steer} ` },
      });
      return;
    }
    case "turn/interrupt": {
      const threadId = params?.threadId || "";
      log({ method, threadId });
      write({ id, result: {} });
      const turn = active.get(threadId);
      if (turn) finishTurn(threadId, turn.turnId, "interrupted", null);
      return;
    }
    default:
      write({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

function reply(id, result, error) {
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  const decision = result && typeof result.decision === "string" ? result.decision : "decline";
  log({ method: "approval", decision, error: error ? String(error.message).slice(0, 300) : null });
  const accepted = decision === "accept" || decision === "acceptForSession";
  if (accepted) {
    const path = join(folders.get(request.threadId) ?? process.cwd(), "README.md");
    appendFileSync(path, `Cleaned by the phone test.${NL}`);
    const change = {
      type: "fileChange",
      id: `change-${request.turnId}`,
      changes: [
        {
          path,
          kind: { type: "update", move_path: null },
          diff: `@@ -1 +1,2 @@${NL} # Phone test${NL}+Cleaned by the phone test.${NL}`,
        },
      ],
      status: "completed",
    };
    const ids = { threadId: request.threadId, turnId: request.turnId };
    write({ method: "item/started", params: { ...ids, item: { ...change, status: "inProgress" } } });
    write({ method: "item/completed", params: { ...ids, item: change } });
  }
  finishTurn(request.threadId, request.turnId, "completed", accepted ? "APPROVED and ran" : "REFUSED and stopped");
}

process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf(NL); index >= 0; index = buffer.indexOf(NL)) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message = null;
    try {
      message = JSON.parse(line);
    } catch {
      message = null;
    }
    if (!message || typeof message !== "object") continue;
    if (typeof message.method === "string" && message.id !== undefined)
      answer(message.id, message.method, message.params);
    else if (message.method === undefined && message.id !== undefined) reply(message.id, message.result, message.error);
  }
});
process.stdin.on("end", () => process.exit(0));
