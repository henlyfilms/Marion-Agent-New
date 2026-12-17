import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultProviderModel } from "@marion/contracts/ipc";

const ROOT_VARIABLE = "MARION_CLAUDE_CONTEXT_USAGE_ROOT";
const OUT = resolve(import.meta.dirname, "../.marion-build/claude-context-usage-e2e");
const OLD_LIMIT_MS = 15_000;

if (!process.env[ROOT_VARIABLE]) {
  const root = await mkdtemp(join(tmpdir(), "marion-claude-context-usage-"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const child = Bun.spawn([process.execPath, import.meta.path], {
    env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), [ROOT_VARIABLE]: root },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  await rm(root, { recursive: true, force: true });
  const log = `${stdout}\n${stderr}`;
  const warnings = log.split("\n").filter((line) => line.includes("report the context usage after a turn"));
  const results = JSON.parse(/^RESULTS (.*)$/m.exec(stdout)?.[1] ?? "{}");
  const report = { ...results, warnings, passed: exitCode === 0 && warnings.length === 1 };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.stderr.write(log);
  process.exit(report.passed ? 0 : 1);
}

const root = process.env[ROOT_VARIABLE];
const executable = join(root, "claude");
const MODEL = defaultProviderModel("claude");

writeFileSync(
  executable,
  `#!${process.execPath}
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.329 (Claude Code)\\n");
  process.exit(0);
}
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const at = args.indexOf("--session-id");
const sessionId = at < 0 ? randomUUID() : args[at + 1];
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });
let mode = "";
let turns = 0;
const reply = (requestId, response) =>
  write({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
const turn = (message) => {
  const text = JSON.stringify(message.message);
  mode = ["LATE", "HANG", "BROKEN"].find((name) => text.includes(name)) ?? "";
  turns += 1;
  write(frame({ type: "assistant", uuid: randomUUID(), user_message_uuid: message.uuid, message: {
    id: "msg_" + randomUUID(), type: "message", role: "assistant", model: ${JSON.stringify(MODEL)},
    content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }));
  write(frame({ type: "result", subtype: "success", is_error: false, result: "Done.", uuid: randomUUID(),
    user_message_uuid: message.uuid, user_message_uuids: [message.uuid], terminal_reason: "completed",
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    permission_denials: [] }));
};
const usage = (requestId) => {
  if (mode === "HANG") return;
  if (mode === "BROKEN") {
    write({ type: "control_response", response: { subtype: "error", request_id: requestId, error: "No usage." } });
    return;
  }
  const tokens = 40000 + turns;
  setTimeout(() => reply(requestId, { categories: [], totalTokens: tokens, maxTokens: 200000, rawMaxTokens: 200000 }), 400);
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "user") turn(message);
    else if (message.type === "control_request") {
      if (message.request.subtype === "get_context_usage") usage(message.request_id);
      else reply(message.request_id, {});
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`,
);
chmodSync(executable, 0o755);

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = Object.assign(
  (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    realSetTimeout(run, ms === OLD_LIMIT_MS ? 50 : ms, ...args),
  realSetTimeout,
);

const { observedQuery, startClaudeAgent } = await import("./claude-agent-harness");
const { getRecord, getString } = await import("../src/backend/protocol");
const { runCauseEffect } = await import("../src/backend/effect-boundary");

const cwd = join(root, "work");
mkdirSync(cwd, { recursive: true });
const agent = startClaudeAgent(
  { executable, version: "2.1.329" },
  observedQuery(() => undefined),
  { userSetup: false, requestTimeoutMs: 30_000 },
);
const reports: { threadId: string | null; tokens: unknown }[] = [];
agent.client.on("notification", (notification) => {
  if (notification.method !== "thread/tokenUsage/updated") return;
  const usage = getRecord(notification.params, "tokenUsage");
  if (usage?.estimated === true)
    reports.push({
      threadId: getString(notification.params, "threadId") ?? null,
      tokens: getRecord(usage, "last")?.totalTokens,
    });
});
const pause = (ms: number) => new Promise<void>((done) => realSetTimeout(done, ms));
const expect = (value: boolean, text: string) => {
  if (!value) throw new Error(`Assertion failed: ${text}`);
};
const thread = () => agent.startThread({ cwd, model: MODEL, developerInstructions: "Answer." });

const late = await thread();
await agent.runTurn(late, MODEL, "LATE");
const reportsAtTurnEnd = reports.length;
expect(reportsAtTurnEnd === 0, "the turn ends before the late usage answer");
await pause(1_000);
expect(
  reports.some((report) => report.threadId === late && report.tokens === 40_001),
  "the late answer sets the context usage",
);
await agent.runTurn(late, MODEL, "LATE one");
await agent.runTurn(late, MODEL, "LATE two");
await pause(1_000);
const lateTokens = reports.filter((report) => report.threadId === late).map((report) => report.tokens);
expect(JSON.stringify(lateTokens) === "[40001,40003]", "an answer for an older turn is not used");

const hang = await thread();
await agent.runTurn(hang, MODEL, "HANG");
await agent.runTurn(hang, MODEL, "HANG again");
await runCauseEffect(agent.client.releaseThread(hang));
await pause(200);

const broken = await thread();
await agent.runTurn(broken, MODEL, "BROKEN");
await pause(300);

const stopped = await thread();
await agent.runTurn(stopped, MODEL, "HANG");
await agent.stop();
await pause(200);
process.stdout.write(`RESULTS ${JSON.stringify({ reportsAtTurnEnd, lateTokens })}\n`);
process.exit(0);
