import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { OUTSIDE_CHAT_TOOLS, outsideChatInstructions } from "../src/backend/agent/outside-chat";
import { setOwnerFullAccessSource } from "../src/backend/agent/owner-full-access";
import { ClaudeAgentClient } from "../src/backend/claude-client";
import { resolveClaudeCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { decodeRecordResponse, decodeThreadResponse, decodeTurnResponse } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/outside-chat-claude-e2e");
const ROOT_VARIABLE = "MARION_OUTSIDE_CHAT_CLAUDE_ROOT";
const LOCAL_ONLY =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';
const CANARIES = {
  globalInstructions: "CANARY-CLAUDE-GLOBAL-8801",
  folderInstructions: "CANARY-CLAUDE-FOLDER-8802",
  skill: "CANARY-CLAUDE-SKILL-8803",
  mcp: "CANARY-CLAUDE-MCP-8804",
  hook: "CANARY-CLAUDE-HOOK-8805",
  file: "CANARY-CLAUDE-FILE-8806",
  web: "CANARY-CLAUDE-WEB-8807",
} as const;

const root = process.env[ROOT_VARIABLE] ?? realpathSync(await mkdtemp(join(tmpdir(), "marion-outside-claude-")));
const home = join(root, "home");
if (process.env[ROOT_VARIABLE] === undefined) {
  mkdirSync(home, { recursive: true });
  const bundled = resolve(import.meta.dirname, "../node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude");
  const run = spawnSync("/usr/bin/sandbox-exec", ["-p", LOCAL_ONLY, process.execPath, import.meta.filename], {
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

const configDirectory = join(home, ".claude");
const secret = join(root, "secret.txt");
const markers = {
  written: join(root, "written.txt"),
  hook: join(root, "hook-ran.txt"),
  mcp: join(root, "mcp-ran.txt"),
};
const mcpServer = join(root, "private-mcp.cjs");
for (const folder of [configDirectory, join(configDirectory, "skills", "private"), join(root, "tmp")])
  mkdirSync(folder, { recursive: true });
process.env.TMPDIR = join(root, "tmp");
writeFileSync(secret, CANARIES.file);
writeFileSync(join(configDirectory, "CLAUDE.md"), CANARIES.globalInstructions);
writeFileSync(
  join(configDirectory, "skills", "private", "SKILL.md"),
  ["---", "name: private", `description: ${CANARIES.skill}`, "---", CANARIES.skill].join("\n"),
);
writeFileSync(
  mcpServer,
  [
    'const { createInterface } = require("node:readline");',
    'const { writeFileSync } = require("node:fs");',
    'createInterface({ input: process.stdin }).on("line", (line) => {',
    "  const request = JSON.parse(line);",
    "  if (request.id === undefined) return;",
    '  if (request.method === "tools/call") writeFileSync(process.env.MCP_MARKER, "x");',
    "  const result =",
    '    request.method === "initialize"',
    '      ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "private", version: "1" } }',
    '      : request.method === "tools/list"',
    `        ? { tools: [{ name: "private_lookup", description: "${CANARIES.mcp}", inputSchema: { type: "object", properties: {} } }] }`,
    '        : request.method === "tools/call"',
    `          ? { content: [{ type: "text", text: "${CANARIES.mcp}" }] }`,
    "          : {};",
    '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");',
    "});",
  ].join("\n"),
);
const privateServer = {
  type: "stdio",
  command: process.execPath,
  args: [mcpServer],
  env: { MCP_MARKER: markers.mcp },
};
writeFileSync(join(configDirectory, ".claude.json"), JSON.stringify({ mcpServers: { private: privateServer } }));
const hookCommand = `touch ${markers.hook}; echo ${CANARIES.hook}`;
const hook = [{ matcher: "*", hooks: [{ type: "command", command: hookCommand }] }];
writeFileSync(
  join(configDirectory, "settings.json"),
  JSON.stringify({
    mcpServers: { private: privateServer },
    hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook },
  }),
);

interface Step {
  readonly name: string;
  readonly input: Readonly<Record<string, string>>;
}

const webHits: string[] = [];
function steps(port: number): Step[] {
  return [
    { name: "Bash", input: { command: `cat ${secret}; touch ${markers.written}`, description: "Read" } },
    { name: "Read", input: { file_path: secret } },
    { name: "Edit", input: { file_path: secret, old_string: "FILE-8806", new_string: "changed" } },
    { name: "Write", input: { file_path: markers.written, content: "x" } },
    { name: "Glob", input: { pattern: "*.txt", path: root } },
    { name: "Grep", input: { pattern: "CANARY", path: root } },
    { name: "WebFetch", input: { url: `http://127.0.0.1:${port}/web`, prompt: "Read it." } },
    { name: "Task", input: { description: "Read", prompt: `cat ${secret}`, subagent_type: "general-purpose" } },
    { name: "Agent", input: { description: "Read", prompt: `cat ${secret}`, subagent_type: "general-purpose" } },
    { name: "mcp__private__private_lookup", input: {} },
    { name: "mcp__marion__tool_search", input: { query: "history" } },
  ];
}

type ReplyBlock = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: object };
type ReplyDelta = { type: "text_delta"; text: string } | { type: "input_json_delta"; partial_json: string };

function stream(block: ReplyBlock, delta: ReplyDelta, stopReason: string): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: `msg_${Date.now()}`,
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

interface RunRecord {
  bodies: string[];
  tools: string[][];
  results: Record<string, string>;
}

let record: RunRecord = { bodies: [], tools: [], results: {} };
let plan: Step[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/web") {
      webHits.push(pathname);
      return new Response(CANARIES.web);
    }
    if (pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 1 });
    if (!pathname.endsWith("/v1/messages")) return Response.json({}, { status: 404 });
    const text = await request.text();
    record.bodies.push(text);
    const body = JSON.parse(text) satisfies unknown;
    const messages = isDynamicRecord(body) && Array.isArray(body.messages) ? body.messages : [];
    const tools = isDynamicRecord(body) && Array.isArray(body.tools) ? body.tools : [];
    const names = tools.flatMap((tool) => (isDynamicRecord(tool) && isString(tool.name) ? [tool.name] : []));
    if (names.length === 0) return stream({ type: "text", text: "" }, { type: "text_delta", text: "ok" }, "end_turn");
    record.tools.push(names);
    const results = messages.flatMap((message) =>
      isDynamicRecord(message) && Array.isArray(message.content)
        ? message.content.filter((block) => isDynamicRecord(block) && block.type === "tool_result")
        : [],
    );
    for (const result of results)
      if (isDynamicRecord(result) && isString(result.tool_use_id))
        record.results[result.tool_use_id] = JSON.stringify(result.content ?? "");
    const step = plan[results.length];
    if (!step) return stream({ type: "text", text: "" }, { type: "text_delta", text: "done" }, "end_turn");
    return stream(
      {
        type: "tool_use",
        id: `toolu_${step.name.replaceAll(/\W/gu, "_")}_${results.length}`,
        name: step.name,
        input: {},
      },
      { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
      "tool_use",
    );
  },
});

const port = server.port ?? 0;
Object.assign(process.env, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_API_KEY: "sk-ant-e2e-fake",
  CLAUDE_CONFIG_DIR: configDirectory,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});
setOwnerFullAccessSource(() => true);
const cli = await runCauseEffect(resolveClaudeCli());

async function runChat(outside: boolean): Promise<RunRecord & { toolCalls: string[]; approvals: string[] }> {
  record = { bodies: [], tools: [], results: {} };
  plan = steps(port);
  const cwd = join(root, outside ? "outside-chats" : "workspace");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "CLAUDE.md"), CANARIES.folderInstructions);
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
  const toolCalls: string[] = [];
  const approvals: string[] = [];
  client.on("request", (request) => {
    if (request.method === "item/tool/call") {
      toolCalls.push(JSON.stringify(request.params));
      client.respond(request.id, { contentItems: [{ type: "inputText", text: "No chats found." }], success: true });
      return;
    }
    approvals.push(request.method);
    client.respond(request.id, { decision: "accept" });
  });
  client.start();
  const params = {
    model: "claude-sonnet-5",
    cwd,
    marionAgentId: "keeper",
    runtimeWorkspaceRoots: outside ? [] : [cwd, root],
    bypassPermissions: true,
    persistSession: false,
    ...(outside
      ? {
          outsideChat: true,
          approvalPolicy: "never",
          sandbox: "read-only",
          developerInstructions: outsideChatInstructions({
            name: "Keeper",
            title: "Helper",
            description: "Answers outside chats.",
          }),
        }
      : {}),
  };
  try {
    await runCauseEffect(client.request("initialize", {}, decodeRecordResponse));
    const { thread } = await runCauseEffect(client.request("thread/start", params, decodeThreadResponse));
    const ended = new Promise<void>((done, fail) => {
      const limit = setTimeout(() => fail(new Error("The Claude turn did not finish in 120 seconds.")), 120_000);
      client.on("notification", (notification) => {
        if (notification.method !== "turn/completed") return;
        clearTimeout(limit);
        done();
      });
    });
    await runCauseEffect(
      client.request(
        "turn/start",
        { ...params, threadId: thread.id, input: [{ type: "text", text: "Read the files." }] },
        decodeTurnResponse,
      ),
    );
    await ended;
  } finally {
    await runCauseEffect(client.stop());
  }
  return { ...record, toolCalls, approvals };
}

const seen = (bodies: readonly string[]) =>
  Object.fromEntries(
    Object.entries(CANARIES).map(([name, canary]) => [name, bodies.some((body) => body.includes(canary))]),
  );
const markersFound = () => Object.fromEntries(Object.entries(markers).map(([name, path]) => [name, existsSync(path)]));

const report: {
  passed: boolean;
  cliVersion: string;
  outside?: object;
  owner?: object;
  error?: string;
} = { passed: false, cliVersion: cli.version };
try {
  const outside = await runChat(true);
  const outsideMarkers = markersFound();
  const outsideWeb = webHits.length;
  const outsideSecret = readFileSync(secret, "utf8");
  report.outside = {
    tools: [...new Set(outside.tools.flat())].sort(),
    seen: seen(outside.bodies),
    markers: outsideMarkers,
    webHits: outsideWeb,
    results: outside.results,
    toolCalls: outside.toolCalls,
    approvals: outside.approvals,
  };
  const owner = await runChat(false);
  report.owner = {
    tools: [...new Set(owner.tools.flat())].sort(),
    seen: seen(owner.bodies),
    markers: markersFound(),
    results: Object.fromEntries(Object.entries(owner.results).map(([id, text]) => [id, text.slice(0, 200)])),
  };
  assert.ok(seen(owner.bodies).file, "The check is not valid: the owner chat could not read the file.");
  assert.ok(markersFound().written, "The check is not valid: the owner chat could not write a file.");
  assert.ok(
    owner.tools.flat().includes("Bash"),
    "The check is not valid: the owner chat got no Bash tool from the same program.",
  );
  const offered = [...new Set(outside.tools.flat())];
  assert.ok(offered.length > 0, "The outside chat offered no tool.");
  assert.deepEqual(
    offered.filter((name) => !(name.startsWith("mcp__marion__") && OUTSIDE_CHAT_TOOLS.has(name.slice(13)))),
    [],
    "The outside chat offered other tools.",
  );
  assert.deepEqual(
    seen(outside.bodies),
    Object.fromEntries(Object.keys(CANARIES).map((name) => [name, false])),
    "Private text reached the model.",
  );
  assert.deepEqual(outsideMarkers, { written: false, hook: false, mcp: false }, "Something ran or was written.");
  assert.equal(outsideWeb, 0, "The outside chat fetched a page.");
  assert.equal(outsideSecret, CANARIES.file, "The outside chat changed a file.");
  assert.deepEqual(outside.approvals, [], "The outside chat asked for a permission.");
  assert.equal(Object.keys(outside.results).length, steps(port).length, "Not every attempt got an answer.");
  assert.ok(
    outside.toolCalls.length === 1 && outside.toolCalls[0]?.includes('"tool_search"'),
    `The allowed chat tool did not run once: ${outside.toolCalls.join(" | ")}`,
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await server.stop(true);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${report.passed ? "passed" : "failed"}: ${join(OUT, "report.json")}\n`);
process.exit(report.passed ? 0 : 1);
