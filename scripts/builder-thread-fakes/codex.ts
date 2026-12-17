import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { getArray, getRecord, getString, isRecord } from "../../src/backend/protocol";

const NL = "\n";
const log = (entry: DynamicRecord) => {
  if (process.env.BUILDER_FAKE_LOG)
    appendFileSync(
      process.env.BUILDER_FAKE_LOG,
      `${JSON.stringify({ fake: "codex", pid: process.pid, ...entry })}${NL}`,
    );
};
const args = process.argv.slice(2);
log({ argv: args });
if (args.includes("--version")) {
  process.stdout.write(`codex-cli 0.177.4${NL}`);
  process.exit(0);
}

let threads = 0;
let turns = 0;
const folders = new Map<string, string>();
const write = (message: DynamicRecord) => process.stdout.write(`${JSON.stringify(message)}${NL}`);
const inputText = (params: DynamicRecord | null) =>
  getArray(params, "input")
    .map((item) => getString(item, "text") ?? "")
    .join(NL);

function itemDone(threadId: string, turnId: string, item: DynamicRecord): void {
  write({
    method: "item/started",
    params: { startedAtMs: Date.now(), threadId, turnId, item: { ...item, status: "inProgress" } },
  });
  write({ method: "item/completed", params: { completedAtMs: Date.now(), threadId, turnId, item } });
}

function showActivity(threadId: string, turnId: string): void {
  const cwd = folders.get(threadId) ?? process.cwd();
  itemDone(threadId, turnId, {
    type: "commandExecution",
    id: `command-${turnId}`,
    command: "npm test",
    cwd,
    commandActions: [{ type: "unknown", command: "npm test" }],
    aggregatedOutput: `1 test failed${NL}`,
    exitCode: 1,
    durationMs: 40,
    source: "agent",
    status: "failed",
  });
  const path = join(cwd, "notes.md");
  writeFileSync(path, `fixed${NL}`);
  itemDone(threadId, turnId, {
    type: "fileChange",
    id: `change-${turnId}`,
    changes: [{ path, kind: { type: "add" }, diff: `+fixed${NL}` }],
    status: "completed",
  });
}

function runTurn(threadId: string, turnId: string, prompt: string): void {
  const edit = /\bEDIT (\S+)/u.exec(prompt)?.[1];
  if (edit) {
    mkdirSync(dirname(edit), { recursive: true });
    writeFileSync(edit, `remaining change${NL}`);
    log({ edited: edit });
  }
  if (prompt.includes("FAKE:ACTIVITY")) showActivity(threadId, turnId);
  const item = {
    type: "agentMessage",
    id: `message-${turnId}`,
    text: edit ? "EDITED" : "NOTED",
    phase: "final_answer",
  };
  write({ method: "item/completed", params: { completedAtMs: Date.now(), threadId, turnId, item } });
  const last = {
    inputTokens: 1_200,
    cachedInputTokens: 800,
    outputTokens: 90,
    reasoningOutputTokens: 30,
    totalTokens: 1_290,
  };
  write({
    method: "thread/tokenUsage/updated",
    params: { threadId, turnId, tokenUsage: { last, total: last, modelContextWindow: 272_000 } },
  });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, items: [], status: "completed" } } });
}

function threadAnswer(threadId: string, params: DynamicRecord | null): DynamicRecord {
  const cwd = getString(params, "cwd") ?? process.cwd();
  const model = getString(params, "model") ?? "gpt-6.2-sol";
  const now = Math.floor(Date.now() / 1_000);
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
    model,
    modelProvider: "openai",
    cwd,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: { type: "dangerFullAccess" },
  };
}

function answer(id: number | string, method: string, params: DynamicRecord | null): void {
  switch (method) {
    case "initialize":
      write({
        id,
        result: {
          codexHome: process.env.CODEX_HOME ?? join(homedir(), ".codex"),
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
      write({ id, result: { data: [], nextCursor: null } });
      return;
    case "skills/list":
      write({ id, result: { data: [] } });
      return;
    case "thread/resume":
    case "thread/start": {
      const resumed = method === "thread/resume" ? getString(params, "threadId") : null;
      const options = JSON.stringify(params);
      if (resumed === null) {
        threads += 1;
        log({ method, thread: threads, cwd: getString(params, "cwd") ?? undefined, options });
      } else {
        log({ method, options });
      }
      const threadId = resumed ?? `thread-${process.pid}-${threads}`;
      folders.set(threadId, getString(params, "cwd") ?? process.cwd());
      write({ id, result: threadAnswer(threadId, params) });
      return;
    }
    case "turn/start": {
      turns += 1;
      const threadId = getString(params, "threadId") ?? "";
      const turnId = `turn-${process.pid}-${turns}`;
      const prompt = inputText(params);
      log({ method, prompt: prompt.slice(0, 20_000), options: JSON.stringify({ ...params, input: [] }) });
      write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId, items: [], status: "inProgress" } } });
      runTurn(threadId, turnId, prompt);
      return;
    }
    default:
      write({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (let index = buffer.indexOf(NL); index >= 0; index = buffer.indexOf(NL)) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (!isRecord(message)) continue;
    const method = getString(message, "method");
    const id = message.id;
    if (method !== null && (typeof id === "string" || typeof id === "number"))
      answer(id, method, getRecord(message, "params"));
  }
});
process.stdin.on("end", () => process.exit(0));
