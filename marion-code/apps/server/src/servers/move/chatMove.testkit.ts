import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ChatAttachment,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as ProviderAdapter from "@marion-code/provider-core/server/ProviderAdapter";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as McpProviderSessions from "@marion-code/provider-core/server/McpProviderSessions";
import * as McpSessionRegistryTestkit from "../../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import type { ProviderInstance } from "@marion-code/provider-core/server/driver";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { layerNoTaskFolders } from "../../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as ChatMove from "./ChatMove.ts";
import type { ChatMoveManifest } from "./chatMovePackage.ts";
import { claudeProjectFolder } from "./chatMoveSessions.ts";

const claude = ProviderDriverKind.make("claudeAgent");
export const claudeInstance = ProviderInstanceId.make("claudeAgent");
export const model = { instanceId: claudeInstance, model: "claude-opus" } satisfies ModelSelection;

const adapter = {
  instanceId: claudeInstance,
  driver: claude,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("a move never starts a provider"),
} as unknown as ProviderAdapter.ProviderAdapterV2["Service"];

const instance = {
  instanceId: claudeInstance,
  driverKind: claude,
  continuationIdentity: { driverKind: claude, continuationKey: "claude:test" },
  displayName: "Claude",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter: adapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

/** The real disk, which also notes each file that a program waited for with `sync`. */
const layerPlatform = (synced: Set<string>) =>
  Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (fileSystem) => ({
        ...fileSystem,
        open: (file, options) =>
          Effect.map(fileSystem.open(file, options), (opened) =>
            Object.create(opened, {
              sync: {
                value: opened.sync.pipe(Effect.tap(() => Effect.sync(() => synced.add(file)))),
              },
            }),
          ),
      })),
    ).pipe(Layer.provide(NodeServices.layer)),
  );

const layerServer = (input: {
  readonly base: string;
  readonly home: string;
  readonly environmentId: string;
  readonly synced: Set<string>;
}) => {
  const environmentId = EnvironmentId.make(input.environmentId);
  const layerRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer));
  const layerGit = GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer));
  const layerEnrichment = ProjectEnrichmentService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed(null),
        }),
        Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
          invalidate: () => Effect.void,
          resolvePath: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  const layerProviders = Layer.merge(
    ModelManifest.layerTest,
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: (id) => Effect.succeed(id === claudeInstance ? instance : undefined),
      listInstances: Effect.succeed([instance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  );
  return ChatMove.layer.pipe(
    Layer.provideMerge(HandoffGit.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        RuntimeLayer.layer,
        RuntimeLayer.layerEventSink,
        ProjectionStore.layer,
        EffectOutbox.layer,
        ThreadCommandExecutor.layer,
        ManagedProjectFolders.layer,
      ),
    ),
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provide(McpSessionRegistryTestkit.layer),
    Layer.provide(McpProviderSessions.layer),
    Layer.provide(layerProviders),
    Layer.provide(
      Layer.mergeAll(
        layerEnrichment,
        WorkspacePaths.layer,
        CheckpointStore.layer.pipe(Layer.provide(layerRegistry)),
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({}),
        layerNoTaskFolders,
      ),
    ),
    Layer.provide(
      GitWorkflow.layer.pipe(
        Layer.provide(layerRegistry),
        Layer.provide(Layer.mock(GitManager.GitManager)({})),
      ),
    ),
    Layer.provideMerge(layerGit),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(environmentId),
        getDescriptor: Effect.succeed({ environmentId, label: input.environmentId } as never),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerConfig),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(input.base, input.base)),
    Layer.provideMerge(layerPlatform(input.synced)),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, input.home),
        Layer.succeed(HostProcess.Environment, {}),
      ),
    ),
  );
};

type ServerServices = Layer.Success<ReturnType<typeof layerServer>>;

/** One Marion Code server with its own database, settings, home folder and provider accounts. */
export const makeTestServer = Effect.fn("test.server")(function* (name: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: `mc-move-${name}-` }),
  );
  const base = path.join(root, "base");
  const home = path.join(root, "home");
  yield* fileSystem.makeDirectory(base);
  yield* fileSystem.makeDirectory(home);
  const outer = yield* Effect.scope;
  const synced = new Set<string>();
  const open = Effect.gen(function* () {
    const scope = yield* Scope.fork(outer);
    const context = yield* Layer.buildWithScope(
      Layer.fresh(layerServer({ base, home, environmentId: name, synced })),
      scope,
    );
    return { scope, context };
  });
  let running = yield* open;
  const run = <A, E>(effect: Effect.Effect<A, E, ServerServices | Scope.Scope>) =>
    Effect.suspend(() =>
      Effect.scoped(effect.pipe(Effect.provideContext(running.context as never))),
    ) as Effect.Effect<A, E>;
  return {
    name,
    root,
    home,
    synced,
    run,
    get move(): ChatMove.ChatMove["Service"] {
      return Context.get(running.context, ChatMove.ChatMove);
    },
    /** Ends the server the way a crash does and starts it again on the same database. */
    restart: Effect.gen(function* () {
      yield* Scope.close(running.scope, Exit.void);
      running = yield* open;
      yield* Context.get(running.context, ChatMove.ChatMove)
        .start()
        .pipe(Scope.provide(running.scope));
    }),
  };
});
export type TestServer = Effect.Success<ReturnType<typeof makeTestServer>>;

export const git = (cwd: string, args: ReadonlyArray<string>) =>
  ProcessRunner.ProcessRunner.pipe(
    Effect.flatMap((runner) =>
      runner.run({
        command: "git",
        args: ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      }),
    ),
    Effect.map((result) => result.stdout.trim()),
    Effect.provide(ProcessRunner.layer),
  );

export const addProject = (server: TestServer, id: string, workspaceRoot: string) =>
  server.run(
    Effect.flatMap(ProjectService.ProjectService, (projects) =>
      projects.create({
        commandId: CommandId.make(`create:${server.name}:${id}`),
        projectId: ProjectId.make(id),
        title: id,
        workspaceRoot,
      }),
    ),
  );

export const createThread = (
  server: TestServer,
  input: {
    readonly id: string;
    readonly projectId: string;
    readonly worktreePath?: string;
    readonly branch?: string;
  },
) =>
  server.run(
    Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
      threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create:${input.id}`),
        createdBy: "user",
        creationSource: "web",
        threadId: ThreadId.make(input.id),
        projectId: ProjectId.make(input.projectId),
        title: `Chat ${input.id}`,
        modelSelection: model,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: input.branch ?? null,
        worktreePath: input.worktreePath ?? null,
      }),
    ),
  );

/** Writes one finished exchange the way a provider run stores it. */
export const addExchange = (
  server: TestServer,
  input: {
    readonly thread: string;
    readonly ordinal: number;
    readonly nativeId: string;
    readonly cwd: string;
    readonly status?: "completed" | "running";
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly checkpointRef?: string;
  },
) =>
  server.run(
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const { thread, ordinal } = input;
      const threadId = ThreadId.make(thread);
      const key = `${thread}:${ordinal}`;
      const runId = RunId.make(`run:${key}`);
      const nodeId = NodeId.make(`node:${key}`);
      const providerSessionId = ProviderSessionId.make(`session:${thread}`);
      const providerThreadId = ProviderThreadId.make(`provider-thread:${thread}`);
      const scopeId = CheckpointScopeId.make(`scope:${key}`);
      const asked = MessageId.make(`message:${key}:user`);
      const answered = MessageId.make(`message:${key}:assistant`);
      const done = (input.status ?? "completed") === "completed";
      const at = { startedAt: now, completedAt: done ? now : null };
      const base = { threadId, runId, nodeId, occurredAt: now };
      const nativeThreadRef = { driver: claude, nativeId: input.nativeId, strength: "strong" };
      const message = (role: "user" | "assistant") =>
        ({
          ...base,
          id: EventId.make(`event:${key}:${role}`),
          type: "message.updated",
          payload: {
            id: role === "user" ? asked : answered,
            threadId,
            runId,
            nodeId,
            role,
            text: `${role} ${ordinal}`,
            attachments: role === "user" ? (input.attachments ?? []) : [],
            streaming: false,
            createdBy: role === "user" ? "user" : "agent",
            creationSource: role === "user" ? "web" : "provider",
            createdAt: now,
            updatedAt: now,
          },
        }) as const;
      const item = (position: number, fields: object) => ({
        ...base,
        id: EventId.make(`event:${key}:item:${position}`),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make(`item:${key}:${position}`),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10 + position,
          status: "completed",
          title: null,
          ...at,
          updatedAt: now,
          ...fields,
        },
      });
      const events = [
        {
          ...base,
          id: EventId.make(`event:${key}:session`),
          type: "provider-session.attached",
          driver: claude,
          providerInstanceId: claudeInstance,
          payload: {
            id: providerSessionId,
            driver: claude,
            providerInstanceId: claudeInstance,
            status: "ready",
            cwd: input.cwd,
            model: model.model,
            capabilities: CodexProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
        },
        {
          ...base,
          id: EventId.make(`event:${key}:provider-thread`),
          type: "provider-thread.updated",
          driver: claude,
          providerInstanceId: claudeInstance,
          payload: {
            id: providerThreadId,
            driver: claude,
            providerInstanceId: claudeInstance,
            providerSessionId,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: ordinal,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          ...base,
          id: EventId.make(`event:${key}:run`),
          type: "run.created",
          payload: {
            id: runId,
            threadId,
            ordinal,
            providerInstanceId: claudeInstance,
            modelSelection: model,
            providerThreadId,
            userMessageId: asked,
            rootNodeId: nodeId,
            activeAttemptId: null,
            status: input.status ?? "completed",
            requestedAt: now,
            ...at,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          ...base,
          id: EventId.make(`event:${key}:node`),
          type: "node.updated",
          payload: {
            id: nodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "root_turn",
            status: done ? "completed" : "running",
            countsForRun: true,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            ...at,
          },
        },
        message("user"),
        message("assistant"),
        item(1, {
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId: asked,
          inputIntent: "turn_start",
          text: `user ${ordinal}`,
          attachments: input.attachments ?? [],
        }),
        item(2, {
          type: "assistant_message",
          messageId: answered,
          text: `assistant ${ordinal}`,
          streaming: false,
        }),
        ...(input.checkpointRef === undefined
          ? []
          : [
              {
                ...base,
                id: EventId.make(`event:${key}:scope`),
                type: "checkpoint-scope.created",
                payload: {
                  id: scopeId,
                  threadId,
                  runId,
                  nodeId,
                  parentScopeId: null,
                  providerThreadId,
                  kind: "root_run",
                  ordinalWithinParent: 0,
                  advancesAppRunCount: true,
                  cwd: input.cwd,
                  createdAt: now,
                },
              },
              {
                ...base,
                id: EventId.make(`event:${key}:checkpoint`),
                type: "checkpoint.captured",
                payload: {
                  id: CheckpointId.make(`checkpoint:${key}`),
                  threadId,
                  scopeId,
                  runId,
                  nodeId,
                  parentCheckpointId: null,
                  ordinalWithinScope: ordinal,
                  appRunOrdinal: ordinal,
                  ref: CheckpointRef.make(input.checkpointRef),
                  status: "ready",
                  files: [],
                  capturedAt: now,
                },
              },
            ]),
      ];
      yield* sink.write({ events: events as never });
    }),
  );

export const readChat = (server: TestServer, thread: string) =>
  server.run(
    Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
      projections.getThreadProjection(ThreadId.make(thread)),
    ),
  );

/** Asks a computer to pack a chat until it is ready. */
export const packChat = Effect.fn("test.pack")(function* (
  server: TestServer,
  input: Parameters<ChatMove.ChatMove["Service"]["prepare"]>[0],
) {
  for (;;) {
    const manifest = yield* working(server, server.move.prepare(input));
    if (manifest !== null) return manifest;
  }
});

/** Does the queued work of the server, such as ending a provider session. */
export const working = <A, E>(server: TestServer, effect: Effect.Effect<A, E>) =>
  Effect.raceFirst(
    effect,
    server
      .run(Effect.flatMap(EffectWorker.OrchestrationEffectWorkerV2, (worker) => worker.drain()))
      .pipe(Effect.orDie, Effect.andThen(Effect.sleep("50 millis")), Effect.forever),
  );

export const CHAT = "chat-one";
export const NATIVE = "11111111-2222-4333-8444-555555555555";
export const STATE_REF = "refs/t3/orchestration-v2/checkpoints/chat-one/1";
export const threadId = ThreadId.make(CHAT);

export const files = Effect.all({ fileSystem: FileSystem.FileSystem, path: Path.Path });
export const live = <A, E>(
  name: string,
  body: Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
) => it.live(name, () => Effect.scoped(body).pipe(Effect.provide(NodeServices.layer)), 60_000);

export const makeRepository = Effect.fn(function* (server: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = path.join(server.root, "work", "demo");
  yield* fileSystem.makeDirectory(root, { recursive: true });
  yield* git(root, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(root, "a.txt"), "one\n");
  yield* git(root, ["add", "."]);
  yield* git(root, ["commit", "--quiet", "-m", "start"]);
  return root;
});

export const writeSession = Effect.fn(function* (server: TestServer, root: string, text: string) {
  const { fileSystem, path } = yield* files;
  const folder = path.join(server.home, ".claude", "projects", claudeProjectFolder(root)!);
  yield* fileSystem.makeDirectory(path.join(folder, NATIVE, "subagents"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(folder, `${NATIVE}.jsonl`), text);
  yield* fileSystem.writeFileString(path.join(folder, NATIVE, "subagents", "agent.jsonl"), "sub\n");
  return path.join(folder, `${NATIVE}.jsonl`);
});

export const makeGitChat = Effect.fn(function* (mac: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = yield* makeRepository(mac);
  yield* addProject(mac, "demo", root);
  yield* createThread(mac, { id: CHAT, projectId: "demo", branch: "main" });
  yield* git(root, ["update-ref", STATE_REF, "HEAD"]);
  yield* addExchange(mac, {
    thread: CHAT,
    ordinal: 1,
    nativeId: NATIVE,
    cwd: root,
    checkpointRef: STATE_REF,
  });
  const session = yield* writeSession(mac, root, "turn 1\n");
  yield* fileSystem.writeFileString(path.join(root, "a.txt"), "two\n");
  yield* fileSystem.writeFileString(path.join(root, "new.txt"), "new\n");
  yield* fileSystem.writeFileString(path.join(root, ".env"), "KEY=secret\n");
  yield* fileSystem.writeFileString(path.join(root, ".git", "info", "exclude"), "local.db\ndist\n");
  yield* fileSystem.writeFileString(path.join(root, "local.db"), "rows");
  yield* fileSystem.makeDirectory(path.join(root, "dist"));
  yield* fileSystem.writeFileString(path.join(root, "dist", "app.js"), "built");
  return { root, session };
});

export const makeFolderChat = Effect.fn(function* (server: TestServer) {
  const { fileSystem, path } = yield* files;
  const root = path.join(server.root, "notes");
  yield* fileSystem.makeDirectory(root);
  yield* fileSystem.writeFileString(path.join(root, "plan.md"), "v1");
  yield* addProject(server, "notes", root);
  yield* createThread(server, { id: CHAT, projectId: "notes" });
  yield* addExchange(server, { thread: CHAT, ordinal: 1, nativeId: NATIVE, cwd: root });
  const session = yield* writeSession(server, root, "turn 1\n");
  return { root, session };
});

export const label = (server: TestServer) => ({
  environmentId: EnvironmentId.make(server.name),
  label: server.name,
});

export const send = Effect.fn(function* (
  moveId: string,
  from: TestServer,
  to: TestServer,
  manifest: ChatMoveManifest,
) {
  yield* to.move.begin({ manifest });
  for (const part of manifest.parts) {
    yield* to.move.writePart(moveId, part.name, from.move.readPart(moveId, part.name));
  }
});

export const packFor = Effect.fn(function* (moveId: string, from: TestServer, to: TestServer) {
  const checked = yield* from.move.check({ threadId });
  assert.isNull(checked.blocked);
  const { history, project } = checked;
  const there = yield* to.move.describe({ threadId, history, project, projectId: null });
  return yield* packChat(from, { moveId, threadId, to: label(to), known: there.known });
});

/** Asks a computer to open a chat until it is done. */
export const commitOn = Effect.fn("test.commit")(function* (
  server: TestServer,
  input: Parameters<ChatMove.ChatMove["Service"]["commit"]>[0],
) {
  for (;;) {
    const arrival = yield* server.move.commit(input);
    if (arrival !== null) return arrival;
  }
});

export const move = Effect.fn(function* (moveId: string, from: TestServer, to: TestServer) {
  const manifest = yield* packFor(moveId, from, to);
  yield* send(moveId, from, to, manifest);
  yield* from.move.seal({ moveId });
  const arrival = yield* commitOn(to, {
    moveId,
    projectId: null,
    guarded: from.name !== "mac",
  });
  yield* from.move.finish({ moveId, arrival });
  return { manifest, arrival };
});

/** Puts a move back to an older state, the way a power loss undoes the last writes. */
export const setState = (server: TestServer, moveId: string, role: string, state: string) =>
  server.run(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql`UPDATE chat_moves SET state = ${state} WHERE move_id = ${moveId} AND role = ${role}`,
    ),
  );

export const handoffOf = (server: TestServer) =>
  readChat(server, CHAT).pipe(Effect.map(({ thread }) => thread.handoff?.state ?? null));
