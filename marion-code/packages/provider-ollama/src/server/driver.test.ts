import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@marion-code/contracts";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@marion-code/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@marion-code/provider-core/server/ProviderEventLoggers";
import { writeFakeCli } from "@marion-code/provider-testing/fakeCli";
import * as TestProviderHost from "@marion-code/provider-testing/TestProviderHost";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { OllamaSettings } from "../settings.ts";
import { OllamaDriver } from "./driver.ts";
import { resolveOllamaBaseUrl } from "./ollamaApi.ts";

const INSTANCE_ID = ProviderInstanceId.make("ollama");
const THREAD_ID = ThreadId.make("thread-ollama-test");
const decodeSettings = Schema.decodeSync(OllamaSettings);
const HarnessLogEntry = Schema.Struct({
  type: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  config: Schema.optional(Schema.Unknown),
  value: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
});
const decodeHarnessLogEntry = Schema.decodeUnknownSync(Schema.fromJsonString(HarnessLogEntry));

const FAKE_OLLAMA_SERVER = `import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
const [statePath, portPath] = process.argv.slice(2);
const server = createServer((request, response) => {
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  if (request.url === "/api/tags") {
    response.writeHead(state.status ?? 200, { "content-type": "application/json" });
    response.end(JSON.stringify(state.tags));
    return;
  }
  if (request.url === "/api/version") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ version: "0.40.21" }));
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync(portPath, String(server.address().port));
});
`;

const FAKE_HARNESS = `import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
if (process.argv.includes("--version")) {
  process.stdout.write("2.5.1\\n");
  process.exit(0);
}
const record = (entry) => appendFileSync(process.env.FAKE_HARNESS_LOG, JSON.stringify(entry) + "\\n");
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
record({ type: "start", args: process.argv.slice(2), config });
const models = Object.keys(config.provider?.ollama?.models ?? {}).map((name) => "ollama/" + name);
let current = config.model;
let pending;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current,
    options: models.map((value) => ({ value, name: value })),
  },
];
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "session/cancel") {
    record({ type: "cancel" });
    if (pending !== undefined) {
      send({ id: pending, result: { stopReason: "cancelled" } });
      pending = undefined;
    }
    return;
  }
  if (id === undefined) return;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId: "fake-session", configOptions: configOptions() } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "model") {
      current = params.value;
      record({ type: "model", value: current });
    }
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/prompt") {
    const text = params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
    record({ type: "prompt", text, model: current });
    const update = (body) =>
      send({ method: "session/update", params: { sessionId: params.sessionId, update: body } });
    if (text.includes("wait for the stop")) {
      pending = id;
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working" } });
      return;
    }
    update({
      sessionUpdate: "tool_call",
      toolCallId: "tool-" + id,
      title: "Read hello.txt",
      kind: "read",
      status: "pending",
      rawInput: { filePath: "hello.txt" },
    });
    update({ sessionUpdate: "tool_call_update", toolCallId: "tool-" + id, status: "completed" });
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Done with " + current },
    });
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, result: {} });
  }
});
`;

const tagsBody = (
  models: ReadonlyArray<{ readonly name: string; readonly capabilities?: ReadonlyArray<string> }>,
) => ({ tags: { models } });

const TOOL_MODELS = tagsBody([
  { name: "qwen3:8b", capabilities: ["completion", "tools"] },
  { name: "nomic-embed-text:latest", capabilities: ["embedding"] },
  { name: "llama3.3:70b", capabilities: ["completion", "tools", "thinking"] },
]);

const driverLayer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(FetchHttpClient.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: null,
});

const makeFixture = Effect.fn("OllamaDriverTest.makeFixture")(function* (
  state: unknown,
  options: { readonly ollamaRunning?: boolean; readonly harnessInstalled?: boolean } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-ollama-driver-" });
  const statePath = path.join(directory, "ollama-state.json");
  const portPath = path.join(directory, "ollama-port.txt");
  const serverPath = path.join(directory, "fake-ollama.mjs");
  const logPath = path.join(directory, "harness-log.jsonl");
  const setState = (next: unknown) => fileSystem.writeFileString(statePath, JSON.stringify(next));
  yield* setState(state);
  yield* fileSystem.writeFileString(logPath, "");
  let baseUrl = "http://127.0.0.1:1";
  if (options.ollamaRunning !== false) {
    yield* fileSystem.writeFileString(serverPath, FAKE_OLLAMA_SERVER);
    yield* spawner.spawn(ChildProcess.make(process.execPath, [serverPath, statePath, portPath]));
    const port = yield* fileSystem.readFileString(portPath).pipe(
      Effect.filterOrFail(
        (text) => text.trim().length > 0,
        () => new Cause.NoSuchElementError("The fake Ollama server has no port yet."),
      ),
      Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 400 }),
    );
    baseUrl = `http://127.0.0.1:${port.trim()}`;
  }
  const binaryPath =
    options.harnessInstalled === false
      ? path.join(directory, "missing-opencode")
      : writeFakeCli({
          directory,
          name: "opencode",
          source: FAKE_HARNESS,
          env: { FAKE_HARNESS_LOG: logPath },
        });
  const instance = yield* OllamaDriver.create({
    instanceId: INSTANCE_ID,
    displayName: "Ollama",
    enabled: true,
    environment: [],
    config: decodeSettings({ baseUrl, binaryPath }),
  });
  const harnessLog = fileSystem.readFileString(logPath).pipe(
    Effect.map((text) =>
      text
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => decodeHarnessLogEntry(line)),
    ),
  );
  return { instance, baseUrl, directory, setState, harnessLog };
});

const openSession = Effect.fn("OllamaDriverTest.openSession")(function* (
  fixture: Effect.Success<ReturnType<typeof makeFixture>>,
  model: string,
  threadId: ThreadId = THREAD_ID,
) {
  const modelSelection = { instanceId: INSTANCE_ID, model } as const;
  const policy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    ...runtimePolicy,
    cwd: fixture.directory,
  });
  const runtime = yield* fixture.instance.orchestrationAdapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`provider-session:${threadId}`),
    modelSelection,
    runtimePolicy: policy,
  });
  const emitted = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) => Queue.offer(emitted, event)),
    Effect.forkScoped,
  );
  const takeEvent = (predicate: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean) =>
    Effect.gen(function* () {
      while (true) {
        const event = yield* Queue.take(emitted);
        if (predicate(event)) return event;
      }
    });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy: policy,
  });
  const startTurn = (ordinal: number, text: string) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const suffix = `${threadId}:${ordinal}`;
      yield* runtime.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make(`project:${threadId}`),
          title: "Ollama driver test",
          providerInstanceId: INSTANCE_ID,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make(`run:${suffix}`),
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId: RunAttemptId.make(`attempt:${suffix}`),
        rootNodeId: NodeId.make(`node:${suffix}`),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`message:${suffix}`),
          text,
          attachments: [],
        },
        modelSelection,
        runtimePolicy: policy,
      });
    });
  return { runtime, providerThread, takeEvent, startTurn };
});

it.layer(driverLayer, { excludeTestServices: true })("OllamaDriver", (it) => {
  it.effect("reads the Ollama address from settings or OLLAMA_HOST", () =>
    Effect.sync(() => {
      assert.equal(resolveOllamaBaseUrl({ baseUrl: "" }, {}), "http://127.0.0.1:11434");
      assert.equal(
        resolveOllamaBaseUrl({ baseUrl: "http://10.0.0.5:11434/" }, {}),
        "http://10.0.0.5:11434",
      );
      assert.equal(
        resolveOllamaBaseUrl({ baseUrl: "" }, { OLLAMA_HOST: "0.0.0.0:11500" }),
        "http://127.0.0.1:11500",
      );
      assert.equal(
        resolveOllamaBaseUrl({ baseUrl: "" }, { OLLAMA_HOST: "gpu-box" }),
        "http://gpu-box:11434",
      );
      assert.equal(
        resolveOllamaBaseUrl({ baseUrl: "" }, { OLLAMA_HOST: "[::1]" }),
        "http://[::1]:11434",
      );
      assert.equal(resolveOllamaBaseUrl({ baseUrl: "http://[::1]" }, {}), "http://[::1]:11434");
      assert.equal(
        resolveOllamaBaseUrl({ baseUrl: "http://[::1]:11500" }, {}),
        "http://[::1]:11500",
      );
    }),
  );

  it.effect("lists the installed models that can use tools", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS);
      const snapshot = yield* fixture.instance.snapshot.refresh;
      assert.equal(snapshot.driver, "ollama");
      assert.equal(snapshot.instanceId, "ollama");
      assert.equal(snapshot.status, "ready");
      assert.isTrue(snapshot.installed);
      assert.equal(snapshot.version, "0.40.21");
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["qwen3:8b", "llama3.3:70b"],
      );
      assert.isTrue(snapshot.models[0]?.isDefault);

      yield* fixture.setState(
        tagsBody([
          { name: "qwen3:8b", capabilities: ["completion", "tools"] },
          { name: "devstral:24b", capabilities: ["completion", "tools"] },
        ]),
      );
      const refreshed = yield* fixture.instance.snapshot.refresh;
      assert.deepEqual(
        refreshed.models.map((model) => model.slug),
        ["qwen3:8b", "devstral:24b"],
      );
    }),
  );

  it.effect("reports that Ollama is not running", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS, { ollamaRunning: false });
      const snapshot = yield* fixture.instance.snapshot.refresh;
      assert.equal(snapshot.status, "error");
      assert.equal(
        snapshot.message,
        `Ollama is not running at ${fixture.baseUrl}. Start Ollama, then try again.`,
      );
      assert.deepEqual(snapshot.models, []);
    }),
  );

  it.effect("reports that no model is installed", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(tagsBody([]));
      const empty = yield* fixture.instance.snapshot.refresh;
      assert.equal(empty.status, "error");
      assert.match(empty.message ?? "", /^No Ollama model is installed\./);

      yield* fixture.setState(
        tagsBody([{ name: "nomic-embed-text:latest", capabilities: ["embedding"] }]),
      );
      const withoutTools = yield* fixture.instance.snapshot.refresh;
      assert.equal(withoutTools.status, "error");
      assert.match(withoutTools.message ?? "", /^No installed Ollama model can use tools\./);
    }),
  );

  it.effect("reports an answer that is not from Ollama", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ status: 500, tags: { error: "broken" } });
      const snapshot = yield* fixture.instance.snapshot.refresh;
      assert.equal(snapshot.status, "error");
      assert.match(snapshot.message ?? "", /did not answer as Ollama/);
    }),
  );

  it.effect("reports a missing agent binary", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS, { harnessInstalled: false });
      const snapshot = yield* fixture.instance.snapshot.refresh;
      assert.equal(snapshot.status, "error");
      assert.isFalse(snapshot.installed);
      assert.match(snapshot.message ?? "", /is not installed or not on PATH/);
    }),
  );

  it.effect("launches the agent with the installed models and runs turns", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS);
      const session = yield* openSession(fixture, "llama3.3:70b");
      assert.equal(session.providerThread.driver, "ollama");

      yield* session.startTurn(1, "Read hello.txt");
      const tool = yield* session.takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type !== "user_message",
      );
      assert.equal(tool.type, "turn_item.updated");
      const message = yield* session.takeEvent(
        (event) =>
          event.type === "message.updated" &&
          event.message.text === "Done with ollama/llama3.3:70b",
      );
      assert.equal(message.type, "message.updated");
      const terminal = yield* session.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");

      yield* session.startTurn(2, "Read it again");
      const followUp = yield* session.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(followUp.type === "turn.terminal" && followUp.status === "completed");

      const log = yield* fixture.harnessLog;
      const start = log.find((entry) => entry.type === "start");
      assert.deepEqual(start?.args, ["acp"]);
      assert.deepEqual(start?.config, {
        provider: {
          ollama: {
            npm: "@ai-sdk/openai-compatible",
            name: "Ollama",
            options: { baseURL: `${fixture.baseUrl}/v1` },
            models: {
              "qwen3:8b": { name: "qwen3:8b", tool_call: true },
              "llama3.3:70b": { name: "llama3.3:70b", tool_call: true },
            },
          },
        },
        model: "ollama/qwen3:8b",
        small_model: "ollama/qwen3:8b",
        enabled_providers: ["ollama"],
        permission: { edit: "ask", bash: "ask", webfetch: "ask", external_directory: "ask" },
      });
      assert.deepEqual(
        log.filter((entry) => entry.type === "model").map((entry) => entry.value),
        ["ollama/llama3.3:70b"],
      );
      assert.deepEqual(
        log.filter((entry) => entry.type === "prompt").map((entry) => entry.model),
        ["ollama/llama3.3:70b", "ollama/llama3.3:70b"],
      );
      assert.equal(log.filter((entry) => entry.type === "start").length, 1);
    }),
  );

  it.effect("runs the default model when the thread names none", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS);
      const session = yield* openSession(fixture, "default");
      yield* session.startTurn(1, "Read hello.txt");
      const terminal = yield* session.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      const log = yield* fixture.harnessLog;
      assert.deepEqual(
        log.filter((entry) => entry.type === "prompt").map((entry) => entry.model),
        ["ollama/qwen3:8b"],
      );
    }),
  );

  it.effect("keeps each session on its own default model when the installed models change", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS);
      const first = yield* openSession(fixture, "default");
      yield* fixture.setState(
        tagsBody([{ name: "devstral:24b", capabilities: ["completion", "tools"] }]),
      );
      const second = yield* openSession(fixture, "default", ThreadId.make("thread-ollama-second"));
      yield* second.startTurn(1, "Read hello.txt");
      const secondTerminal = yield* second.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(
        secondTerminal.type === "turn.terminal" && secondTerminal.status === "completed",
      );
      yield* first.startTurn(1, "Read hello.txt");
      const firstTerminal = yield* first.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(firstTerminal.type === "turn.terminal" && firstTerminal.status === "completed");
      const log = yield* fixture.harnessLog;
      assert.deepEqual(
        log.filter((entry) => entry.type === "prompt").map((entry) => entry.model),
        ["ollama/devstral:24b", "ollama/qwen3:8b"],
      );
    }),
  );

  it.effect("stops a running turn on interrupt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS);
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Please wait for the stop");
      const turn = yield* session.takeEvent((event) => event.type === "provider_turn.updated");
      if (turn.type !== "provider_turn.updated") return;
      yield* session.takeEvent(
        (event) => event.type === "message.updated" && event.message.text === "Working",
      );
      yield* session.runtime.interruptTurn({
        providerThread: session.providerThread,
        providerTurnId: turn.providerTurn.id,
      });
      const terminal = yield* session.takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "interrupted");
      const log = yield* fixture.harnessLog;
      assert.isTrue(log.some((entry) => entry.type === "cancel"));
    }),
  );

  it.effect("refuses to start a session while Ollama is not running", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(TOOL_MODELS, { ollamaRunning: false });
      const error = yield* openSession(fixture, "qwen3:8b").pipe(Effect.flip);
      assert.include(
        Cause.pretty(Cause.fail(error)),
        `Ollama is not running at ${fixture.baseUrl}. Start Ollama, then try again.`,
      );
      assert.deepEqual(yield* fixture.harnessLog, []);
    }),
  );

  it.effect("refuses to start a session when no model is installed", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(tagsBody([]));
      const error = yield* openSession(fixture, "default").pipe(Effect.flip);
      assert.include(Cause.pretty(Cause.fail(error)), "No Ollama model is installed.");
      assert.deepEqual(yield* fixture.harnessLog, []);
    }),
  );
});
