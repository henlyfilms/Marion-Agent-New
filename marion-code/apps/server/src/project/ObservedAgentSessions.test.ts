import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@marion-code/contracts";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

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
  openSession: () => Effect.die("An observed session never opens a provider session"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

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
    "mirrors a running session into one read-only thread and keeps it in step with the transcript",
    () =>
      Effect.gen(function* () {
        const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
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
        reads.push({ _tag: "Unchanged" });
        yield* observed.observe({ ...input, state: "finished" });
        assert.equal(seenVersions.at(-1), "v3");

        const settled = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
        assert.deepStrictEqual(
          settled.messages.map((message) => message.text),
          ["Fix the login", "Reading the form", "Fixed the validation", "Tests pass"],
        );
        assert.equal(settled.runs.length, 0);

        const refused = yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("observed:send"),
            threadId,
            messageId: MessageId.make("observed:send"),
            text: "Also fix logout",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "OrchestratorObservedSessionReadOnlyError");
        const after = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
        assert.equal(after.messages.length, 4);
        assert.equal(after.runs.length, 0);
      }),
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
});
