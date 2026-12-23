import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ObservedSessionActivity,
  observedSessionThreadId,
} from "../orchestration-v2/observedSessionThreads.ts";
import { readLastWrites } from "../orchestration-v2/desktopReplyWaker.ts";
import * as ThreadHostLaunchOptions from "../orchestration-v2/ThreadHostLaunchOptions.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ObservedAgentSessions from "./ObservedAgentSessions.ts";
import * as ProjectService from "./ProjectService.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("project:observed-sessions");
const workspaceRoot = "/workspace/observed";
const sessionId = "4b1f3a52-7c1e-4d0f-9a43-2f5f8e7d6c10";
const copyId = "9d0c5a11-1111-4222-8333-2f5f8e7d6c10";
const copiedFrom: Array<string | null | undefined> = [];
let copyFails = false;
let nextCopyId = copyId;
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () =>
    copyFails
      ? Effect.die("The test provider does not start")
      : Effect.succeed({
          forkThread: (input: ProviderAdapter.ProviderAdapterV2ForkThreadInput) =>
            Effect.sync(() => {
              copiedFrom.push(input.sourceProviderThread.nativeThreadRef?.nativeId);
              return {
                ...input.sourceProviderThread,
                nativeThreadRef: {
                  driver: input.sourceProviderThread.driver,
                  nativeId: nextCopyId,
                  strength: "strong",
                },
              };
            }),
        } as never),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const noticeItemId = (threadId: ThreadId) =>
  TurnItemId.make(`observed-session:v1:notice:${threadId}`);

const send = (threadId: ThreadId, key: string, text: string) => ({
  type: "message.dispatch" as const,
  commandId: CommandId.make(`observed:${key}`),
  threadId,
  messageId: MessageId.make(`observed:${key}`),
  text,
  attachments: [],
  dispatchMode: { type: "start_immediately" as const },
  createdBy: "user" as const,
  creationSource: "web" as const,
});

const reads: Array<AgentSessionScanner.ObservedSessionRead> = [];
const seenVersions: Array<string | undefined> = [];

const transcript = (
  version: string,
  messages: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>,
  omittedMessageCount = 0,
): AgentSessionScanner.ObservedSessionRead => ({
  _tag: "Read",
  version,
  thread: {
    source: "claudeAgent",
    providerInstanceId: instanceId,
    providerSessionId: sessionId,
    title: "Transcript title",
    model: "claude-opus-5-5",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:05:00.000Z",
    messages: messages.map((message, index) => ({
      ...message,
      createdAt: `2026-12-13T10:0${Math.min(index, 9)}:00.000Z`,
    })),
    omittedMessageCount,
  },
  source: {
    provider: "claudeAgent",
    providerInstanceId: instanceId,
    providerSessionId: sessionId,
    filePath: `/home/.claude/projects/-workspace-observed/${sessionId}.jsonl`,
    size: 100,
    mtimeMs: 1,
    device: 1,
    inode: "1",
    birthtimeMs: 1,
  },
});

const extraProjects = new Map<string, ProjectId>();

const layerDatabase = SqlitePersistence.layerMemory;
const layerHarness = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "observed-agent-sessions" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const layerTest = ObservedAgentSessions.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.mock(AgentSessionScanner.AgentSessionScanner)({
        readSession: (input) =>
          Effect.sync(() => {
            seenVersions.push(input.knownVersion);
            return reads.shift() ?? { _tag: "Missing" };
          }),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) => Effect.succeedSome({ id, workspaceRoot } as never),
        getByWorkspaceRoot: (root) =>
          Effect.succeed(
            root === workspaceRoot || extraProjects.has(root)
              ? Option.some({
                  id: extraProjects.get(root) ?? projectId,
                  title: "Observed",
                  workspaceRoot: root,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-12-13T10:00:00.000Z",
                  updatedAt: "2026-12-13T10:00:00.000Z",
                  deletedAt: null,
                } as never)
              : Option.none(),
          ),
      }),
      IdAllocator.layer,
      TurnItemPositionStore.layer.pipe(Layer.provide(layerDatabase)),
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      ServerSettings.layerTest(),
      NodePath.layer,
      NodeServices.layer,
      GitVcsDriver.layer.pipe(
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "mc-observed-sessions-git-" }),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
      ThreadHostLaunchOptions.layer.pipe(
        Layer.provide(Layer.mock(ServerSecretStore.ServerSecretStore)({ directory: undefined })),
        Layer.provide(layerDatabase),
      ),
    ),
  ),
  Layer.provideMerge(layerHarness),
);

const readAs = (
  source: "claudeAgent" | "codex",
  providerSessionId: string,
  version: string,
  messages: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>,
): AgentSessionScanner.ObservedSessionRead => {
  const read = transcript(version, messages);
  if (read._tag !== "Read") return read;
  const providerInstanceId = ProviderInstanceId.make(source);
  return {
    ...read,
    thread: { ...read.thread, source, providerInstanceId, providerSessionId },
    source: { ...read.source, provider: source, providerInstanceId, providerSessionId },
  };
};

it.layer(layerTest)("ObservedAgentSessions", (it) => {
  it.effect(
    "mirrors a running session into one thread that takes messages when the host run is done",
    () =>
      Effect.gen(function* () {
        const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const threadId = observedSessionThreadId("claudeAgent", sessionId);
        const input = {
          source: "claudeAgent" as const,
          providerSessionId: sessionId,
          cwd: `${workspaceRoot}/packages/app`,
          title: "Builder: fix login",
          state: "running" as const,
        };

        assert.deepStrictEqual(yield* observed.observe(input), { status: "pending" });

        reads.push(
          transcript("v1", [
            { role: "user", text: "Fix the login" },
            { role: "assistant", text: "Reading the form" },
          ]),
        );
        const first = yield* observed.observe(input);
        assert.deepStrictEqual(first, {
          status: "observed",
          threadId,
          projectId,
          created: true,
          messageCount: 2,
        });
        const created = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        assert.equal(created.thread.title, "Builder: fix login");
        assert.equal(created.thread.projectId, projectId);
        assert.deepStrictEqual(created.thread.tags, ["Marion Agent"]);
        assert.deepStrictEqual(
          created.messages.map((message) => message.text),
          ["Fix the login", "Reading the form"],
        );

        reads.push(
          transcript("v2", [
            { role: "user", text: "Fix the login" },
            { role: "assistant", text: "Reading the form" },
            { role: "assistant", text: "Fixed the validation" },
          ]),
        );
        const second = yield* observed.observe(input);
        assert.equal(second.status === "observed" && second.created, false);
        assert.equal(seenVersions.at(-1), "v1");

        reads.push(
          transcript(
            "v3",
            [
              { role: "user", text: "Fix the login" },
              { role: "assistant", text: "Fixed the validation" },
              { role: "assistant", text: "Tests pass" },
            ],
            1,
          ),
        );
        yield* observed.observe(input);

        const runningNotice = yield* projections.getTurnItem({
          threadId,
          itemId: noticeItemId(threadId),
        });
        assert.equal(runningNotice?.type, "system_notice");
        assert.equal(
          runningNotice?.type === "system_notice" ? runningNotice.message : "",
          ObservedAgentSessions.noticeText("running", 1),
        );
        assert.notInclude(ObservedAgentSessions.noticeText("running", 1), "read-only");
        assert.notInclude(ObservedAgentSessions.noticeText("finished", 0), "read-only");

        const busy = yield* orchestrator
          .dispatch(send(threadId, "while-host-runs", "Also fix logout"))
          .pipe(Effect.flip);
        assert.equal(busy._tag, "OrchestratorObservedSessionBusyError");
        assert.equal((yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs.length, 0);

        reads.push({ _tag: "Unchanged" });
        yield* observed.observe({ ...input, state: "finished" });
        assert.equal(seenVersions.at(-1), "v3");

        const settled = yield* orchestrator.getThreadRecords(threadId, [
          "messages",
          "runs",
          "providerThreads",
        ]);
        assert.deepStrictEqual(
          settled.messages.map((message) => message.text),
          ["Fix the login", "Reading the form", "Fixed the validation", "Tests pass"],
        );
        assert.equal(settled.runs.length, 0);
        const boundProviderThread = settled.providerThreads.find(
          (candidate) => candidate.id === settled.thread.activeProviderThreadId,
        );
        assert.deepStrictEqual(boundProviderThread?.nativeThreadRef, {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: sessionId,
          strength: "strong",
        });

        yield* orchestrator.dispatch(send(threadId, "after-host-run", "Also fix logout"));
        const continued = yield* orchestrator.getThreadRecords(threadId, [
          "messages",
          "runs",
          "providerThreads",
        ]);
        assert.equal(continued.runs.length, 1);
        assert.equal(continued.runs[0]?.providerInstanceId, instanceId);
        assert.equal(
          continued.thread.activeProviderThreadId,
          settled.thread.activeProviderThreadId,
        );
        assert.deepStrictEqual(
          continued.providerThreads.find(
            (candidate) => candidate.id === continued.thread.activeProviderThreadId,
          )?.nativeThreadRef,
          boundProviderThread?.nativeThreadRef,
        );
        assert.deepStrictEqual(
          continued.messages.map((message) => message.text),
          [
            "Fix the login",
            "Reading the form",
            "Fixed the validation",
            "Tests pass",
            "Also fix logout",
          ],
        );

        reads.push(
          transcript(
            "v4",
            [
              { role: "user", text: "Fix the login" },
              { role: "assistant", text: "Tests pass" },
              { role: "user", text: "Also fix logout" },
              { role: "assistant", text: "Logout fixed" },
            ],
            2,
          ),
        );
        const afterTakeover = yield* observed.observe({ ...input, state: "finished" });
        assert.equal(afterTakeover.status === "observed" && afterTakeover.created, false);
        assert.equal(
          (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.length,
          5,
        );
      }),
  );

  it.effect("continues a desktop session in a copy and leaves the original alone", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("desktop-app:claudeAgent:copy-test:1");
      const input = {
        threadId,
        source: "claudeAgent" as const,
        providerSessionId: sessionId,
        appName: "Claude",
        cwd: workspaceRoot,
        title: "Fix the checkout",
        model: "claude-opus-5-5",
        messages: [
          { role: "user" as const, text: "Fix it", createdAt: "2026-12-13T10:00:00.000Z" },
          { role: "assistant" as const, text: "Done", createdAt: "2026-12-13T10:01:00.000Z" },
        ],
        earlier: true,
        native: true,
      };
      copiedFrom.length = 0;
      assert.deepStrictEqual(yield* observed.continueDesktop(input), {
        status: "ready",
        threadId,
        workspaceRoot,
        nativeSessionId: copyId,
        created: true,
        messageReceived: false,
      });
      assert.deepStrictEqual(copiedFrom, [sessionId]);

      yield* orchestrator.dispatch(send(threadId, "desktop-reply", "Now the tests"));
      const records = yield* orchestrator.getThreadRecords(threadId, [
        "messages",
        "runs",
        "providerThreads",
      ]);
      assert.equal(records.thread.title, "Fix the checkout");
      assert.equal(records.runs.length, 1);
      assert.deepStrictEqual(
        records.messages.map((message) => message.text),
        ["Fix it", "Done", "Now the tests"],
      );
      assert.deepStrictEqual(
        records.providerThreads.map((thread) => thread.nativeThreadRef?.nativeId),
        [copyId],
      );

      const sent = records.messages.find((message) => message.text === "Now the tests");
      assert.deepStrictEqual(yield* observed.continueDesktop({ ...input, messageId: sent?.id }), {
        status: "ready",
        threadId,
        workspaceRoot,
        nativeSessionId: copyId,
        created: false,
        messageReceived: true,
      });
      const next = yield* observed.continueDesktop({ ...input, messageId: "a-new-message" });
      assert.equal(next.status === "ready" && next.messageReceived, false);
      assert.equal(copiedFrom.length, 1);

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("desktop-reply:archive"),
        threadId,
      });
      assert.isNotNull((yield* orchestrator.getThreadRecords(threadId, [])).thread.archivedAt);
      assert.equal((yield* observed.continueDesktop(input)).status, "ready");
      assert.isNull((yield* orchestrator.getThreadRecords(threadId, [])).thread.archivedAt);
    }),
  );

  const opened = (
    native: string,
    extra: Partial<ObservedAgentSessions.OpenDesktopSessionInput>,
  ) => ({
    threadId: ThreadId.make(`desktop-session:claudeAgent:${native}`),
    source: "claudeAgent" as const,
    providerSessionId: native,
    appName: "Claude",
    origin: "desktop" as const,
    cwd: workspaceRoot,
    title: "Fix the checkout",
    model: "claude-opus-5-6",
    entries: [],
    earlier: false,
    ...extra,
  });
  const ready = <E, R>(
    answer: Effect.Effect<ObservedAgentSessions.OpenDesktopSessionResult, E, R>,
  ) =>
    answer.pipe(
      Effect.map((result) =>
        result.status === "ready" ? result : assert.fail("The session did not open"),
      ),
    );
  const said = (
    type: "user" | "assistant",
    id: string,
    text: string,
    createdAt: string,
    origin = "claude-desktop",
  ) =>
    type === "user"
      ? { type, id, text, images: 0, createdAt, origin }
      : { type, id, text, createdAt, origin };

  it.effect("opens a desktop session as the same chat and brings in what the app adds", () =>
    Effect.gen(function* () {
      const native = "11111111-7c1e-4d0f-9a43-2f5f8e7d6c10";
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      copiedFrom.length = 0;
      const before = [
        said("user", "u1", "Fix it", "2026-12-13T10:00:00.000Z"),
        {
          type: "steps" as const,
          id: "steps:t1",
          createdAt: "2026-12-13T10:00:30.000Z",
          origin: "claude-desktop",
          steps: [
            {
              id: "t1",
              kind: "command" as const,
              title: "Run the tests",
              detail: "bun test",
              output: "3 pass",
              state: "done" as const,
              added: null,
              removed: null,
            },
          ],
        },
        said("assistant", "a1", "Done", "2026-12-13T10:01:00.000Z"),
      ];
      const first = yield* ready(observed.openDesktop(opened(native, { entries: before })));
      const threadId = ThreadId.make(`desktop-session:claudeAgent:${native}`);
      assert.deepStrictEqual(first, {
        status: "ready",
        threadId,
        workspaceRoot,
        created: true,
        messageReceived: false,
        synced: true,
        hold: "free",
      });
      assert.deepStrictEqual(copiedFrom, []);
      const created = yield* orchestrator.getThreadRecords(threadId, [
        "messages",
        "providerThreads",
        "turnItems",
      ]);
      assert.deepStrictEqual(created.thread.tags, ["Desktop app"]);
      assert.equal(DateTime.formatIso(created.thread.updatedAt), "2026-12-13T10:01:00.000Z");
      assert.deepStrictEqual(created.thread.unsettledAt, created.thread.updatedAt);
      assert.deepStrictEqual(
        created.providerThreads.map((thread) => thread.nativeThreadRef?.nativeId),
        [native],
      );
      assert.deepStrictEqual(
        created.turnItems.map((item) => item.type),
        ["system_notice", "user_message", "command_execution", "assistant_message"],
      );

      const written = (yield* sink.latestSequence({ threadId })) ?? 0;
      yield* observed.openDesktop(opened(native, { entries: before }));
      assert.equal((yield* sink.latestSequence({ threadId })) ?? 0, written);

      yield* orchestrator.dispatch(send(threadId, "same-chat", "Now the tests"));
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
      const run = runs[0];
      if (run === undefined) return assert.fail("The reply made no run.");
      const sql = yield* SqlClient.SqlClient;
      const lastWrites = readLastWrites(sql, [native, "another-session"]);
      assert.equal((yield* lastWrites).size, 0);
      const at = (time: string) => DateTime.makeUnsafe(time);
      yield* sink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: at("2026-12-13T11:02:00.000Z"),
            payload: {
              ...run,
              status: "completed",
              startedAt: at("2026-12-13T11:00:00.000Z"),
              completedAt: at("2026-12-13T11:02:00.000Z"),
            },
          },
        ],
      });
      assert.deepStrictEqual(
        [...(yield* lastWrites)],
        [[native, Date.parse("2026-12-13T11:02:00.000Z")]],
      );
      const after = [
        ...before,
        said("user", "own-u", "Now the tests", "2026-12-13T11:00:01.000Z", "marion"),
        said("assistant", "own-a", "Tests added", "2026-12-13T11:01:00.000Z", "marion"),
        said("user", "u2", "Also the docs", "2026-12-13T12:00:00.000Z"),
        said("assistant", "a2", "Docs done", "2026-12-13T12:01:00.000Z"),
      ];
      const next = yield* ready(observed.openDesktop(opened(native, { entries: after })));
      assert.equal(next.created, false);
      assert.deepStrictEqual(
        (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.map(
          (message) => message.text,
        ),
        ["Fix it", "Done", "Now the tests", "Also the docs", "Docs done"],
      );
    }),
  );

  it.effect("opens a deleted desktop session again as a new thread of the same chat", () =>
    Effect.gen(function* () {
      const native = "22222222-7c1e-4d0f-9a43-2f5f8e7d6c10";
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const entries = [said("user", "u1", "Hello", "2026-12-13T10:00:00.000Z")];
      const first = yield* ready(observed.openDesktop(opened(native, { entries })));
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("desktop-open:archive"),
        threadId: first.threadId,
      });
      yield* observed.openDesktop(opened(native, { entries }));
      assert.isNotNull(
        (yield* orchestrator.getThreadRecords(first.threadId, [])).thread.archivedAt,
      );
      yield* observed.openDesktop(opened(native, { entries, messageId: "a-reply" }));
      assert.isNull((yield* orchestrator.getThreadRecords(first.threadId, [])).thread.archivedAt);

      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("desktop-open:delete"),
        threadId: first.threadId,
      });
      assert.deepStrictEqual(
        yield* observed.openDesktop(opened(native, { entries, follow: true })),
        { status: "gone" },
      );
      assert.deepStrictEqual(yield* observed.openDesktop(opened(native, { entries: [] })), {
        status: "gone",
      });
      const again = yield* ready(observed.openDesktop(opened(native, { entries })));
      assert.equal(again.threadId, `${first.threadId}:2`);
      assert.equal(again.created, true);
      const records = yield* orchestrator.getThreadRecords(again.threadId, [
        "messages",
        "providerThreads",
      ]);
      assert.deepStrictEqual(
        records.messages.map((message) => message.text),
        ["Hello"],
      );
      assert.equal(records.providerThreads[0]?.nativeThreadRef?.nativeId, native);
      assert.equal(
        (yield* ready(observed.openDesktop(opened(native, { entries })))).threadId,
        again.threadId,
      );
    }),
  );

  it.effect("keeps the copied session of a desktop thread when a subagent has its own thread", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("desktop-app:claudeAgent:subagent-test:1");
      const input = {
        threadId,
        source: "claudeAgent" as const,
        providerSessionId: sessionId,
        appName: "Claude",
        cwd: workspaceRoot,
        messages: [
          { role: "user" as const, text: "Fix it", createdAt: "2026-12-13T10:00:00.000Z" },
        ],
        earlier: false,
        native: true,
      };
      nextCopyId = "9d0c5a11-2222-4222-8333-2f5f8e7d6c10";
      const created = yield* observed.continueDesktop(input);
      assert.equal(created.status === "ready" ? created.nativeSessionId : null, nextCopyId);
      const stored = yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]);
      const copied = stored.providerThreads[0];
      if (copied === undefined) return assert.fail("The copied provider thread is missing");
      const at = DateTime.makeUnsafe("2026-12-13T09:00:00.000Z");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:subagent-provider-thread"),
            type: "provider-thread.updated",
            threadId,
            driver: copied.driver,
            providerInstanceId: instanceId,
            occurredAt: at,
            payload: {
              ...copied,
              id: ProviderThreadId.make("a-subagent-provider-thread"),
              ownerNodeId: NodeId.make("node:subagent"),
              nativeThreadRef: {
                driver: copied.driver,
                nativeId: "subagent-session",
                strength: "strong",
              },
              firstRunOrdinal: null,
              createdAt: at,
              updatedAt: at,
            },
          },
        ],
      });
      const records = yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]);
      assert.equal(records.providerThreads[0]?.nativeThreadRef?.nativeId, "subagent-session");
      const again = yield* observed.continueDesktop(input);
      assert.equal(again.status === "ready" ? again.nativeSessionId : null, nextCopyId);
    }),
  );

  it.effect("starts from the messages when the provider cannot copy a desktop session", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("desktop-app:claudeAgent:copy-test:2");
      copyFails = true;
      const result = yield* observed
        .continueDesktop({
          threadId,
          source: "claudeAgent",
          providerSessionId: sessionId,
          appName: "Claude",
          cwd: workspaceRoot,
          messages: [{ role: "user", text: "Fix it", createdAt: "2026-12-13T10:00:00.000Z" }],
          earlier: false,
          native: true,
        })
        .pipe(Effect.ensuring(Effect.sync(() => (copyFails = false))));
      assert.equal(result.status === "ready" && result.nativeSessionId, null);
      const records = yield* orchestrator.getThreadRecords(threadId, [
        "messages",
        "providerThreads",
      ]);
      assert.deepStrictEqual(
        records.messages.map((message) => message.text),
        ["Fix it"],
      );
      assert.equal(records.providerThreads[0]?.nativeThreadRef, null);
    }),
  );

  it.effect("takes a message again when the host stops reporting a run", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const staleSession = "0d6f7a10-52c4-4a6b-9a8e-1c2d3e4f5a6b";
      const threadId = observedSessionThreadId("claudeAgent", staleSession);
      const first = transcript("stale-v1", [
        { role: "user", text: "Start" },
        { role: "assistant", text: "Working" },
      ]);
      if (first._tag !== "Read") return;
      reads.push({
        ...first,
        thread: { ...first.thread, providerSessionId: staleSession },
        source: { ...first.source, providerSessionId: staleSession },
      });
      const created = yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: staleSession,
        cwd: workspaceRoot,
        state: "running",
      });
      assert.equal(created.status, "observed");

      const busy = yield* orchestrator
        .dispatch(send(threadId, "stale-busy", "Go on"))
        .pipe(Effect.flip);
      assert.equal(busy._tag, "OrchestratorObservedSessionBusyError");

      yield* TestClock.adjust("31 seconds");
      yield* orchestrator.dispatch(send(threadId, "stale-free", "Go on"));
      assert.equal((yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs.length, 1);
    }),
  );

  it.effect("removes the read-only notice from threads an older build made", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const sink = yield* EventSink.EventSinkV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const legacySession = "7e1c9b3a-2f4d-4b6e-8a1c-3d5e7f9a1b2c";
      const threadId = observedSessionThreadId("claudeAgent", legacySession);
      const first = transcript("legacy-v1", [
        { role: "user", text: "Old" },
        { role: "assistant", text: "Done" },
      ]);
      if (first._tag !== "Read") return;
      reads.push({
        ...first,
        thread: { ...first.thread, providerSessionId: legacySession },
        source: { ...first.source, providerSessionId: legacySession },
      });
      yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: legacySession,
        cwd: workspaceRoot,
        state: "finished",
      });
      const current = yield* projections.getTurnItem({ threadId, itemId: noticeItemId(threadId) });
      if (current === null || current.type !== "system_notice") {
        return assert.fail("The observed thread has no notice.");
      }
      const legacyMessage =
        "Marion Agent finished this session. This thread is read-only. Continue the session from Marion Agent.";
      yield* sink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            occurredAt: current.updatedAt,
            payload: { ...current, message: legacyMessage },
          },
        ],
      });

      yield* Layer.build(Layer.fresh(ObservedAgentSessions.layer));
      let message = legacyMessage;
      for (let attempt = 0; attempt < 500 && message === legacyMessage; attempt += 1) {
        yield* Effect.yieldNow;
        const item = yield* projections.getTurnItem({ threadId, itemId: noticeItemId(threadId) });
        message = item?.type === "system_notice" ? item.message : message;
      }
      assert.equal(message, "Marion Agent finished this session. You can continue it here.");
      assert.equal(ObservedAgentSessions.withoutReadOnlyNotice(message), null);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a session alone when another thread already owns it", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const sink = yield* EventSink.EventSinkV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const otherSession = "9c2d1e44-1b7a-4c3e-8d5f-6a7b8c9d0e1f";
      const ownerId = ThreadId.make("thread:owner");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = DateTime.makeUnsafe("2026-12-13T09:00:00.000Z");
      yield* sink.write({
        events: [
          {
            id: EventId.make("owner:created"),
            type: "thread.created",
            threadId: ownerId,
            occurredAt: now,
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: ownerId,
              projectId,
              title: "Owner",
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model: "claude-opus-5-5" },
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ownerId },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
            },
          },
          {
            id: EventId.make("owner:provider"),
            type: "provider-thread.updated",
            threadId: ownerId,
            occurredAt: now,
            payload: {
              id: ids.derive.providerThread({
                driver,
                providerInstanceId: instanceId,
                nativeThreadId: otherSession,
              }),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: ownerId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: otherSession, strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const owned = transcript("owned", [
        { role: "user", text: "Owned" },
        { role: "assistant", text: "Elsewhere" },
      ]);
      if (owned._tag !== "Read") return;
      reads.push({
        ...owned,
        thread: { ...owned.thread, providerSessionId: otherSession },
        source: { ...owned.source, providerSessionId: otherSession },
      });
      const result = yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: otherSession,
        cwd: workspaceRoot,
        state: "running",
      });
      assert.deepStrictEqual(result, { status: "owned-elsewhere" });
      assert.isNull(
        yield* projections.getThreadShell(observedSessionThreadId("claudeAgent", otherSession)),
      );
    }),
  );

  it.effect("stores the host transcript of a session the scanner cannot read", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const acpSession = "agy-session-1";
      const threadId = observedSessionThreadId("antigravity", acpSession);
      const base = {
        source: "antigravity" as const,
        providerSessionId: acpSession,
        cwd: "/agents/builder-bot",
        projectRoot: workspaceRoot,
        model: "gemini-4-neon",
        state: "running" as const,
      };
      assert.deepStrictEqual(yield* observed.observe(base), { status: "pending" });
      const first = yield* observed.observe({
        ...base,
        messages: [
          { role: "user", text: "Fix the header", createdAt: "2026-12-13T11:00:00.000Z" },
          {
            role: "assistant",
            text: "Edited src/header.ts",
            createdAt: "2026-12-13T11:01:00.000Z",
          },
        ],
      });
      assert.deepInclude(first, { status: "observed", threadId, projectId, created: true });
      const records = yield* orchestrator.getThreadRecords(threadId, [
        "messages",
        "providerThreads",
      ]);
      assert.equal(records.thread.title, "Fix the header");
      assert.isNull(records.thread.worktreePath);
      assert.equal(records.thread.modelSelection.model, "gemini-4-neon");
      assert.isNull(records.providerThreads[0]?.nativeThreadRef);
      const finished = yield* observed.observe({
        ...base,
        state: "finished",
        messages: [
          { role: "user", text: "Fix the header", createdAt: "2026-12-13T11:00:00.000Z" },
          {
            role: "assistant",
            text: "Edited src/header.ts",
            createdAt: "2026-12-13T11:01:00.000Z",
          },
          { role: "assistant", text: "Done", createdAt: "2026-12-13T11:02:00.000Z" },
        ],
      });
      assert.deepInclude(finished, { status: "observed", created: false, messageCount: 3 });
      const settled = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepStrictEqual(
        settled.messages.map((message) => message.text),
        ["Fix the header", "Edited src/header.ts", "Done"],
      );
    }),
  );

  it.effect("waits when the transcript of a session exists but cannot be read", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const providerSessionId = "019b2c4d-7777-7a8b-9c0d-1e2f3a4b5c6d";
      const threadId = observedSessionThreadId("codex", providerSessionId);
      const input = {
        source: "codex" as const,
        providerSessionId,
        cwd: workspaceRoot,
        state: "running" as const,
        messages: [
          { role: "user" as const, text: "Fix the menu", createdAt: "2026-12-13T10:00:00.000Z" },
          {
            role: "assistant" as const,
            text: "command: rg menu",
            createdAt: "2026-12-13T10:01:00.000Z",
          },
        ],
      };
      const texts = Effect.map(orchestrator.getThreadRecords(threadId, ["messages"]), (records) =>
        records.messages.map((message) => message.text),
      );
      const native = [
        { role: "user" as const, text: "Fix the menu" },
        { role: "assistant" as const, text: "The menu opens again" },
      ];

      for (const state of ["running", "finished"] as const) {
        reads.push({ _tag: "Unreadable" });
        assert.deepStrictEqual(yield* observed.observe({ ...input, state }), { status: "pending" });
      }

      reads.push(readAs("codex", providerSessionId, "c1", native));
      assert.deepInclude(yield* observed.observe(input), { status: "observed", created: true });
      const { providerThreads } = yield* orchestrator.getThreadRecords(threadId, [
        "providerThreads",
      ]);
      assert.equal(providerThreads[0]?.nativeThreadRef?.nativeId, providerSessionId);

      reads.push({ _tag: "Unreadable" });
      assert.deepStrictEqual(yield* observed.observe({ ...input, state: "finished" }), {
        status: "pending",
      });
      assert.equal(seenVersions.at(-1), "c1");
      assert.deepStrictEqual(yield* texts, ["Fix the menu", "The menu opens again"]);

      reads.push(
        readAs("codex", providerSessionId, "c2", [...native, { role: "assistant", text: "Done" }]),
      );
      assert.deepInclude(yield* observed.observe({ ...input, state: "finished" }), {
        status: "observed",
        created: false,
        messageCount: 3,
      });
      assert.equal(seenVersions.at(-1), "c1");
      assert.deepStrictEqual(yield* texts, ["Fix the menu", "The menu opens again", "Done"]);
    }),
  );

  it.effect("resumes a Claude session from its own folder under the repository project", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const botSession = "7a2c9e14-3b5d-4f60-8c71-9d0e1f2a3b4c";
      const read = transcript("bot-v1", [
        { role: "user", text: "Change the footer" },
        { role: "assistant", text: "Changed" },
      ]);
      if (read._tag !== "Read") return;
      reads.push({
        ...read,
        thread: { ...read.thread, providerSessionId: botSession },
        source: { ...read.source, providerSessionId: botSession },
      });
      const result = yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: botSession,
        cwd: "/agents/claude-bot",
        projectRoot: workspaceRoot,
        state: "finished",
      });
      assert.deepInclude(result, { status: "observed", projectId });
      const threadId = observedSessionThreadId("claudeAgent", botSession);
      const records = yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]);
      assert.isNull(records.thread.worktreePath);
      assert.equal(records.providerThreads[0]?.nativeThreadRef?.nativeId, botSession);
      const hostOptions = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      assert.deepStrictEqual(yield* hostOptions.get(threadId), {
        additionalDirectories: [workspaceRoot],
        sessionDirectory: "/agents/claude-bot",
      });
    }),
  );

  it.effect("binds a scanned Codex session natively so Marion Code resumes it", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const hostOptions = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const codexSession = "019b2c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d";
      reads.push(
        readAs("codex", codexSession, "codex-v1", [
          { role: "user", text: "Rename the button" },
          { role: "assistant", text: "Renamed" },
        ]),
      );
      const input = {
        source: "codex" as const,
        providerSessionId: codexSession,
        cwd: workspaceRoot,
        state: "finished" as const,
      };
      assert.deepInclude(yield* observed.observe(input), { status: "observed", created: true });
      const threadId = observedSessionThreadId("codex", codexSession);
      const records = yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]);
      assert.deepStrictEqual(records.providerThreads[0]?.nativeThreadRef, {
        driver: ProviderDriverKind.make("codex"),
        nativeId: codexSession,
        strength: "strong",
      });
      assert.isNull(records.thread.worktreePath);
      assert.isUndefined(yield* hostOptions.get(threadId));
    }),
  );

  it.effect("keeps a host transcript out of a Codex session another thread owns", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const sink = yield* EventSink.EventSinkV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const hostOptions = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const ownedSession = "019b2c4d-0000-7a8b-9c0d-1e2f3a4b5c6d";
      const ownerId = ThreadId.make("thread:codex-owner");
      const driver = ProviderDriverKind.make("codex");
      const codexInstance = ProviderInstanceId.make("codex");
      const now = DateTime.makeUnsafe("2026-12-13T09:00:00.000Z");
      yield* sink.write({
        events: [
          {
            id: EventId.make("codex-owner:created"),
            type: "thread.created",
            threadId: ownerId,
            occurredAt: now,
            payload: {
              createdBy: "user",
              creationSource: "web",
              id: ownerId,
              projectId,
              title: "Codex owner",
              providerInstanceId: codexInstance,
              modelSelection: { instanceId: codexInstance, model: "gpt-5.5" },
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ownerId },
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
            },
          },
          {
            id: EventId.make("codex-owner:provider"),
            type: "provider-thread.updated",
            threadId: ownerId,
            occurredAt: now,
            payload: {
              id: ids.derive.providerThread({
                driver,
                providerInstanceId: codexInstance,
                nativeThreadId: ownedSession,
              }),
              driver,
              providerInstanceId: codexInstance,
              providerSessionId: null,
              appThreadId: ownerId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: ownedSession, strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const threadId = observedSessionThreadId("codex", ownedSession);
      const result = yield* observed.observe({
        source: "codex",
        providerSessionId: ownedSession,
        cwd: "/agents/codex-bot",
        projectRoot: workspaceRoot,
        messages: [
          { role: "user", text: "Bot prompt", createdAt: "2026-12-13T11:00:00.000Z" },
          { role: "assistant", text: "Bot answer", createdAt: "2026-12-13T11:01:00.000Z" },
        ],
        state: "finished",
      });
      assert.deepStrictEqual(result, { status: "owned-elsewhere" });
      assert.isNull(yield* projections.getThreadShell(threadId));
      assert.isUndefined(yield* hostOptions.get(threadId));
    }),
  );

  it.effect("uses a session folder as the worktree only when Git lists it as one", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const hostOptions = yield* ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-observed-worktree-" }),
      );
      const repository = `${root}/repo`;
      const worktree = `${root}/feature`;
      const run = (cwd: string, args: ReadonlyArray<string>) =>
        git.execute({ operation: "ObservedAgentSessionsTest.git", cwd, args, timeoutMs: 20_000 });
      yield* fileSystem.makeDirectory(repository);
      yield* run(repository, ["init", "--initial-branch=main"]);
      yield* run(repository, [
        "-c",
        "user.email=test@test.com",
        "-c",
        "user.name=Test",
        "commit",
        "--allow-empty",
        "-m",
        "Base",
      ]);
      yield* run(repository, ["worktree", "add", "-b", "feature", worktree, "main"]);
      const repositoryProjectId = ProjectId.make("project:observed-git");
      extraProjects.set(repository, repositoryProjectId);

      const linkedSession = "5d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6";
      reads.push(
        readAs("claudeAgent", linkedSession, "linked-v1", [
          { role: "user", text: "Work in the worktree" },
          { role: "assistant", text: "Done" },
        ]),
      );
      yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: linkedSession,
        cwd: worktree,
        projectRoot: repository,
        state: "finished",
      });
      const linkedId = observedSessionThreadId("claudeAgent", linkedSession);
      const linked = yield* orchestrator.getThreadRecords(linkedId, []);
      assert.equal(linked.thread.projectId, repositoryProjectId);
      assert.equal(linked.thread.worktreePath, worktree);
      assert.deepStrictEqual(yield* hostOptions.get(linkedId), {
        additionalDirectories: [repository],
      });

      const plainSession = "6e2f3a4b-5c6d-4e7f-8091-a2b3c4d5e6f7";
      const plainFolder = `${root}/bot-folder`;
      yield* fileSystem.makeDirectory(plainFolder);
      reads.push(
        readAs("claudeAgent", plainSession, "plain-v1", [
          { role: "user", text: "Work in the bot folder" },
          { role: "assistant", text: "Done" },
        ]),
      );
      yield* observed.observe({
        source: "claudeAgent",
        providerSessionId: plainSession,
        cwd: plainFolder,
        projectRoot: repository,
        state: "finished",
      });
      const plainId = observedSessionThreadId("claudeAgent", plainSession);
      assert.isNull((yield* orchestrator.getThreadRecords(plainId, [])).thread.worktreePath);
      assert.deepStrictEqual(yield* hostOptions.get(plainId), {
        additionalDirectories: [repository],
        sessionDirectory: plainFolder,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("ignores a late running report after the user continued the thread here", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const activity = yield* ObservedSessionActivity;
      const lateSession = "8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d";
      const threadId = observedSessionThreadId("claudeAgent", lateSession);
      reads.push(
        readAs("claudeAgent", lateSession, "late-v1", [
          { role: "user", text: "Start" },
          { role: "assistant", text: "Finished" },
        ]),
      );
      const input = {
        source: "claudeAgent" as const,
        providerSessionId: lateSession,
        cwd: workspaceRoot,
        state: "finished" as const,
      };
      yield* observed.observe(input);
      yield* orchestrator.dispatch(send(threadId, "late-continue", "Go on"));
      reads.push({ _tag: "Unchanged" });
      yield* observed.observe({ ...input, state: "running" });
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      assert.isFalse(activity.hostRunning(threadId, now));
    }),
  );

  it.effect("answers continued for a new host turn after the user continued the thread here", () =>
    Effect.gen(function* () {
      const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const activity = yield* ObservedSessionActivity;
      const session = "9b0c1d2e-3f4a-4b5c-8d6e-7f8a9b0c1d2e";
      const threadId = observedSessionThreadId("claudeAgent", session);
      reads.push(
        readAs("claudeAgent", session, "next-v1", [
          { role: "user", text: "Start" },
          { role: "assistant", text: "Finished" },
        ]),
      );
      const input = {
        source: "claudeAgent" as const,
        providerSessionId: session,
        cwd: workspaceRoot,
        state: "finished" as const,
        turnStartedAt: DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { minutes: 1 })),
      };
      yield* observed.observe(input);
      yield* orchestrator.dispatch(send(threadId, "next-continue", "Go on"));
      const before = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      reads.push({ _tag: "Unchanged" });
      const heldTurn = yield* observed.observe({ ...input, state: "running" });
      assert.equal(heldTurn.status, "observed");
      const later = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }));
      reads.push({ _tag: "Unchanged" });
      const result = yield* observed.observe({ ...input, state: "running", turnStartedAt: later });
      assert.deepEqual(result, { status: "continued", threadId });
      const after = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        after.messages.map((message) => message.text),
        before.messages.map((message) => message.text),
      );
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      assert.isFalse(activity.hostRunning(threadId, now));
    }),
  );
});
