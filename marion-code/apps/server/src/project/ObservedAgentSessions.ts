import {
  CommandId,
  EventId,
  MessageId,
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isRuntimeModeAbove,
  ProjectId,
  ProviderDriverKind,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type ThreadId,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import { observedSessionThreadId } from "../orchestration-v2/observedSessionThreads.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const isProjectionStoreThreadNotFoundError = Schema.is(
  ProjectionStore.ProjectionStoreThreadNotFoundError,
);

const OBSERVED_EVENT_PREFIX = "observed-session:v1";
const OBSERVED_THREAD_TAG = "Marion Agent";
const MAX_TRACKED_SESSIONS = 256;
const PENDING_EVENT_ID = EventId.make(`${OBSERVED_EVENT_PREFIX}:pending`);

export const ObservedSessionState = Schema.Literals(["running", "finished"]);
export type ObservedSessionState = typeof ObservedSessionState.Type;

export interface ObservedSessionInput {
  readonly source: AgentSessionScanner.ObservedSessionSource;
  readonly providerSessionId: string;
  readonly cwd: string;
  readonly title?: string | undefined;
  readonly state: ObservedSessionState;
}

export type ObservedSessionResult =
  | { readonly status: "pending" }
  | { readonly status: "owned-elsewhere" }
  | { readonly status: "dismissed" }
  | {
      readonly status: "observed";
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly created: boolean;
      readonly messageCount: number;
    };

export class ObservedSessionWriteError extends Schema.TaggedError<ObservedSessionWriteError>()(
  "ObservedSessionWriteError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The observed session could not be saved.";
  }
}

export class ObservedSessionProjectError extends Schema.TaggedError<ObservedSessionProjectError>()(
  "ObservedSessionProjectError",
  { cwd: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `No project could hold the session folder ${this.cwd}.`;
  }
}

export class ObservedAgentSessions extends Context.Service<
  ObservedAgentSessions,
  {
    readonly observe: (
      input: ObservedSessionInput,
    ) => Effect.Effect<
      ObservedSessionResult,
      ObservedSessionWriteError | ObservedSessionProjectError
    >;
  }
>()("marion-code/project/ObservedAgentSessions") {}

export const noticeText = (state: ObservedSessionState, omittedMessageCount: number): string => {
  const status =
    state === "running"
      ? "Marion Agent is running this session. New messages show here while it works."
      : "Marion Agent finished this session.";
  const omitted =
    omittedMessageCount > 0
      ? ` ${omittedMessageCount} earlier ${omittedMessageCount === 1 ? "message is" : "messages are"} not shown.`
      : "";
  return `${status}${omitted} This thread is read-only. Continue the session from Marion Agent.`;
};

export const observedMessageSlot = (index: number, omittedMessageCount: number): number =>
  index === 0 ? 0 : index + omittedMessageCount;

const messageSlotSuffix = (slot: number) => String(slot).padStart(6, "0");

const make = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const projects = yield* ProjectService.ProjectService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;
  const runtimeMode =
    ceiling !== undefined && isRuntimeModeAbove(DEFAULT_RUNTIME_MODE, ceiling)
      ? ceiling
      : DEFAULT_RUNTIME_MODE;
  const serial = yield* Semaphore.make(1);
  const tracked = new Map<
    ThreadId,
    { readonly version: string; readonly state: ObservedSessionState; readonly omitted: number }
  >();

  const remember = (
    threadId: ThreadId,
    entry: { readonly version: string; readonly state: ObservedSessionState; readonly omitted: number },
  ) => {
    tracked.delete(threadId);
    if (tracked.size >= MAX_TRACKED_SESSIONS) {
      const oldest = tracked.keys().next();
      if (oldest.done !== true) tracked.delete(oldest.value);
    }
    tracked.set(threadId, entry);
  };

  const writeEvents = (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
    unlessNativeThreadOwned?: OrchestrationV2ProviderThread,
  ) =>
    Effect.forEach(events, (event) =>
      Effect.map(idAllocator.allocate.event({ threadId: event.threadId }), (id) => ({
        ...event,
        id,
      })),
    ).pipe(
      Effect.flatMap((allocated) =>
        eventSink.write({
          events: allocated,
          ...(unlessNativeThreadOwned === undefined ? {} : { unlessNativeThreadOwned }),
        }),
      ),
      Effect.mapError((cause) => new ObservedSessionWriteError({ cause })),
    );

  const noticeEvent = (input: {
    readonly threadId: ThreadId;
    readonly at: DateTime.Utc;
    readonly state: ObservedSessionState;
    readonly omittedMessageCount: number;
  }): OrchestrationV2DomainEvent => {
    const id = TurnItemId.make(`${OBSERVED_EVENT_PREFIX}:notice:${input.threadId}`);
    return {
      id: PENDING_EVENT_ID,
      type: "turn-item.updated",
      threadId: input.threadId,
      occurredAt: input.at,
      payload: {
        id,
        threadId: input.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: input.at,
        completedAt: input.at,
        updatedAt: input.at,
        type: "system_notice",
        message: noticeText(input.state, input.omittedMessageCount),
      },
    };
  };

  const projectFor = Effect.fn("ObservedAgentSessions.projectFor")(function* (cwd: string) {
    const fail = (cause: unknown) => new ObservedSessionProjectError({ cwd, cause });
    const home = path.resolve(homeDir);
    let directory = path.resolve(cwd);
    while (directory !== home) {
      const found = yield* projects.getByWorkspaceRoot(directory).pipe(Effect.mapError(fail));
      if (Option.isSome(found)) return found.value;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`observed-session:project:${SecureRandom.uuidV4Unsafe()}`),
        projectId: ProjectId.make(SecureRandom.uuidV4Unsafe()),
        title: path.basename(cwd) || "project",
        workspaceRoot: path.resolve(cwd),
      })
      .pipe(Effect.mapError(fail));
    return bootstrapped.project;
  });

  const create = Effect.fn("ObservedAgentSessions.create")(function* (
    input: ObservedSessionInput,
    threadId: ThreadId,
    read: Extract<AgentSessionScanner.ObservedSessionRead, { readonly _tag: "Read" }>,
  ) {
    const project = yield* projectFor(input.cwd);
    const { thread } = read;
    const driver = ProviderDriverKind.make(thread.source);
    const model = thread.model ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL;
    const providerThreadId = idAllocator.derive.providerThread({
      driver,
      providerInstanceId: thread.providerInstanceId,
      nativeThreadId: thread.providerSessionId,
    });
    const createdAt = DateTime.makeUnsafe(thread.createdAt);
    const now = yield* DateTime.now;
    const title = (input.title?.trim() || thread.title.trim() || "Marion Agent session").slice(0, 200);
    const appThread: OrchestrationV2AppThread = {
      createdBy: "agent",
      creationSource: "server",
      id: threadId,
      projectId: project.id,
      title,
      providerInstanceId: thread.providerInstanceId,
      modelSelection: { instanceId: thread.providerInstanceId, model },
      runtimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      branch: null,
      worktreePath: null,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: providerThreadId,
      historyOrigin: "v1_import",
      tags: [OBSERVED_THREAD_TAG],
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const providerThread: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver,
      providerInstanceId: thread.providerInstanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: thread.providerSessionId, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: null,
      lastRunOrdinal: null,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [],
      createdAt,
      updatedAt: now,
    };
    const committed = yield* writeEvents(
      [
        {
          id: PENDING_EVENT_ID,
          type: "thread.created",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: createdAt,
          payload: appThread,
        },
        noticeEvent({
          threadId,
          at: createdAt,
          state: input.state,
          omittedMessageCount: thread.omittedMessageCount,
        }),
        ...thread.messages.flatMap((message, index) =>
          ImportedHistory.importedMessageEvents({
            prefix: OBSERVED_EVENT_PREFIX,
            threadId,
            index: observedMessageSlot(index, thread.omittedMessageCount),
            message,
          }),
        ),
        {
          id: PENDING_EVENT_ID,
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: providerThread,
        },
      ],
      providerThread,
    );
    if (committed.length === 0) return { status: "owned-elsewhere" } as const;
    remember(threadId, {
      version: read.version,
      state: input.state,
      omitted: thread.omittedMessageCount,
    });
    return {
      status: "observed",
      threadId,
      projectId: project.id,
      created: true,
      messageCount: thread.messages.length,
    } as const;
  });

  const refresh = Effect.fn("ObservedAgentSessions.refresh")(function* (
    input: ObservedSessionInput,
    threadId: ThreadId,
  ) {
    const known = tracked.get(threadId);
    const read = yield* scanner.readSession({
      source: input.source,
      providerSessionId: input.providerSessionId,
      cwd: input.cwd,
      knownVersion: known?.version,
    });
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const records = yield* orchestrator
          .getThreadRecords(threadId, ["messages"])
          .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
        const stored = new Map(records.messages.map((message) => [message.id, message]));
        const omitted = read._tag === "Read" ? read.thread.omittedMessageCount : (known?.omitted ?? 0);
        const changed =
          read._tag === "Read"
            ? read.thread.messages.flatMap((message, index) => {
                const slot = observedMessageSlot(index, omitted);
                const current = stored.get(MessageId.make(`${threadId}:${messageSlotSuffix(slot)}`));
                return current?.role === message.role && current.text === message.text
                  ? []
                  : ImportedHistory.importedMessageEvents({
                      prefix: OBSERVED_EVENT_PREFIX,
                      threadId,
                      index: slot,
                      message,
                    });
              })
            : [];
        const stateChanged = known?.state !== input.state;
        const now = yield* DateTime.now;
        const events: Array<OrchestrationV2DomainEvent> = [...changed];
        if (stateChanged) {
          events.unshift(
            noticeEvent({
              threadId,
              at: records.thread.createdAt,
              state: input.state,
              omittedMessageCount: omitted,
            }),
          );
        }
        if (changed.length > 0) {
          events.push({
            id: PENDING_EVENT_ID,
            type: "thread.metadata-updated",
            threadId,
            providerInstanceId: records.thread.providerInstanceId,
            occurredAt: now,
            payload: { ...records.thread, updatedAt: now },
          });
        }
        if (events.length > 0) yield* writeEvents(events);
        remember(threadId, {
          version: read._tag === "Read" ? read.version : (known?.version ?? ""),
          state: input.state,
          omitted,
        });
        const messageCount = read._tag === "Read" ? read.thread.messages.length : stored.size;
        return {
          status: "observed",
          threadId,
          projectId: records.thread.projectId,
          created: false,
          messageCount,
        } as const;
      }),
    );
  });

  const observe: ObservedAgentSessions["Service"]["observe"] = Effect.fn(
    "ObservedAgentSessions.observe",
  )(
    function* (input) {
      const threadId = observedSessionThreadId(input.source, input.providerSessionId);
      const existing = yield* orchestrator.getThreadRecords(threadId, []).pipe(
        Effect.map((records) => Option.some(records.thread.deletedAt === null)),
        Effect.catch((error) =>
          isProjectionStoreThreadNotFoundError(error.cause)
            ? Effect.succeed(Option.none<boolean>())
            : Effect.fail(new ObservedSessionWriteError({ cause: error })),
        ),
      );
      if (Option.isSome(existing)) {
        return existing.value ? yield* refresh(input, threadId) : ({ status: "dismissed" } as const);
      }
      const read = yield* scanner.readSession({
        source: input.source,
        providerSessionId: input.providerSessionId,
        cwd: input.cwd,
      });
      if (read._tag !== "Read") return { status: "pending" } as const;
      return yield* threadCommands.withLock(threadId, create(input, threadId, read));
    },
    serial.withPermits(1),
  );

  return ObservedAgentSessions.of({ observe });
});

export const layer = Layer.effect(ObservedAgentSessions, make);
