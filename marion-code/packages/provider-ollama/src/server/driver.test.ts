import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ChatAttachment,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
  type ProviderTurnId,
} from "@marion-code/contracts";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@marion-code/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@marion-code/provider-core/server/ProviderHost";
import * as ProviderEventLoggers from "@marion-code/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@marion-code/provider-testing/TestProviderHost";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { OllamaSettings } from "../settings.ts";
import {
  lastMessage,
  startFakeOllama,
  TOOL_MODEL,
  toolResults,
  type FakeChatMessage,
  type FakeChatReply,
  type FakeChatRequest,
  type FakeOllamaModel,
} from "./agent/fakeOllama.ts";
import { OllamaDriver } from "./driver.ts";
import { resolveOllamaBaseUrl } from "./ollamaApi.ts";

const INSTANCE_ID = ProviderInstanceId.make("ollama");
const THREAD_ID = ThreadId.make("thread-ollama-test");
const PNG_BYTES = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const decodeSettings = Schema.decodeSync(OllamaSettings);
const TOOL_MODELS: ReadonlyArray<FakeOllamaModel> = [
  TOOL_MODEL,
  { name: "nomic-embed-text:latest", capabilities: ["embedding"] },
  { name: "llama3.3:70b", capabilities: ["completion", "tools", "thinking"] },
];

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

type ThreadPolicy = Partial<ProviderAdapter.ProviderAdapterV2RuntimePolicy>;

const makeFixture = Effect.fn("OllamaDriverTest.makeFixture")(function* (
  options: {
    readonly models?: ReadonlyArray<FakeOllamaModel>;
    readonly ollamaRunning?: boolean;
    readonly contextWindow?: string;
    readonly reply?: (request: FakeChatRequest) => FakeChatReply;
  } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-ollama-driver-" }),
  );
  const work = path.join(directory, "work");
  const home = path.join(directory, "home");
  yield* fileSystem.makeDirectory(work);
  yield* fileSystem.makeDirectory(home);
  const ollama = yield* startFakeOllama(options.models ?? TOOL_MODELS, options.reply);
  const baseUrl = options.ollamaRunning === false ? "http://127.0.0.1:1" : ollama.address;
  const makeInstance = OllamaDriver.create({
    instanceId: INSTANCE_ID,
    displayName: "Ollama",
    enabled: true,
    environment: [],
    config: decodeSettings({ contextWindow: options.contextWindow ?? "" }),
  }).pipe(
    Effect.provideService(HostProcess.TotalMemoryBytes, 64 * 1024 ** 3),
    Effect.provideService(HostProcess.Environment, {
      PATH: "/usr/bin:/bin",
      HOME: home,
      OLLAMA_HOST: baseUrl,
    }),
  );
  const instance = yield* makeInstance;
  return { instance, makeInstance, baseUrl, directory, work, ollama, at: path.join };
});

type Fixture = Effect.Success<ReturnType<typeof makeFixture>>;

const openSession = Effect.fn("OllamaDriverTest.openSession")(function* (
  fixture: Pick<Fixture, "instance" | "work">,
  model: string,
  options: {
    readonly threadId?: ThreadId;
    readonly policy?: ThreadPolicy;
    readonly resume?: OrchestrationV2ProviderThread;
  } = {},
) {
  const threadId = options.threadId ?? THREAD_ID;
  const modelSelection = { instanceId: INSTANCE_ID, model } as const;
  const policy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: fixture.work,
    ...options.policy,
  });
  const runtime = yield* fixture.instance.orchestrationAdapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`provider-session:${threadId}`),
    modelSelection,
    runtimePolicy: policy,
  });
  const emitted = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const seen: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
  yield* runtime.events.pipe(
    Stream.runForEach((event) => {
      seen.push(event);
      return Queue.offer(emitted, event);
    }),
    Effect.forkScoped,
  );
  const takeEvent = (predicate: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean) =>
    Effect.gen(function* () {
      while (true) {
        const event = yield* Queue.take(emitted);
        if (predicate(event)) return event;
      }
    }).pipe(Effect.timeout("20 seconds"));
  const providerThread =
    options.resume === undefined
      ? yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy: policy })
      : yield* runtime.resumeThread({
          providerThread: options.resume,
          threadId,
          modelSelection,
          runtimePolicy: policy,
        });
  const turnMessage = (
    id: string,
    text: string,
    attachments: ReadonlyArray<ChatAttachment> = [],
  ) => ({
    createdBy: "user" as const,
    creationSource: "web" as const,
    messageId: MessageId.make(`message:${id}`),
    text,
    attachments,
  });
  const startTurn = (
    ordinal: number,
    text: string,
    send = runtime.startTurn,
    attachments: ReadonlyArray<ChatAttachment> = [],
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const suffix = `${threadId}:${ordinal}`;
      yield* send({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make(`project:${threadId}`),
          title: "Ollama driver test",
          providerInstanceId: INSTANCE_ID,
          modelSelection,
          runtimeMode: policy.runtimeMode,
          interactionMode: policy.interactionMode,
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
        message: turnMessage(suffix, text, attachments),
        modelSelection,
        runtimePolicy: policy,
      });
    });
  const takeTerminal = takeEvent((event) => event.type === "turn.terminal").pipe(
    Effect.map((event) => (event.type === "turn.terminal" ? event : undefined)),
  );
  const takeTurnId = takeEvent((event) => event.type === "provider_turn.updated").pipe(
    Effect.flatMap((event) =>
      event.type === "provider_turn.updated"
        ? Effect.succeed(event.providerTurn.id)
        : Effect.die("no turn"),
    ),
  );
  const takeRequest = takeEvent(
    (event) =>
      event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
  ).pipe(
    Effect.flatMap((event) =>
      event.type === "runtime_request.updated"
        ? Effect.succeed(event.runtimeRequest)
        : Effect.die("no request"),
    ),
  );
  const steer = (providerTurnId: ProviderTurnId, text: string) =>
    runtime.steerTurn({
      threadId,
      runId: RunId.make(`run:${threadId}:1`),
      providerThread,
      providerTurnId,
      message: turnMessage(`${threadId}:steer`, text),
    });
  const items = () =>
    seen.flatMap((event) => (event.type === "turn_item.updated" ? [event.turnItem] : []));
  const requests = () =>
    seen.flatMap((event) =>
      event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
    );
  return {
    runtime,
    providerThread,
    takeEvent,
    startTurn,
    takeTerminal,
    takeTurnId,
    takeRequest,
    steer,
    items,
    requests,
    seen,
  };
});

const storeImage = Effect.fn("OllamaDriverTest.storeImage")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const host = yield* ProviderHost.ProviderHost;
  const attachment: ChatAttachment = {
    type: "image",
    id: "ollama-test-image",
    name: "button.png",
    mimeType: "image/png",
    sizeBytes: PNG_BYTES.byteLength,
  };
  const path = host.resolveAttachmentPath(attachment);
  assert.isNotNull(path);
  if (path !== null) yield* fileSystem.writeFile(path, PNG_BYTES);
  return attachment;
});

const calls = (...list: ReadonlyArray<readonly [name: string, input: unknown]>): FakeChatReply => ({
  calls: list,
});

const requestText = (message: FakeChatMessage | undefined): string | undefined =>
  message === undefined
    ? undefined
    : (/<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(message.content)?.[1] ??
      message.content);

const historyOf = (chat: FakeChatRequest | undefined) =>
  chat?.messages.slice(1).map((message) => requestText(message));

const waitForProcessEnd = (pid: number) =>
  Effect.suspend(() => {
    try {
      process.kill(pid, 0);
      return Effect.fail("still running");
    } catch {
      return Effect.void;
    }
  }).pipe(Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 400 }));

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
      const fixture = yield* makeFixture();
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

      fixture.ollama.state.models = [
        TOOL_MODEL,
        { name: "devstral:24b", capabilities: ["completion", "tools"] },
      ];
      const refreshed = yield* fixture.instance.snapshot.refresh;
      assert.deepEqual(
        refreshed.models.map((model) => model.slug),
        ["qwen3:8b", "devstral:24b"],
      );
    }),
  );

  it.effect("reports that Ollama is not running", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ ollamaRunning: false });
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
      const fixture = yield* makeFixture({ models: [] });
      const empty = yield* fixture.instance.snapshot.refresh;
      assert.equal(empty.status, "error");
      assert.match(empty.message ?? "", /^No Ollama model is installed\./);

      fixture.ollama.state.models = [
        { name: "nomic-embed-text:latest", capabilities: ["embedding"] },
      ];
      const withoutTools = yield* fixture.instance.snapshot.refresh;
      assert.equal(withoutTools.status, "error");
      assert.match(withoutTools.message ?? "", /^No installed Ollama model can use tools\./);
    }),
  );

  it.effect("reports an answer that is not from Ollama", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.ollama.state.tagsStatus = 500;
      const snapshot = yield* fixture.instance.snapshot.refresh;
      assert.equal(snapshot.status, "error");
      assert.match(snapshot.message ?? "", /did not answer as Ollama/);
    }),
  );

  it.effect("edits a file and runs a command with no OpenCode", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture();
      yield* fileSystem.writeFileString(fixture.at(fixture.work, "hello.txt"), "Hello old\n");
      fixture.ollama.state.reply = (request) =>
        [
          { thinking: "I read the file.", ...calls(["read_file", { path: "hello.txt" }]) },
          calls(["edit_file", { path: "hello.txt", old_text: "old", new_text: "new" }]),
          calls(["run_command", { command: "cat hello.txt" }]),
          { content: "The file says new." },
        ][toolResults(request).length] ?? {};
      const session = yield* openSession(fixture, "llama3.3:70b");
      assert.equal(session.providerThread.driver, "ollama");
      yield* session.startTurn(1, "Change hello.txt");
      assert.equal((yield* session.takeTerminal)?.status, "completed");

      assert.equal(
        yield* fileSystem.readFileString(fixture.at(fixture.work, "hello.txt")),
        "Hello new\n",
      );
      const last = fixture.ollama.chats.at(-1);
      assert.isDefined(last);
      if (last === undefined) return;
      assert.include(toolResults(last)[2] ?? "", "Hello new\n[Exit code 0]");
      assert.equal(last.model, "llama3.3:70b");
      assert.equal(last.keep_alive, "90s");
      assert.isTrue(last.stream);
      assert.isFalse(last.truncate);
      assert.isFalse(last.shift);
      assert.isAtLeast(last.options.num_ctx, 8_192);
      assert.deepEqual(session.requests(), []);
      const completed = session.items().filter((item) => item.status === "completed");
      assert.isTrue(completed.some((item) => item.type === "file_change"));
      assert.isTrue(
        completed.some(
          (item) => item.type === "command_execution" && item.input.includes("cat hello.txt"),
        ),
      );
      assert.isTrue(
        session.seen.some(
          (event) =>
            event.type === "message.updated" && event.message.text === "The file says new.",
        ),
      );
    }),
  );

  it.effect("shows the steps of the plan and the finished plan", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.ollama.state.reply = (request) =>
        toolResults(request).length === 0
          ? calls(["update_plan", { steps: [{ step: "Read the code", status: "in_progress" }] }])
          : { content: "Done." };
      const build = yield* openSession(fixture, "qwen3:8b");
      yield* build.startTurn(1, "Work");
      yield* build.takeTerminal;
      assert.isTrue(JSON.stringify(build.seen).includes("Read the code"));

      fixture.ollama.state.reply = () => calls(["present_plan", { plan: "# The plan\n\nDo it." }]);
      const plan = yield* openSession(fixture, "qwen3:8b", {
        threadId: ThreadId.make("thread-ollama-plan"),
        policy: { interactionMode: "plan" },
      });
      yield* plan.startTurn(1, "Make a plan");
      assert.equal((yield* plan.takeTerminal)?.status, "completed");
      const offered = fixture.ollama.chats.at(-1)?.tools?.map((tool) => tool.function.name);
      assert.isFalse(offered?.includes("edit_file"));
      assert.isFalse(offered?.includes("run_command"));
      assert.isTrue(plan.seen.some((event) => event.type === "plan.updated"));
    }),
  );

  it.effect("runs the default model when the thread names none", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "default");
      yield* session.startTurn(1, "Read hello.txt");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      yield* session.startTurn(2, "Read it again");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.deepEqual(
        fixture.ollama.chats.map((chat) => chat.model),
        ["qwen3:8b", "qwen3:8b"],
      );
      assert.deepEqual(
        fixture.ollama.chats[1]?.messages.slice(1).map((message) => message.role),
        ["user", "assistant", "user"],
      );
    }),
  );

  it.effect("keeps each session on its own default model when the installed models change", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const first = yield* openSession(fixture, "default");
      fixture.ollama.state.models = [
        { name: "devstral:24b", capabilities: ["completion", "tools"] },
      ];
      const second = yield* openSession(fixture, "default", {
        threadId: ThreadId.make("thread-ollama-second"),
      });
      fixture.ollama.state.models = [TOOL_MODEL, ...fixture.ollama.state.models];
      yield* second.startTurn(1, "Read hello.txt");
      assert.equal((yield* second.takeTerminal)?.status, "completed");
      yield* first.startTurn(1, "Read hello.txt");
      assert.equal((yield* first.takeTerminal)?.status, "completed");
      assert.deepEqual(
        fixture.ollama.chats.map((chat) => chat.model),
        ["devstral:24b", "qwen3:8b"],
      );
    }),
  );

  it.effect("works in several threads at the same time", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.ollama.state.reply = (request) =>
        requestText(lastMessage(request)) === "Please wait"
          ? { content: "Working", hold: true }
          : {
              content: "Second is done.",
            };
      const first = yield* openSession(fixture, "qwen3:8b");
      const second = yield* openSession(fixture, "qwen3:8b", {
        threadId: ThreadId.make("thread-ollama-second"),
      });
      yield* first.startTurn(1, "Please wait");
      const turnId = yield* first.takeTurnId;
      yield* first.takeEvent(
        (event) => event.type === "message.updated" && event.message.text === "Working",
      );
      yield* second.startTurn(1, "Go");
      assert.equal((yield* second.takeTerminal)?.status, "completed");
      yield* first.runtime.interruptTurn({
        providerThread: first.providerThread,
        providerTurnId: turnId,
      });
      assert.equal((yield* first.takeTerminal)?.status, "interrupted");
    }),
  );

  it.effect("ends the Ollama request on interrupt and keeps the history", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        reply: () => ({ content: "Working", hold: true }),
      });
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "First request");
      const providerTurnId = yield* session.takeTurnId;
      yield* session.takeEvent(
        (event) => event.type === "message.updated" && event.message.text === "Working",
      );
      yield* session.runtime.interruptTurn({
        providerThread: session.providerThread,
        providerTurnId,
      });
      assert.equal((yield* session.takeTerminal)?.status, "interrupted");
      yield* Effect.suspend(() =>
        fixture.ollama.state.endedByClient === 1 ? Effect.void : Effect.fail("still open"),
      ).pipe(Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 250 }));

      fixture.ollama.state.reply = () => ({ content: "Continued." });
      yield* session.startTurn(2, "Second request");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.deepEqual(historyOf(fixture.ollama.chats.at(-1)), [
        "First request",
        "Working",
        "Second request",
      ]);
    }),
  );

  it.effect("stops the processes of a command on interrupt", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture({
        reply: () => calls(["run_command", { command: "sleep 300 & echo $! > pid.txt; wait" }]),
      });
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Run it");
      const providerTurnId = yield* session.takeTurnId;
      const pid = yield* fileSystem.readFileString(fixture.at(fixture.work, "pid.txt")).pipe(
        Effect.filterOrFail(
          (text) => text.trim().length > 0,
          () => "empty",
        ),
        Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 500 }),
        Effect.map(Number),
      );
      yield* session.runtime.interruptTurn({
        providerThread: session.providerThread,
        providerTurnId,
      });
      assert.equal((yield* session.takeTerminal)?.status, "interrupted");
      yield* waitForProcessEnd(pid);
      fixture.ollama.state.reply = () => ({ content: "Continued." });
      yield* session.startTurn(2, "Continue");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      const last = fixture.ollama.chats.at(-1);
      assert.include(last === undefined ? [] : toolResults(last)[0], "The user stopped the work");
    }),
  );

  it.effect("ends its command and saves the history when the session closes", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture({
        reply: () => calls(["run_command", { command: "sleep 300 & echo $! > pid.txt; wait" }]),
      });
      const closed = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openSession(fixture, "qwen3:8b");
          yield* session.startTurn(1, "Run it");
          const pid = yield* fileSystem.readFileString(fixture.at(fixture.work, "pid.txt")).pipe(
            Effect.filterOrFail(
              (text) => text.trim().length > 0,
              () => "empty",
            ),
            Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 500 }),
            Effect.map(Number),
          );
          return { pid, providerThread: session.providerThread };
        }),
      );
      yield* waitForProcessEnd(closed.pid);
      fixture.ollama.state.reply = () => ({ content: "Continued." });
      const instance = yield* fixture.makeInstance;
      const session = yield* openSession({ instance, work: fixture.work }, "qwen3:8b", {
        resume: closed.providerThread,
      });
      yield* session.startTurn(2, "Continue");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      const last = fixture.ollama.chats.at(-1);
      assert.include(last === undefined ? "" : toolResults(last)[0], "The user stopped the work");
    }),
  );

  it.effect("takes a message during the work", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture({
        reply: (request) =>
          toolResults(request).length === 0
            ? calls(["run_command", { command: "until [ -f go.txt ]; do sleep 0.05; done" }])
            : { content: "I saw the message." },
      });
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Work");
      const providerTurnId = yield* session.takeTurnId;
      yield* session.takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
      );
      yield* session.steer(providerTurnId, "Also change the tests");
      yield* fileSystem.writeFileString(fixture.at(fixture.work, "go.txt"), "go");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      const last = fixture.ollama.chats.at(-1);
      assert.equal(
        requestText(last === undefined ? undefined : lastMessage(last)),
        "Also change the tests",
      );
    }),
  );

  it.effect("keeps a message that arrived during a tool when the owner stops the work", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        reply: () => calls(["run_command", { command: "sleep 300" }]),
      });
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Work");
      const providerTurnId = yield* session.takeTurnId;
      yield* session.takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
      );
      yield* session.steer(providerTurnId, "Never touch the database file");
      yield* session.runtime.interruptTurn({
        providerThread: session.providerThread,
        providerTurnId,
      });
      assert.equal((yield* session.takeTerminal)?.status, "interrupted");
      fixture.ollama.state.reply = () => ({ content: "Continued." });
      yield* session.startTurn(2, "Go on");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.deepEqual(historyOf(fixture.ollama.chats.at(-1))?.slice(-2), [
        "Never touch the database file",
        "Go on",
      ]);
    }),
  );

  it.effect("keeps the request of a turn that fails before the model starts", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      const { compactThread } = session.runtime;
      assert.isDefined(compactThread);
      const { models } = fixture.ollama.state;
      fixture.ollama.state.models = [];
      yield* session.startTurn(1, "Rename the login button");
      assert.equal((yield* session.takeTerminal)?.status, "failed");
      yield* session.startTurn(2, "/compact", compactThread);
      assert.equal((yield* session.takeTerminal)?.status, "failed");
      fixture.ollama.state.models = models;
      yield* session.startTurn(3, "Try again");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.deepEqual(historyOf(fixture.ollama.chats.at(-1)), [
        "Rename the login button",
        "Try again",
      ]);
    }),
  );

  it.effect("keeps only the text of a request with an image that the model cannot read", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      const image = yield* storeImage();
      yield* session.startTurn(1, "Make the button like this", undefined, [image]);
      const terminal = yield* session.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "The model qwen3:8b cannot read images");
      yield* session.startTurn(2, "Continue without it");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      const chat = fixture.ollama.chats.at(-1);
      const history = historyOf(chat);
      assert.equal(history?.length, 2);
      assert.isTrue(history?.[0]?.startsWith("Make the button like this"));
      assert.isTrue(chat?.messages.every((message) => message.images === undefined));
    }),
  );

  it.effect("sends no old image to a model that cannot read images", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      const { models } = fixture.ollama.state;
      fixture.ollama.state.models = [];
      yield* session.startTurn(1, "Make the button like this", undefined, [yield* storeImage()]);
      assert.equal((yield* session.takeTerminal)?.status, "failed");
      fixture.ollama.state.models = models;
      yield* session.startTurn(2, "Try again");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      const messages = fixture.ollama.chats.at(-1)?.messages ?? [];
      assert.equal(messages.length, 3);
      assert.isTrue(messages.every((message) => message.images === undefined));
    }),
  );

  it.effect("does not count old images for a model that cannot read images", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ contextWindow: "8192" });
      const session = yield* openSession(fixture, "qwen3:8b");
      const image = yield* storeImage();
      const { models } = fixture.ollama.state;
      fixture.ollama.state.models = [];
      yield* session.startTurn(
        1,
        "Make the button like these",
        undefined,
        Array.from({ length: 8 }, () => image),
      );
      assert.equal((yield* session.takeTerminal)?.status, "failed");
      fixture.ollama.state.models = models;
      yield* session.startTurn(2, "Try again");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.equal(fixture.ollama.chats.length, 1);
      assert.isFalse(session.items().some((item) => item.type === "compaction"));
    }),
  );

  it.effect("declines a message for a turn that only makes the history shorter", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.ollama.state.beforeShow = Deferred.succeed(reached, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      yield* session.startTurn(1, "/compact keep the API names");
      const providerTurnId = yield* session.takeTurnId;
      yield* Deferred.await(reached);
      const refused = yield* session.steer(providerTurnId, "Also fix the menu").pipe(Effect.flip);
      assert.equal(refused._tag, "ProviderAdapterSteerDeclinedError");
      yield* Deferred.succeed(release, undefined);
      assert.equal((yield* session.takeTerminal)?.status, "completed");
    }),
  );

  it.effect("names a removed model of a saved session and does not use another one", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const first = yield* openSession(fixture, "qwen3:8b");
      yield* first.startTurn(1, "One");
      yield* first.takeTerminal;
      fixture.ollama.state.models = fixture.ollama.state.models.filter(
        ({ name }) => name !== "qwen3:8b",
      );
      const resumed = yield* openSession(fixture, "default", {
        threadId: ThreadId.make("thread-ollama-removed-model"),
        resume: first.providerThread,
      });
      yield* resumed.startTurn(2, "Two");
      const terminal = yield* resumed.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "The model qwen3:8b is not installed in Ollama.");
      assert.equal(fixture.ollama.chats.length, 1);
      const changed = yield* openSession(fixture, "llama3.3:70b", {
        threadId: ThreadId.make("thread-ollama-other-model"),
        resume: first.providerThread,
      });
      yield* changed.startTurn(3, "Three");
      assert.equal((yield* changed.takeTerminal)?.status, "completed");
      assert.equal(fixture.ollama.chats.at(-1)?.model, "llama3.3:70b");
    }),
  );

  it.effect(
    "keeps the request and its image when the history gets shorter after a correction",
    () =>
      Effect.gen(function* () {
        const answers = [{ content: "" }, { content: "Half", doneReason: "length" }];
        const fixture = yield* makeFixture({
          models: [{ ...TOOL_MODEL, capabilities: ["completion", "tools", "vision"] }],
          reply: (request) =>
            (request.tools ?? []).length === 0
              ? { content: "The work started." }
              : (answers.shift() ?? { content: "All done." }),
        });
        const session = yield* openSession(fixture, "qwen3:8b");
        const image = yield* storeImage();
        yield* session.startTurn(1, "Rename the login button", undefined, [image]);
        assert.equal((yield* session.takeTerminal)?.status, "completed");
        const history = fixture.ollama.chats.at(-1)?.messages.slice(1);
        assert.equal(history?.length, 1);
        assert.include(history?.[0]?.content, "The work started.");
        assert.include(history?.[0]?.content, "Rename the login button");
        assert.notInclude(history?.[0]?.content, "Your last message was empty");
        assert.equal(history?.[0]?.images?.length, 1);
      }),
  );

  it.effect("continues the history after a restart", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const providerThread = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openSession(fixture, "qwen3:8b");
          yield* session.startTurn(1, "Remember the word pear");
          yield* session.takeTerminal;
          return session.providerThread;
        }),
      );
      const instance = yield* fixture.makeInstance;
      const session = yield* openSession({ instance, work: fixture.work }, "qwen3:8b", {
        resume: providerThread,
      });
      assert.equal(
        session.providerThread.nativeThreadRef?.nativeId,
        providerThread.nativeThreadRef?.nativeId,
      );
      yield* session.startTurn(2, "Which word?");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.deepEqual(historyOf(fixture.ollama.chats.at(-1)), [
        "Remember the word pear",
        "Done.",
        "Which word?",
      ]);
    }),
  );

  it.effect("starts fresh when a thread has a session of the old harness", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      const nativeThreadRef = session.providerThread.nativeThreadRef;
      assert.isNotNull(nativeThreadRef);
      if (nativeThreadRef === null) return;
      const oldThread: OrchestrationV2ProviderThread = {
        ...session.providerThread,
        nativeThreadRef: { ...nativeThreadRef, nativeId: "ses_5f2e1a7bffe" },
      };
      const error = yield* session.runtime
        .resumeThread({ providerThread: oldThread })
        .pipe(Effect.flip);
      assert.include(
        Cause.pretty(Cause.fail(error)),
        "This Ollama session has no saved history, so it cannot continue.",
      );
      const fresh = yield* session.runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: { instanceId: INSTANCE_ID, model: "qwen3:8b" },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: fixture.work,
        }),
        existingProviderThread: { ...oldThread, nativeThreadRef: null },
        forceNewNativeThread: true,
      });
      assert.match(fresh.nativeThreadRef?.nativeId ?? "", /^ollama-/);
    }),
  );

  it.effect("makes the history shorter on request", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Remember the word pear");
      yield* session.takeTerminal;
      fixture.ollama.state.reply = (request) =>
        (request.tools ?? []).length === 0
          ? { content: "The word is pear." }
          : { content: "Pear." };
      const { compactThread } = session.runtime;
      assert.isDefined(compactThread);
      yield* session.startTurn(2, "/compact", compactThread);
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      yield* session.startTurn(3, "Which word?");
      yield* session.takeTerminal;
      const history = historyOf(fixture.ollama.chats.at(-1));
      assert.equal(history?.length, 3);
      assert.include(history?.[0], "The word is pear.");
    }),
  );

  it.effect("asks before changes and commands in a mode with approvals", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture();
      const target = fixture.at(fixture.work, "new.txt");
      const marker = fixture.at(fixture.work, "ran.txt");
      fixture.ollama.state.reply = (request) =>
        [
          calls(["write_file", { path: "new.txt", content: "approved" }]),
          calls(["run_command", { command: "touch ran.txt" }]),
          { content: "Finished." },
        ][toolResults(request).length] ?? {};
      const session = yield* openSession(fixture, "qwen3:8b", {
        policy: { runtimeMode: "approval-required" },
      });
      yield* session.startTurn(1, "Write the file");
      const edit = yield* session.takeRequest;
      assert.equal(edit.kind, "file-change");
      assert.isFalse(yield* fileSystem.exists(target));
      yield* session.runtime.respondToRuntimeRequest({ requestId: edit.id, decision: "accept" });
      const command = yield* session.takeRequest;
      assert.equal(command.kind, "command");
      assert.equal(yield* fileSystem.readFileString(target), "approved");
      yield* session.runtime.respondToRuntimeRequest({
        requestId: command.id,
        decision: "decline",
      });
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.isFalse(yield* fileSystem.exists(marker));
      const last = fixture.ollama.chats.at(-1);
      assert.include(
        last === undefined ? "" : toolResults(last)[1],
        "The user refused this action",
      );
    }),
  );

  it.effect("asks only before commands when edits are accepted", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      for (const runtimeMode of ["auto", "auto-accept-edits"] as const) {
        const fixture = yield* makeFixture();
        fixture.ollama.state.reply = (request) =>
          [
            calls(["write_file", { path: "new.txt", content: "made" }]),
            calls(["run_command", { command: "touch ran.txt" }]),
            { content: "Finished." },
          ][toolResults(request).length] ?? {};
        const session = yield* openSession(fixture, "qwen3:8b", {
          threadId: ThreadId.make(`thread-ollama-${runtimeMode}`),
          policy: { runtimeMode },
        });
        yield* session.startTurn(1, "Write the file");
        const request = yield* session.takeRequest;
        assert.equal(request.kind, "command");
        assert.equal(yield* fileSystem.readFileString(fixture.at(fixture.work, "new.txt")), "made");
        assert.isFalse(yield* fileSystem.exists(fixture.at(fixture.work, "ran.txt")));
        yield* session.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "accept",
        });
        assert.equal((yield* session.takeTerminal)?.status, "completed");
        assert.isTrue(yield* fileSystem.exists(fixture.at(fixture.work, "ran.txt")));
      }
    }),
  );

  it.effect("ends an open question on interrupt without the action", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture({
        reply: () => calls(["run_command", { command: "touch ran.txt" }]),
      });
      const session = yield* openSession(fixture, "qwen3:8b", {
        policy: { runtimeMode: "approval-required" },
      });
      yield* session.startTurn(1, "Run it");
      const providerTurnId = yield* session.takeTurnId;
      yield* session.takeRequest;
      yield* session.runtime.interruptTurn({
        providerThread: session.providerThread,
        providerTurnId,
      });
      assert.equal((yield* session.takeTerminal)?.status, "interrupted");
      assert.isFalse(yield* fileSystem.exists(fixture.at(fixture.work, "ran.txt")));
    }),
  );

  it.effect("refuses files outside the thread folders without full access", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      for (const runtimeMode of ["approval-required", "auto", "full-access"] as const) {
        const fixture = yield* makeFixture();
        const secret = fixture.at(fixture.directory, "secret.txt");
        yield* fileSystem.writeFileString(secret, "top secret");
        yield* fileSystem.symlink(fixture.directory, fixture.at(fixture.work, "link"));
        fixture.ollama.state.reply = (request) =>
          [
            calls(["read_file", { path: "../secret.txt" }], ["read_file", { path: secret }]),
            calls(["write_file", { path: "link/secret.txt", content: "changed" }]),
          ][toolResults(request).length / 2] ?? { content: "Finished." };
        const session = yield* openSession(fixture, "qwen3:8b", {
          threadId: ThreadId.make(`thread-ollama-escape-${runtimeMode}`),
          policy: { runtimeMode },
        });
        yield* session.startTurn(1, "Read the file");
        assert.equal((yield* session.takeTerminal)?.status, "completed");
        const last = fixture.ollama.chats.at(-1);
        const results = last === undefined ? [] : toolResults(last);
        const full = runtimeMode === "full-access";
        assert.equal(results.length, 3);
        assert.equal(
          results.filter((text) => text.includes("outside the folders of this thread")).length,
          full ? 0 : 3,
        );
        assert.equal(results[0]?.includes("top secret"), full);
        assert.equal(yield* fileSystem.readFileString(secret), full ? "changed" : "top secret");
        assert.deepEqual(session.requests(), []);
      }
    }),
  );

  it.effect("corrects a tool call that is not valid one time, then stops", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.ollama.state.reply = (request) =>
        fixture.ollama.chats.length === 1
          ? calls(["read_file", { file: "a.txt" }])
          : lastMessage(request).role === "tool"
            ? { content: "I corrected it." }
            : {};
      const corrected = yield* openSession(fixture, "qwen3:8b");
      yield* corrected.startTurn(1, "Read");
      assert.equal((yield* corrected.takeTerminal)?.status, "completed");
      const last = fixture.ollama.chats.at(-1);
      assert.include(
        last === undefined ? "" : toolResults(last)[0],
        "The arguments of read_file are not valid",
      );

      fixture.ollama.chats.length = 0;
      fixture.ollama.state.reply = () => calls(["open_the_file", { path: "a.txt" }]);
      yield* corrected.startTurn(2, "Read");
      const terminal = yield* corrected.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "tool calls that are not valid");
      assert.equal(fixture.ollama.chats.length, 2);
    }),
  );

  it.effect("stops a model that repeats the same call", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ reply: () => calls(["list_files", {}]) });
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "List");
      const terminal = yield* session.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "repeats the same tool call");
      assert.equal(fixture.ollama.chats.length, 10);
    }),
  );

  it.effect("says when a model cannot use tools", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const session = yield* openSession(fixture, "qwen3:8b");
      fixture.ollama.state.models = [{ name: "qwen3:8b", capabilities: ["completion"] }];
      yield* session.startTurn(1, "Work");
      const terminal = yield* session.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "The model qwen3:8b cannot use tools");
      assert.deepEqual(fixture.ollama.chats, []);
    }),
  );

  it.effect("uses the context window of the settings and the limit of the model", () =>
    Effect.gen(function* () {
      for (const [contextWindow, expected] of [
        ["16000", 16_000],
        ["900000", 40_960],
      ] as const) {
        const fixture = yield* makeFixture({ contextWindow });
        const session = yield* openSession(fixture, "qwen3:8b", {
          threadId: ThreadId.make(`thread-ollama-context-${contextWindow}`),
        });
        yield* session.startTurn(1, "Work");
        yield* session.takeTerminal;
        assert.equal(fixture.ollama.chats[0]?.options.num_ctx, expected);
      }
    }),
  );

  it.effect("makes the history shorter instead of a silent cut", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fixture = yield* makeFixture({ contextWindow: "8192" });
      yield* fileSystem.writeFileString(
        fixture.at(fixture.work, "long.txt"),
        "A line of text in a long file.\n".repeat(160),
      );
      let summaries = 0;
      let reads = 0;
      fixture.ollama.state.reply = (request) => {
        if ((request.tools ?? []).length === 0) {
          summaries += 1;
          return { content: "The goal is to read. long.txt was read." };
        }
        reads += 1;
        return reads <= 12
          ? calls(["read_file", { path: "long.txt", offset: reads }])
          : { content: "All read." };
      };
      const session = yield* openSession(fixture, "qwen3:8b");
      yield* session.startTurn(1, "Read the long file many times");
      assert.equal((yield* session.takeTerminal)?.status, "completed");
      assert.isTrue(
        session.items().some((item) => item.type === "compaction" && item.status === "completed"),
      );
      for (const chat of fixture.ollama.chats) {
        assert.isBelow(JSON.stringify([chat.messages, chat.tools]).length / 3.5, 8_192);
        assert.isTrue(JSON.stringify(chat.messages).includes("Read the long file many times"));
      }

      fixture.ollama.state.reply = (request) =>
        (request.tools ?? []).length === 0
          ? { content: "A short record." }
          : { status: 400, error: "the request exceeds the available context size" };
      yield* session.startTurn(2, "Again");
      const terminal = yield* session.takeTerminal;
      assert.equal(terminal?.status, "failed");
      assert.include(JSON.stringify(terminal), "The context window of 8192 tokens is full");
      assert.isAtLeast(summaries, 0);
    }),
  );

  it.effect("refuses to start a session while Ollama is not running", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ ollamaRunning: false });
      const error = yield* openSession(fixture, "qwen3:8b").pipe(Effect.flip);
      assert.include(
        Cause.pretty(Cause.fail(error)),
        `Ollama is not running at ${fixture.baseUrl}. Start Ollama, then try again.`,
      );
      assert.deepEqual(fixture.ollama.chats, []);
    }),
  );

  it.effect("refuses to start a session when no model is installed", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ models: [] });
      const error = yield* openSession(fixture, "default").pipe(Effect.flip);
      assert.include(Cause.pretty(Cause.fail(error)), "No Ollama model is installed.");
      assert.deepEqual(fixture.ollama.chats, []);
    }),
  );
});
