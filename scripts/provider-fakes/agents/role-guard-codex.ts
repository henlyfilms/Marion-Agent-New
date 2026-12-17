import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { isPathInside } from "../../../src/backend/path-containment";
import { confineSpawnTarget } from "../../../src/backend/process-confinement";
import { getArray, getRecord, getString, isRecord } from "../../../src/backend/protocol";
import { logEntry } from "../acp-agent";
import { runFakeShell } from "../shell";

const NL = "\n";
const STEER_WAIT_MS = 5_000;
if (process.argv.includes("--version")) {
  process.stdout.write(`codex-cli 0.177.4${NL}`);
  process.exit(0);
}

interface TurnParams {
  threadId: string;
  cwd: string | null;
  approvalPolicy: string | null;
  sandboxPolicy: string | null;
  writableRoots: string[];
  roots: string[];
  prompt: string;
}

let threads = 0;
let turns = 0;
let asked = 0;
const waiting = new Map<string, (decision: string) => void>();
const steered = new Map<string, () => void>();

const write = (message: DynamicRecord) => process.stdout.write(`${JSON.stringify(message)}${NL}`);
const strings = (record: DynamicRecord | null, key: string) =>
  getArray(record, key).filter((value) => typeof value === "string");
const inputText = (params: DynamicRecord | null) =>
  getArray(params, "input")
    .map((item) => getString(item, "text") ?? "")
    .join(NL);

function askDecision(method: string, params: DynamicRecord): Promise<string> {
  return new Promise((answered) => {
    asked += 1;
    const id = `codex-${asked}`;
    waiting.set(id, answered);
    write({ id, method, params });
  });
}

function turnParams(params: DynamicRecord | null): TurnParams {
  const policy = getRecord(params, "sandboxPolicy");
  return {
    threadId: getString(params, "threadId") ?? "",
    cwd: getString(params, "cwd"),
    approvalPolicy: getString(params, "approvalPolicy"),
    sandboxPolicy: getString(policy, "type"),
    writableRoots: strings(policy, "writableRoots"),
    roots: strings(params, "runtimeWorkspaceRoots"),
    prompt: inputText(params),
  };
}

async function changeFile(params: TurnParams, turnId: string, path: string) {
  const { threadId } = params;
  const writable =
    params.sandboxPolicy === "dangerFullAccess" ||
    [params.cwd ?? "", ...params.writableRoots, ...params.roots].some(
      (root) => root !== "" && isPathInside(root, path),
    );
  const asks = params.approvalPolicy === "untrusted" || (params.approvalPolicy !== "never" && !writable);
  const item = { type: "fileChange", id: `change-${turnId}`, changes: [{ path, kind: { type: "add" }, diff: "" }] };
  write({ method: "item/started", params: { threadId, turnId, item: { ...item, status: "inProgress" } } });
  let allowed = writable;
  if (asks) {
    const decision = await askDecision("item/fileChange/requestApproval", {
      threadId,
      turnId,
      itemId: item.id,
      reason: null,
    });
    logEntry({ event: "permission", tool: "edit", text: path, outcome: decision });
    allowed = decision === "accept" || decision === "acceptForSession";
    if (!allowed)
      await new Promise<void>((done) => {
        const timer = setTimeout(done, STEER_WAIT_MS);
        steered.set(threadId, () => {
          clearTimeout(timer);
          done();
        });
      });
  }
  if (allowed) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `changed${NL}`);
    logEntry({ event: "ran", tool: "edit", text: path });
  }
  write({
    method: "item/completed",
    params: { threadId, turnId, item: { ...item, status: allowed ? "completed" : "declined" } },
  });
  return allowed ? "EDITED" : "REFUSED";
}

async function runCommand(params: TurnParams, turnId: string, command: string) {
  if (params.approvalPolicy !== "never") {
    const decision = await askDecision("item/commandExecution/requestApproval", {
      threadId: params.threadId,
      turnId,
      itemId: `command-${turnId}`,
      command,
      cwd: params.cwd,
    });
    logEntry({ event: "permission", tool: "bash", text: command, outcome: decision });
    if (decision !== "accept" && decision !== "acceptForSession") return "NOT RUN";
  }
  logEntry({ event: "ran", tool: "bash", text: command });
  return "RAN";
}

const SANDBOX_DENIAL = /Operation not permitted/u;

async function runShell(params: TurnParams, turnId: string, command: string) {
  const cwd = params.cwd ?? process.cwd();
  const ask = () =>
    askDecision("item/commandExecution/requestApproval", {
      threadId: params.threadId,
      turnId,
      itemId: `shell-${turnId}`,
      command: `/bin/zsh -lc '${command.replaceAll("'", "'\\''")}'`,
      cwd,
    });
  if (params.approvalPolicy === "untrusted") {
    const decision = await ask();
    logEntry({ event: "permission", tool: "bash", text: command, outcome: decision });
    if (decision !== "accept") return "NOT RUN";
  }
  if (params.sandboxPolicy === "dangerFullAccess") return runFakeShell(command, cwd);
  const sandboxed = confineSpawnTarget(
    { command: "/bin/sh", args: ["-c"] },
    { writableRoots: [cwd, ...params.writableRoots] },
    { writable: [], protected: [] },
  );
  const output = runFakeShell(command, cwd, [sandboxed.command, ...sandboxed.args]);
  if (!SANDBOX_DENIAL.test(output) || params.approvalPolicy === "never") return output;
  const decision = await ask();
  logEntry({ event: "permission", tool: "bash", text: command, outcome: decision });
  return decision === "accept" ? runFakeShell(command, cwd) : "NOT RUN";
}

async function runTurn(params: TurnParams, turnId: string): Promise<void> {
  const { threadId } = params;
  const edit = /\bEDIT (\S+)/u.exec(params.prompt)?.[1];
  const command = /\bRUN ([^\n]+)/u.exec(params.prompt)?.[1];
  const results: string[] = [];
  if (edit) results.push(await changeFile(params, turnId, edit));
  if (command) results.push(await runCommand(params, turnId, command));
  const shell = /\bSHELL ([^\n]+)/u.exec(params.prompt)?.[1];
  if (shell) results.push(await runShell(params, turnId, shell));
  const item = {
    type: "agentMessage",
    id: `message-${turnId}`,
    text: results.length > 0 ? results.join(" ") : "NOTED",
    phase: "final_answer",
  };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
}

function answer(id: number | string, method: string, params: DynamicRecord | null): void {
  switch (method) {
    case "initialize":
      write({ id, result: {} });
      return;
    case "thread/start":
      threads += 1;
      logEntry({
        event: "thread",
        sandbox: getString(params, "sandbox"),
        approvalPolicy: getString(params, "approvalPolicy"),
        roots: strings(params, "runtimeWorkspaceRoots"),
      });
      write({ id, result: { thread: { id: `thread-${process.pid}-${threads}`, turns: [] } } });
      return;
    case "turn/start": {
      turns += 1;
      const turn = turnParams(params);
      const turnId = `turn-${process.pid}-${turns}`;
      logEntry({
        event: "turn",
        approvalPolicy: turn.approvalPolicy,
        sandboxPolicy: turn.sandboxPolicy,
        writableRoots: turn.writableRoots,
        roots: turn.roots,
      });
      write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: turn.threadId, turn: { id: turnId } } });
      runTurn(turn, turnId).catch((error: Error) => {
        process.stderr.write(`${error.stack ?? error.message}${NL}`);
        process.exit(1);
      });
      return;
    }
    case "turn/steer": {
      const threadId = getString(params, "threadId") ?? "";
      logEntry({ event: "steer", text: inputText(params) });
      write({ id, result: { turnId: `turn-${process.pid}-${turns}` } });
      steered.get(threadId)?.();
      steered.delete(threadId);
      return;
    }
    default:
      write({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

function handle(message: DynamicRecord): void {
  const method = getString(message, "method");
  const id = message.id;
  if (method === null) {
    const key = typeof id === "string" ? id : "";
    const answered = waiting.get(key);
    waiting.delete(key);
    answered?.(getString(message.result, "decision") ?? "none");
    return;
  }
  if (typeof id === "string" || typeof id === "number") answer(id, method, getRecord(message, "params"));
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
    if (isRecord(message)) handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
