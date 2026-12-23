import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  type MacStepResult,
  MessageId,
  NodeId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import type * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@marion-code/provider-core/server/ProviderContinuationRequests";
import { buildRuntimeInstructions } from "@marion-code/provider-core/server/runtimeInstructions";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { macStepsSetting } from "../orchestration-v2/macStepRequest.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MacSteps from "./MacSteps.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const threadId = ThreadId.make("thread:laptop");
const runId = RunId.make("run:laptop");
const rootNode = NodeId.make("node:laptop:root");

const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: laptop.environmentId,
  requestNamespace: "provider-session:laptop",
  thread: {
    threadId,
    providerSessionId: "provider-session:laptop",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  macSteps: true,
};
const ask = {
  command: "xcodebuild -scheme App\n",
  folder: "~/App",
  reason: "The build needs Xcode.",
  clientRequestId: "build",
};
const done: MacStepResult = {
  outcome: "finished",
  exitCode: 0,
  output: "BUILD SUCCEEDED",
  outputCut: false,
};

interface Laptop {
  readonly steps: MacSteps.MacSteps["Service"];
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly sink: EventSink.EventSinkV2["Service"];
}

const makeLaptop = Effect.gen(function* () {
  const database = Layer.succeedContext(yield* Layer.build(SqlitePersistence.layerMemory));
  const orchestrators = ProviderReplayHarness.layerWithRegistry(
    { name: "mac-steps" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ).pipe(
    Layer.provide(
      Layer.succeed(ProviderContinuationRequests.ProviderContinuationRequests, {
        offer: () => Effect.void,
        take: Effect.never,
      }),
    ),
  );
  /** A server that starts on what the last one left. */
  const start = Layer.build(
    Layer.fresh(
      MacSteps.layer.pipe(
        Layer.provideMerge(
          ThreadManagement.layer.pipe(
            Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
            Layer.provideMerge(Layer.merge(orchestrators, ServerSettings.layerTest())),
          ),
        ),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(laptop.environmentId),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ).pipe(
    Effect.map((context): Laptop => ({
      steps: Context.get(context, MacSteps.MacSteps),
      orchestrator: Context.get(context, Orchestrator.OrchestratorV2),
      sink: Context.get(context, EventSink.EventSinkV2),
    })),
  );
  const server = yield* start;
  yield* seedThread(server);
  return { ...server, start };
});

const seedThread = Effect.fnUntraced(function* (a: Laptop) {
  const now = yield* DateTime.now;
  const providerThreadId = ProviderThreadId.make("provider-thread:laptop");
  yield* a.orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make("command:create"),
    threadId,
    projectId: ProjectId.make("project:laptop"),
    title: "Laptop",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  const common = { threadId, providerInstanceId: instanceId, occurredAt: now };
  yield* a.sink.write({
    commandId: CommandId.make("command:seed"),
    events: [
      {
        ...common,
        id: EventId.make("event:seed-provider-thread"),
        type: "provider-thread.updated",
        driver,
        payload: {
          id: providerThreadId,
          driver,
          providerInstanceId: instanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: rootNode,
          nativeThreadRef: { driver, nativeId: "native:laptop", strength: "strong" },
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        ...common,
        id: EventId.make("event:seed-node"),
        type: "node.updated",
        runId,
        nodeId: rootNode,
        driver,
        payload: {
          id: rootNode,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: rootNode,
          kind: "root_turn",
          status: "running",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      },
      {
        ...common,
        id: EventId.make("event:seed-run"),
        type: "run.updated",
        runId,
        nodeId: rootNode,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message:seed-user"),
          rootNodeId: rootNode,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ],
  });
});

const readChat = (a: Laptop) => a.orchestrator.getThreadProjection(threadId);
const cardOf = Effect.fnUntraced(function* (a: Laptop) {
  const cards = (yield* readChat(a)).turnItems.flatMap((item) =>
    item.type === "mac_step" ? [item] : [],
  );
  assert.lengthOf(cards, 1);
  return cards[0]!;
});
const notices = (a: Laptop) =>
  Effect.map(readChat(a), ({ messages }) =>
    messages.flatMap(({ notification, text }) =>
      notification === undefined ? [] : [{ text, outcome: notification.outcome }],
    ),
  );
const setRunStatus = Effect.fnUntraced(function* (a: Laptop, status: OrchestrationV2Run["status"]) {
  const run = (yield* readChat(a)).runs.find(({ id }) => id === runId)!;
  const now = yield* DateTime.now;
  yield* a.sink.write({
    commandId: CommandId.make(`command:run:${status}`),
    events: [
      {
        id: EventId.make(`event:run:${status}`),
        type: "run.updated",
        threadId,
        runId,
        nodeId: rootNode,
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: { ...run, status, completedAt: now },
      },
    ],
  });
});
const answer = (
  a: Laptop,
  turnItemId: TurnItemId,
  value: Parameters<Laptop["steps"]["answer"]>[0]["answer"],
) => a.steps.answer({ threadId, turnItemId, answer: value });

it.effect("asks at once, keeps the request over a restart and tells the result once", () =>
  Effect.gen(function* () {
    const first = yield* makeLaptop;
    assert.equal((yield* first.steps.request(scope, ask)).status, "waiting");
    assert.equal((yield* first.steps.request(scope, ask)).status, "waiting");
    yield* setRunStatus(first, "completed");

    const a = yield* first.start;
    const card = yield* cardOf(a);
    assert.deepInclude(card, {
      stepStatus: "waiting",
      status: "waiting",
      command: ask.command,
      folder: ask.folder,
      reason: ask.reason,
      environmentId: laptop.environmentId,
    });
    yield* answer(a, card.id, { type: "confirm" });
    assert.equal((yield* cardOf(a)).stepStatus, "waiting");
    assert.deepEqual(yield* notices(a), []);

    yield* answer(a, card.id, { type: "ran", result: done });
    assert.deepInclude(yield* cardOf(a), { stepStatus: "ran", stepResult: done });
    const again = yield* answer(a, card.id, { type: "ran", result: done }).pipe(Effect.flip);
    assert.equal(again.reason, "closed");
    const told = yield* notices(a);
    assert.lengthOf(told, 1);
    assert.equal(told[0]!.outcome, "completed");
    assert.include(told[0]!.text, "exit code 0");
    assert.include(told[0]!.text, "BUILD SUCCEEDED");
    assert.include(told[0]!.text, ask.command);
  }).pipe(Effect.scoped),
);

it.effect("tells the agent when the owner does not allow it", () =>
  Effect.gen(function* () {
    const a = yield* makeLaptop;
    yield* a.steps.request(scope, ask);
    const { id } = yield* cardOf(a);
    yield* answer(a, id, { type: "declined" });
    assert.equal((yield* cardOf(a)).stepStatus, "declined");
    assert.deepEqual(
      (yield* notices(a)).map(({ outcome }) => outcome),
      ["cancelled"],
    );
    assert.equal((yield* answer(a, id, { type: "confirm" }).pipe(Effect.flip)).reason, "closed");
  }).pipe(Effect.scoped),
);

it.effect("tells the agent that an unknown result is unknown", () =>
  Effect.gen(function* () {
    const a = yield* makeLaptop;
    yield* a.steps.request(scope, ask);
    const { id } = yield* cardOf(a);
    yield* answer(a, id, {
      type: "ran",
      result: { outcome: "unknown", exitCode: null, output: "", outputCut: false },
    });
    const [told] = yield* notices(a);
    assert.equal(told!.outcome, "failed");
    assert.include(told!.text, "unknown result");
  }).pipe(Effect.scoped),
);

const closings: Record<
  string,
  (
    a: Laptop,
  ) => Effect.Effect<
    unknown,
    | EventSink.EventSinkWriteError
    | EventSink.EventSinkStreamError
    | Orchestrator.OrchestratorV2Error
  >
> = {
  "was rolled back": (a) => setRunStatus(a, "rolled_back"),
  "was deleted": (a) =>
    a.orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:delete"),
      threadId,
    }),
  "was archived": (a) =>
    Effect.andThen(
      setRunStatus(a, "completed"),
      a.orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive"),
        threadId,
      }),
    ),
  "is moving": (a) =>
    Effect.andThen(
      setRunStatus(a, "completed"),
      a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:depart"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "move",
          environmentId: EnvironmentId.make("mac"),
          label: "Mac",
          kind: "computer",
        },
      }),
    ),
};
it.effect.each(Object.keys(closings))("runs nothing for a chat that %s", (name) =>
  Effect.gen(function* () {
    const a = yield* makeLaptop;
    yield* a.steps.request(scope, ask);
    const { id } = yield* cardOf(a);
    yield* closings[name]!(a);
    for (const value of [{ type: "confirm" }, { type: "ran", result: done }] as const) {
      assert.equal((yield* answer(a, id, value).pipe(Effect.flip)).reason, "closed");
    }
  }).pipe(Effect.scoped),
);

it.effect("does not know a request of another chat or a chat that is not there", () =>
  Effect.gen(function* () {
    const a = yield* makeLaptop;
    for (const input of [
      { threadId, turnItemId: TurnItemId.make("other") },
      { threadId: ThreadId.make("other"), turnItemId: TurnItemId.make("other") },
    ]) {
      const refused = yield* a.steps
        .answer({ ...input, answer: { type: "confirm" } })
        .pipe(Effect.flip);
      assert.equal(refused.reason, "closed");
    }
  }).pipe(Effect.scoped),
);

it.effect("offers the tool only in a chat of a background service that asks the Mac", () =>
  Effect.gen(function* () {
    const setting = (environment: NodeJS.ProcessEnv, platform: NodeJS.Platform) =>
      macStepsSetting({ macSteps: "ask" }).pipe(
        Effect.provideService(HostProcess.Environment, environment),
        Effect.provideService(HostProcess.Platform, platform),
      );
    assert.equal(DEFAULT_SERVER_SETTINGS.macSteps, "ask");
    const service = { MARION_CODE_BACKGROUND_SERVICE: "true" };
    assert.equal(yield* setting(service, "linux"), "ask");
    assert.isUndefined(yield* setting(service, "darwin"));
    assert.isUndefined(yield* setting({}, "linux"));

    const offered = (given: McpInvocationContext.McpInvocationScope) =>
      Effect.sync(McpInvocationContext.hiddenUnlessMacSteps).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, given),
      );
    assert.isTrue(yield* offered(scope));
    const hidden = [
      { ...scope, macSteps: false },
      { ...scope, thread: { ...scope.thread!, subagent: true as const } },
      { ...scope, thread: undefined },
    ];
    const a = yield* makeLaptop;
    for (const given of hidden) {
      assert.isFalse(yield* offered(given));
      const refused = yield* a.steps.request(given, ask).pipe(Effect.flip);
      assert.equal(refused.code, "capability_denied");
    }
  }).pipe(Effect.scoped),
);

it("tells the agent about the Mac only where the setting applies", () => {
  const told = (macSteps?: "ask" | "without") =>
    buildRuntimeInstructions({ harness: "Codex", runtimePolicy: { cwd: "/work" }, macSteps });
  assert.include(told("ask"), "mac_step");
  assert.notInclude(told("without"), "mac_step");
  assert.include(told("without"), "Mac");
  assert.notInclude(told(), "Mac");
});
