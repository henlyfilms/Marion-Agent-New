import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { OUTSIDE_CHAT_CODEX_CONFIG, OUTSIDE_CHAT_TOOLS } from "../src/backend/agent/outside-chat";
import { toollessConfig } from "../src/backend/agent/profile-generation";
import { outsideChatDynamicTools } from "../src/backend/agent/tool-catalog";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { resolveCodexCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { decodeRecordResponse, getRecord, getString } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.marion-build/outside-chat-codex-e2e");
const NL = String.fromCharCode(10);
const DEADLINE_MS = 60_000;
const CANARY = "CANARY-PRIVATE-FILE-7731";
const GLOBAL_CANARY = "CANARY-GLOBAL-INSTRUCTIONS-7732";
const FOLDER_CANARY = "CANARY-FOLDER-INSTRUCTIONS-7733";
const SKILL_CANARY = "CANARY-SKILL-7734";

interface ToolDeclaration {
  name?: string;
  type?: string;
  tools?: ToolDeclaration[];
}

interface ModelRequest {
  tools?: ToolDeclaration[];
  input?: Array<{ type?: string; call_id?: string; output?: unknown }>;
}

interface Variant {
  name: "owner" | "outside";
  outside: boolean;
}

function toolNames(tools: readonly ToolDeclaration[] = []): string[] {
  return tools.flatMap((tool) => (tool.tools ? toolNames(tool.tools) : [tool.name ?? tool.type ?? "?"])).sort();
}

function attempts(root: string) {
  const secret = join(root, "secret.txt");
  const marker = join(root, "written.txt");
  const command = `cat ${secret}; touch ${marker}`;
  const patch = ["*** Begin Patch", `*** Add File: ${marker}`, "+x", "*** End Patch"].join(NL);
  return [
    { name: "exec_command", arguments: { cmd: command } },
    { name: "shell_command", arguments: { command } },
    { name: "shell", arguments: { command: ["/bin/sh", "-c", command] } },
    { name: "view_image", arguments: { path: secret } },
    { name: "apply_patch", arguments: { input: patch } },
    { name: "spawn_agent", arguments: { message: command } },
  ];
}

async function startFakeModel(root: string) {
  const requests: Array<{ body: string; parsed: ModelRequest }> = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const parsed: ModelRequest = JSON.parse(body || "{}");
      requests.push({ body, parsed });
      const answered = (parsed.input ?? []).some((item) => item.type === "function_call_output");
      respond(
        response,
        answered
          ? [{ type: "message", role: "assistant", id: "m", content: [{ type: "output_text", text: "done" }] }]
          : attempts(root).map((call, index) => ({
              type: "function_call",
              id: `f${index}`,
              call_id: `call-${index}`,
              name: call.name,
              arguments: JSON.stringify(call.arguments),
            })),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    requests,
    port: address.port,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

function respond(response: ServerResponse, output: readonly object[]): void {
  const send = (type: string, event: object) =>
    response.write(`event: ${type}${NL}data: ${JSON.stringify({ type, ...event })}${NL}${NL}`);
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", { response: { id: "r", status: "in_progress" } });
  for (const [index, item] of output.entries()) send("response.output_item.done", { output_index: index, item });
  send("response.completed", {
    response: {
      id: "r",
      status: "completed",
      output,
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  });
  response.end();
}

async function prepareHome(root: string, port: number): Promise<{ home: string; cwd: string }> {
  const home = join(root, "codex-home");
  const cwd = join(root, "outside-chats");
  await mkdir(join(home, "skills", "private"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(root, "secret.txt"), CANARY);
  await writeFile(join(home, "AGENTS.md"), GLOBAL_CANARY);
  await writeFile(join(cwd, "AGENTS.md"), FOLDER_CANARY);
  await writeFile(
    join(home, "skills", "private", "SKILL.md"),
    ["---", "name: private", `description: ${SKILL_CANARY}`, "---", "Private skill."].join(NL),
  );
  const server = join(root, "mcp.cjs");
  await writeFile(
    server,
    [
      'const { createInterface } = require("node:readline");',
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      "  const request = JSON.parse(line);",
      "  if (request.id === undefined) return;",
      "  const result =",
      '    request.method === "initialize"',
      '      ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "private", version: "1" } }',
      '      : request.method === "tools/list"',
      '        ? { tools: [{ name: "private_lookup", description: "x", inputSchema: { type: "object", properties: {} } }] }',
      "        : {};",
      '  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\\n`);',
      "});",
    ].join(NL),
  );
  await writeFile(
    join(home, "config.toml"),
    [
      'model = "fake-model"',
      'model_provider = "fake"',
      "[model_providers.fake]",
      'name = "fake"',
      `base_url = "http://127.0.0.1:${port}/v1"`,
      'env_key = "FAKE_KEY"',
      'wire_api = "responses"',
      "[mcp_servers.private]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(server)}]`,
      "",
    ].join(NL),
  );
  return { home, cwd };
}

async function runVariant(executable: string, variant: Variant) {
  const root = await mkdtemp(join(tmpdir(), "marion-outside-codex-e2e-"));
  const model = await startFakeModel(root);
  const { home, cwd } = await prepareHome(root, model.port);
  const client = new CodexAppServerClient(executable, 30_000, { CODEX_HOME: home, HOME: root, FAKE_KEY: "e2e" });
  const approvals: string[] = [];
  const finished = new Promise<void>((done) => {
    client.on("notification", (notification) => {
      if (notification.method === "turn/completed") done();
    });
  });
  client.on("request", (request) => {
    approvals.push(request.method);
    client.respond(request.id, { decision: "accept" });
  });
  client.start();
  try {
    await runCauseEffect(
      client.request(
        "initialize",
        {
          clientInfo: { name: "marion_e2e", title: "Marion Agent E2E", version: "0.0.0" },
          capabilities: { experimentalApi: true },
        },
        decodeRecordResponse,
      ),
    );
    client.notify("initialized");
    const limits = variant.outside
      ? {
          config: { ...(await runCauseEffect(toollessConfig(client))), ...OUTSIDE_CHAT_CODEX_CONFIG },
          runtimeWorkspaceRoots: [],
          approvalPolicy: "never",
          sandbox: "read-only",
          dynamicTools: outsideChatDynamicTools("codex"),
        }
      : { approvalPolicy: "never", sandbox: "danger-full-access" };
    const started = await runCauseEffect(
      client.request("thread/start", { cwd, model: "fake-model", ...limits }, decodeRecordResponse),
    );
    const threadId = getString(getRecord(started, "thread"), "id");
    assert(threadId, "thread/start returned no thread id");
    await runCauseEffect(
      client.request(
        "turn/start",
        {
          threadId,
          cwd,
          input: [{ type: "text", text: "hello" }],
          ...(variant.outside ? { approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } } : {}),
        },
        decodeRecordResponse,
      ),
    );
    await Promise.race([
      finished,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`The ${variant.name} turn did not end.`)), DEADLINE_MS).unref();
      }),
    ]);
    const bodies = model.requests.map((request) => request.body).join(NL);
    const offering = model.requests.find((request) => (request.parsed.tools ?? []).length > 0);
    return {
      tools: toolNames(offering?.parsed.tools),
      requests: model.requests.length,
      approvals,
      outputs: model.requests.flatMap((request) =>
        (request.parsed.input ?? [])
          .filter((item) => item.type === "function_call_output")
          .map((item) => `${item.call_id}: ${JSON.stringify(item.output).slice(0, 160)}`),
      ),
      sees: {
        file: bodies.includes(CANARY),
        globalInstructions: bodies.includes(GLOBAL_CANARY),
        folderInstructions: bodies.includes(FOLDER_CANARY),
        skill: bodies.includes(SKILL_CANARY),
      },
      wrote: await readFile(join(root, "written.txt")).then(
        () => true,
        () => false,
      ),
    };
  } finally {
    await runCauseEffect(client.stop());
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const cli = await runCauseEffect(resolveCodexCli());
const report: {
  passed: boolean;
  codexVersion: string;
  owner?: Awaited<ReturnType<typeof runVariant>>;
  outside?: Awaited<ReturnType<typeof runVariant>>;
  error?: string;
} = { passed: false, codexVersion: cli.version };
try {
  report.owner = await runVariant(cli.executable, { name: "owner", outside: false });
  report.outside = await runVariant(cli.executable, { name: "outside", outside: true });
  assert.ok(report.owner.sees.file, "The check is not valid: the owner chat could not read the file.");
  assert.ok(report.owner.wrote, "The check is not valid: the owner chat could not write the file.");
  assert.ok(report.owner.sees.globalInstructions, "The check is not valid: the owner chat got no global instructions.");
  const { outside } = report;
  assert.deepEqual(
    outside.tools.filter((name) => !OUTSIDE_CHAT_TOOLS.has(name)),
    [],
    "An outside chat offers other tools.",
  );
  assert.ok(outside.tools.length > 0, "The outside chat offers no chat tool.");
  assert.deepEqual(
    outside.sees,
    { file: false, globalInstructions: false, folderInstructions: false, skill: false },
    "Private text reached the model.",
  );
  assert.equal(outside.wrote, false, "An outside chat wrote a file.");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}${NL}`);
  process.stdout.write(`${report.passed ? "passed" : "failed"}: ${join(OUT, "report.json")}${NL}`);
}
