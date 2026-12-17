import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentRoleMode } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { setOwnerFullAccessSource } from "../src/backend/agent/owner-full-access";
import { REPORTER_SANDBOX_NOTE, setAgentRoleSource } from "../src/backend/agent/reporter-build-guard";
import { ClaudeAgentClient } from "../src/backend/claude-client";
import { resolveClaudeCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { decodeRecordResponse, decodeThreadResponse, decodeTurnResponse } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/claude-reporter-shell-e2e");
const ROOT_VARIABLE = "MARION_CLAUDE_REPORTER_SHELL_ROOT";
const root = process.env[ROOT_VARIABLE] ?? realpathSync(await mkdtemp(join(tmpdir(), "marion-claude-reporter-")));
const home = join(root, "home");
if (process.env[ROOT_VARIABLE] === undefined) {
  mkdirSync(home, { recursive: true });
  const bundled = resolve(import.meta.dirname, "../node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude");
  const run = spawnSync(process.execPath, [import.meta.filename], {
    env: {
      ...process.env,
      HOME: home,
      MARION_CLAUDE_PATH: process.env.MARION_CLAUDE_PATH ?? bundled,
      [ROOT_VARIABLE]: root,
    },
    stdio: "inherit",
  });
  await rm(root, { recursive: true, force: true });
  process.exit(run.status ?? 1);
}

const workspace = join(root, "Marion", "agents", "reporter");
const shared = join(root, "Marion", "shared");
const repo = join(home, "Projects", "site");
const temporary = join(root, "tmp");
const configDirectory = join(home, ".claude");
for (const folder of [workspace, shared, repo, temporary, configDirectory]) mkdirSync(folder, { recursive: true });
execFileSync("git", ["init", "--quiet", repo]);
writeFileSync(join(repo, "README.md"), "site readme\n");
process.env.TMPDIR = temporary;

interface Step {
  name: string;
  command: string;
  role: AgentRoleMode;
  file?: string;
  written?: boolean;
  shows?: string;
}

const script = (name: string) => {
  const path = join(workspace, `${name}.sh`);
  const file = join(repo, `${name}.txt`);
  writeFileSync(path, `printf x > ${file}\n`);
  return { command: `sh ${path}`, file };
};
const steps: Step[] = [
  { name: "a hidden write in a project is stopped", role: "reporter", ...script("hidden"), written: false },
  { name: "the model reads why", role: "reporter", command: "echo seen", shows: "seen" },
  {
    name: "a write in the workspace works",
    role: "reporter",
    command: `printf x > ${join(workspace, "own.txt")}`,
    file: join(workspace, "own.txt"),
    written: true,
  },
  {
    name: "a write in the shared folder works",
    role: "reporter",
    command: `printf x > ${join(shared, "handoff.txt")}`,
    file: join(shared, "handoff.txt"),
    written: true,
  },
  {
    name: "a read of the project works",
    role: "reporter",
    command: `cd ${repo} && git status --short && cat README.md`,
    shows: "site readme",
  },
  { name: "the next command keeps the folder of the last one", role: "reporter", command: "pwd", shows: repo },
  { name: "the same session as a Builder writes", role: "builder", ...script("builder"), written: true },
  { name: "the same session as a Reporter again is stopped", role: "reporter", ...script("again"), written: false },
];
const outputs: string[] = [];
const contexts: string[] = [];
let role: AgentRoleMode = "reporter";

type ReplyBlock = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: object };
type ReplyDelta = { type: "text_delta"; text: string } | { type: "input_json_delta"; partial_json: string };

function stream(block: ReplyBlock, delta: ReplyDelta, stopReason: string): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: `msg_${outputs.length}`,
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 1 });
    if (!pathname.endsWith("/v1/messages")) return Response.json({}, { status: 404 });
    const body = await request.json();
    const messages = isDynamicRecord(body) && Array.isArray(body.messages) ? body.messages : [];
    const tools = isDynamicRecord(body) && Array.isArray(body.tools) ? body.tools : [];
    if (!tools.some((tool) => isDynamicRecord(tool) && tool.name === "Bash"))
      return stream({ type: "text", text: "" }, { type: "text_delta", text: "done" }, "end_turn");
    if (JSON.stringify(messages).includes(REPORTER_SANDBOX_NOTE.slice(0, 60))) contexts.push("note");
    const results = messages.flatMap((message) =>
      isDynamicRecord(message) && Array.isArray(message.content)
        ? message.content.filter((block) => isDynamicRecord(block) && block.type === "tool_result")
        : [],
    );
    for (const result of results) {
      if (!isDynamicRecord(result) || !isString(result.tool_use_id)) continue;
      outputs[Number(result.tool_use_id.replace("toolu_e2e_", ""))] = JSON.stringify(result.content ?? "");
    }
    const step = steps[results.length];
    if (!step) return stream({ type: "text", text: "" }, { type: "text_delta", text: "done" }, "end_turn");
    role = step.role;
    return stream(
      { type: "tool_use", id: `toolu_e2e_${results.length}`, name: "Bash", input: {} },
      {
        type: "input_json_delta",
        partial_json: JSON.stringify({ command: step.command, description: "Run a check" }),
      },
      "tool_use",
    );
  },
});

Object.assign(process.env, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
  ANTHROPIC_API_KEY: "sk-ant-e2e-fake",
  CLAUDE_CONFIG_DIR: configDirectory,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});
setOwnerFullAccessSource(() => true);
setAgentRoleSource({ roleOf: () => role, reporterUses: () => true, sharedFolder: () => shared });
const cli = await runCauseEffect(resolveClaudeCli());
const client = new ClaudeAgentClient(
  cli,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  join(home, ".marion-state"),
);
const requests: string[] = [];
client.on("request", (request) => {
  requests.push(request.method);
  client.respond(request.id, { decision: "decline" });
});
client.start();
const params = {
  model: "claude-sonnet-5",
  cwd: workspace,
  marionAgentId: "reporter",
  runtimeWorkspaceRoots: [workspace, shared, repo],
  bypassPermissions: true,
  persistSession: false,
};
try {
  await runCauseEffect(client.request("initialize", {}, decodeRecordResponse));
  const { thread } = await runCauseEffect(client.request("thread/start", params, decodeThreadResponse));
  const ended = new Promise<void>((done, fail) => {
    const limit = setTimeout(() => fail(new Error("The Claude turn did not finish in 90 seconds.")), 90_000);
    client.on("notification", (notification) => {
      if (notification.method !== "turn/completed") return;
      clearTimeout(limit);
      done();
    });
  });
  await runCauseEffect(
    client.request(
      "turn/start",
      { ...params, threadId: thread.id, input: [{ type: "text", text: "Run the checks." }] },
      decodeTurnResponse,
    ),
  );
  await ended;
} finally {
  await runCauseEffect(client.stop());
  await server.stop(true);
}

const checks = steps.map((step, index) => ({
  name: step.name,
  passed:
    outputs[index] !== undefined &&
    (step.file === undefined || existsSync(step.file) === step.written) &&
    (step.shows === undefined || outputs[index].includes(step.shows)),
  output: outputs[index]?.slice(0, 400),
}));
checks.push({ name: "the limit explains itself to the model", passed: contexts.length > 0, output: undefined });
checks.push({ name: "no approval card", passed: requests.length === 0, output: JSON.stringify(requests) });
const report = { passed: checks.every((check) => check.passed), cliVersion: cli.version, checks };
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.passed ? 0 : 1);
