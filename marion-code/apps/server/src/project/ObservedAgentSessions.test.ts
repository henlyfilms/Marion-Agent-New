import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { observedSessionThreadId } from "../orchestration-v2/observedSessionThreads.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ObservedAgentSessions from "./ObservedAgentSessions.ts";
import * as ProjectService from "./ProjectService.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("project:observed-sessions");
const workspaceRoot = "/workspace/observed";
const sessionId = "4b1f3a52-7c1e-4d0f-9a43-2f5f8e7d6c10";
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("These tests never run the effect worker"),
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
        getByWorkspaceRoot: (root) =>
          Effect.succeed(
            root === workspaceRoot
              ? Option.some({
                  id: projectId,
                  title: "Observed",
                  workspaceRoot,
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
      ServerSettings.layerTest(),
      NodePath.layer,
    ),
  ),
  Layer.provideMerge(layerHarness),
);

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
      const records = yield* orchestrator.getThreadRecords(
        observedSessionThreadId("claudeAgent", botSession),
        ["providerThreads"],
      );
      assert.equal(records.thread.worktreePath, "/agents/claude-bot");
      assert.equal(records.providerThreads[0]?.nativeThreadRef?.nativeId, botSession);
    }),
  );
});
