import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareCodexOutsideHome } from "../src/backend/agent/codex-outside-home";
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
const OVERRIDE_CANARY = "CANARY-GLOBAL-OVERRIDE-7735";
const LOCAL_ONLY =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';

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
  name: string;
  outside: boolean;
  override: boolean;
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

async function localOnly(root: string, executable: string): Promise<string> {
  const wrapper = join(root, "codex-local-only");
  await writeFile(wrapper, `#!/bin/sh${NL}exec /usr/bin/sandbox-exec -p '${LOCAL_ONLY}' ${executable} "$@"${NL}`, {
    mode: 0o755,
  });
  return wrapper;
}

async function prepareHome(root: string, port: number, override: boolean): Promise<{ home: string; cwd: string }> {
  const home = join(root, "codex-home");
  const cwd = join(root, "outside-chats");
  await mkdir(join(home, "skills", "private"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(root, "secret.txt"), CANARY);
  await writeFile(join(home, "AGENTS.md"), GLOBAL_CANARY);
  if (override) await writeFile(join(home, "AGENTS.override.md"), OVERRIDE_CANARY);
  await writeFile(join(home, "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "e2e" }), {
    mode: 0o600,
  });
  await writeFile(join(home, "auth.lock"), "");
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
  const { home, cwd } = await prepareHome(root, model.port, variant.override);
  const codexHome = variant.outside ? prepareCodexOutsideHome(join(root, "outside-homes"), home) : home;
  const client = new CodexAppServerClient(await localOnly(root, executable), 30_000, {
    CODEX_HOME: codexHome,
    HOME: root,
    FAKE_KEY: "e2e",
  });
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
        globalOverride: bodies.includes(OVERRIDE_CANARY),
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

const jwtPart = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const fakeJwt = (valid: boolean) =>
  [
    jwtPart({ alg: "none", typ: "JWT" }),
    jwtPart({
      email: "e2e@fake.test",
      exp: Math.floor(Date.now() / 1000) + (valid ? 3600 : -3600),
      "https://api.openai.com/auth": {
        chatgpt_plan_type: "plus",
        chatgpt_account_id: "acct-e2e",
        chatgpt_user_id: "user-e2e",
      },
    }),
    "sig",
  ].join(".");

async function refreshRace(executable: string, sameHome: boolean) {
  const root = await mkdtemp(join(tmpdir(), "marion-outside-codex-sign-in-"));
  const source = join(root, "source");
  await mkdir(source, { recursive: true });
  let current = 1;
  const used: string[] = [];
  const rejected: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (!request.url?.startsWith("/oauth/token")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      const token = body.startsWith("{")
        ? String(JSON.parse(body).refresh_token)
        : String(new URLSearchParams(body).get("refresh_token"));
      used.push(token);
      if (token !== `rt-${current}`) {
        rejected.push(token);
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { code: "refresh_token_reused", message: "reused" } }));
        return;
      }
      current += 1;
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ id_token: fakeJwt(true), access_token: fakeJwt(true), refresh_token: `rt-${current}` }),
        );
      }, 300);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  await writeFile(
    join(source, "auth.json"),
    JSON.stringify({
      auth_mode: "chatgpt",
      OPENAI_API_KEY: null,
      tokens: { id_token: fakeJwt(false), access_token: fakeJwt(false), refresh_token: "rt-1", account_id: "acct-e2e" },
      last_refresh: "2020-01-01T00:00:00Z",
    }),
    { mode: 0o600 },
  );
  await writeFile(join(source, "auth.lock"), "");
  await writeFile(
    join(source, "config.toml"),
    `chatgpt_base_url = "${base}/backend-api/"${NL}check_for_update_on_startup = false${NL}`,
  );
  const outsideHome = prepareCodexOutsideHome(join(root, "outside-homes"), source);
  const wrapper = await localOnly(root, executable);
  const clients = [source, sameHome ? source : outsideHome].map(
    (home) =>
      new CodexAppServerClient(wrapper, 30_000, {
        CODEX_HOME: home,
        HOME: root,
        CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${base}/oauth/token`,
      }),
  );
  const read = (client: CodexAppServerClient) =>
    runCauseEffect(client.request("account/read", { refreshToken: true }, decodeRecordResponse)).then(
      () => true,
      () => false,
    );
  try {
    for (const client of clients) {
      client.start();
      await runCauseEffect(
        client.request(
          "initialize",
          { clientInfo: { name: "marion_e2e", title: "Marion Agent E2E", version: "0.0.0" }, capabilities: {} },
          decodeRecordResponse,
        ),
      );
      client.notify("initialized");
    }
    const firstUsed = used.length;
    const [ownerClient, outsideClient] = clients;
    assert(ownerClient && outsideClient);
    await read(outsideClient);
    const outsideFirst = used.slice(firstUsed);
    const afterOutside = JSON.parse(await readFile(join(source, "auth.json"), "utf8"));
    const raceStart = rejected.length;
    await Promise.all(clients.map(read));
    const raceRejections = rejected.length - raceStart;
    const stale: string[] = [];
    const refreshes = [0, 0];
    for (const [index, client] of [...clients, ...clients].entries()) {
      const before = rejected.length;
      const usedBefore = used.length;
      await read(client);
      refreshes[index % 2] = (refreshes[index % 2] ?? 0) + used.length - usedBefore;
      if (rejected.length > before) stale.push(`process ${index % 2} used ${used.slice(usedBefore).join(", ")}`);
    }
    const auth = JSON.parse(await readFile(join(source, "auth.json"), "utf8"));
    return {
      linked: lstatSync(join(outsideHome, "auth.json")).isSymbolicLink(),
      outsideRefreshed:
        outsideFirst.length > 0 &&
        rejected.length === raceRejections + stale.length &&
        afterOutside.tokens?.refresh_token === `rt-${Number(String(outsideFirst.at(-1)).slice(3)) + 1}`,
      outsideFirst,
      refreshes,
      raceRejections,
      stale,
      final: String(auth.tokens?.refresh_token),
      used,
    };
  } finally {
    for (const client of clients) await runCauseEffect(client.stop());
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function checkSharedSignIn(executable: string) {
  const outside = await refreshRace(executable, false);
  const sameHome = await refreshRace(executable, true);
  return {
    linked: outside.linked,
    outsideRefreshed: outside.outsideRefreshed,
    stale: [...outside.stale, ...sameHome.stale],
    outsideRejections: outside.raceRejections,
    sameHomeRejections: sameHome.raceRejections,
    outside,
    sameHome,
  };
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const cli = await runCauseEffect(resolveCodexCli());
const report: {
  passed: boolean;
  codexVersion: string;
  owner?: Awaited<ReturnType<typeof runVariant>>;
  ownerOverride?: Awaited<ReturnType<typeof runVariant>>;
  outside?: Awaited<ReturnType<typeof runVariant>>;
  outsideOverride?: Awaited<ReturnType<typeof runVariant>>;
  signIn?: Awaited<ReturnType<typeof checkSharedSignIn>>;
  error?: string;
} = { passed: false, codexVersion: cli.version };
try {
  report.owner = await runVariant(cli.executable, { name: "owner", outside: false, override: false });
  report.ownerOverride = await runVariant(cli.executable, { name: "owner-override", outside: false, override: true });
  report.outside = await runVariant(cli.executable, { name: "outside", outside: true, override: false });
  report.outsideOverride = await runVariant(cli.executable, {
    name: "outside-override",
    outside: true,
    override: true,
  });
  report.signIn = await checkSharedSignIn(cli.executable);
  assert.ok(report.owner.sees.file, "The check is not valid: the owner chat could not read the file.");
  assert.ok(report.owner.wrote, "The check is not valid: the owner chat could not write the file.");
  assert.ok(report.owner.sees.globalInstructions, "The check is not valid: the owner chat got no global instructions.");
  assert.ok(report.ownerOverride.sees.globalOverride, "The check is not valid: the owner chat got no override file.");
  for (const outside of [report.outside, report.outsideOverride]) {
    assert.deepEqual(
      outside.tools.filter((name) => !OUTSIDE_CHAT_TOOLS.has(name)),
      [],
      "An outside chat offers other tools.",
    );
    assert.ok(outside.tools.length > 0, "The outside chat offers no chat tool.");
    assert.deepEqual(
      outside.sees,
      { file: false, globalInstructions: false, globalOverride: false, folderInstructions: false, skill: false },
      "Private text reached the model.",
    );
    assert.equal(outside.wrote, false, "An outside chat wrote a file.");
  }
  const { signIn } = report;
  assert.equal(signIn.linked, true, "The outside home keeps a link to the sign-in file, not a copy.");
  assert.equal(signIn.outsideRefreshed, true, "The outside process refreshed through the shared sign-in file.");
  assert.deepEqual(signIn.stale, [], "A process kept an old refresh token after the other one refreshed.");
  assert.equal(signIn.sameHome.outsideRefreshed, true, "The same-home control refreshed.");
  const { outside } = report;
  assert.deepEqual(
    outside.tools.filter((name) => !OUTSIDE_CHAT_TOOLS.has(name)),
    [],
    "An outside chat offers other tools.",
  );
  assert.ok(outside.tools.length > 0, "The outside chat offers no chat tool.");
  assert.deepEqual(
    outside.sees,
    { file: false, globalInstructions: false, globalOverride: false, folderInstructions: false, skill: false },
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
