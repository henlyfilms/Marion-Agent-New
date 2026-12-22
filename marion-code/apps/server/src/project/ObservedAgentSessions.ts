import {
  CommandId,
  EventId,
  MessageId,
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  isRuntimeModeAbove,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type Project,
  type ThreadId,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import { isSameOrInsideProjectPath } from "@marion-code/shared/path";
import { resolveProjectSettings } from "@marion-code/shared/projectSettings";
import * as IdAllocator from "@marion-code/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as WorktreeLifecycle from "../git/worktreeLifecycle.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import {
  isObservedSessionThread,
  ObservedSessionActivity,
  observedSessionThreadId,
} from "../orchestration-v2/observedSessionThreads.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadHostLaunchOptions from "../orchestration-v2/ThreadHostLaunchOptions.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const isProjectionStoreThreadNotFoundError = Schema.is(
  ProjectionStore.ProjectionStoreThreadNotFoundError,
);

const OBSERVED_EVENT_PREFIX = "observed-session:v1";
const OBSERVED_THREAD_TAG = "Marion Agent";
const MAX_TRACKED_SESSIONS = 256;
const DESKTOP_COPY_TIMEOUT = "45 seconds";
const PENDING_EVENT_ID = EventId.make(`${OBSERVED_EVENT_PREFIX}:pending`);

export const ObservedSessionState = Schema.Literals(["running", "finished"]);
export type ObservedSessionState = typeof ObservedSessionState.Type;

export const ObservedSessionProvider = Schema.Literals([
  "claudeAgent",
  "codex",
  "antigravity",
  "opencode",
  "ollama",
]);
export type ObservedSessionProvider = typeof ObservedSessionProvider.Type;

export const OBSERVED_HOST_MESSAGE_LIMIT = 400;
export const OBSERVED_HOST_TEXT_LIMIT = 20_000;

export interface ObservedHostMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface ObservedSessionInput {
  readonly source: ObservedSessionProvider;
  readonly providerSessionId: string;
  readonly cwd: string;
  readonly projectRoot?: string | undefined;
  readonly model?: string | undefined;
  readonly modelOptions?:
    | ReadonlyArray<{ readonly id: string; readonly value: string }>
    | undefined;
  readonly messages?: ReadonlyArray<ObservedHostMessage> | undefined;
  readonly title?: string | undefined;
  readonly state: ObservedSessionState;
  readonly turnStartedAt?: string | undefined;
}

type SessionThreadInput = Pick<
  ObservedSessionInput,
  "source" | "cwd" | "projectRoot" | "modelOptions" | "title"
>;

export interface DesktopSessionInput extends SessionThreadInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly appName: string;
  readonly model?: string | undefined;
  readonly messages: ReadonlyArray<ObservedHostMessage>;
  readonly earlier: boolean;
  readonly native: boolean;
  /** The message that the host sends after this call. */
  readonly messageId?: string | undefined;
}

export type DesktopSessionResult =
  | { readonly status: "deleted" }
  | { readonly status: "owned-elsewhere" }
  | {
      readonly status: "ready";
      readonly threadId: ThreadId;
      readonly workspaceRoot: string;
      readonly nativeSessionId: string | null;
      readonly created: boolean;
      /** The thread already has the message, so the host must not send it again. */
      readonly messageReceived: boolean;
    };

interface ThreadPresentation {
  readonly createdBy: "agent" | "user";
  readonly tags: ReadonlyArray<string>;
  readonly notice: string;
  readonly noticeLevel?: "info";
}

interface ObservedTranscript {
  readonly version: string;
  readonly native: boolean;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: string;
  readonly title: string;
  readonly model: string | null;
  readonly createdAt: string;
  readonly messages: ReadonlyArray<ObservedHostMessage>;
  readonly omittedMessageCount: number;
}

type ObservedTranscriptRead =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Unreadable" }
  | { readonly _tag: "Unchanged" }
  | { readonly _tag: "Read"; readonly transcript: ObservedTranscript };

const isScannedSource = (
  source: ObservedSessionProvider,
): source is AgentSessionScanner.ObservedSessionSource =>
  source === "claudeAgent" || source === "codex";

const textDigest = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

const startedAfterOwnerRuns = (
  input: ObservedSessionInput,
  runs: ReadonlyArray<{ readonly requestedAt: DateTime.Utc }>,
): boolean => {
  if (input.turnStartedAt === undefined) return false;
  const turnStartedAt = Date.parse(input.turnStartedAt);
  if (Number.isNaN(turnStartedAt)) return false;
  const firstOwnerRun = Math.min(...runs.map((run) => DateTime.toEpochMillis(run.requestedAt)));
  return turnStartedAt >= firstOwnerRun;
};

const firstOwnProviderThread = (
  threadId: ThreadId,
  providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
): OrchestrationV2ProviderThread | undefined =>
  providerThreads
    .filter((thread) => thread.ownerNodeId === null && thread.appThreadId === threadId)
    .toSorted((left, right) => {
      const leftOrdinal = left.firstRunOrdinal ?? Number.MAX_SAFE_INTEGER;
      const rightOrdinal = right.firstRunOrdinal ?? Number.MAX_SAFE_INTEGER;
      return (
        leftOrdinal - rightOrdinal ||
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt)
      );
    })[0];

const hostTranscript = (
  input: ObservedSessionInput,
  knownVersion: string | undefined,
): ObservedTranscriptRead => {
  const messages = (input.messages ?? [])
    .filter((message) => message.text.trim().length > 0)
    .slice(-OBSERVED_HOST_MESSAGE_LIMIT)
    .map((message) => ({ ...message, text: message.text.slice(0, OBSERVED_HOST_TEXT_LIMIT) }));
  const first = messages[0];
  if (first === undefined) return { _tag: "Missing" };
  const version = `host\0${messages.length}\0${textDigest(JSON.stringify(messages))}`;
  if (version === knownVersion) return { _tag: "Unchanged" };
  const opening = messages.find((message) => message.role === "user") ?? first;
  const title =
    opening.text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0)
      ?.slice(0, 200) ?? "";
  return {
    _tag: "Read",
    transcript: {
      version,
      native: false,
      providerInstanceId: ProviderInstanceId.make(input.source),
      providerSessionId: input.providerSessionId,
      title,
      model: input.model?.trim() || null,
      createdAt: first.createdAt,
      messages,
      omittedMessageCount: 0,
    },
  };
};

export type ObservedSessionResult =
  | { readonly status: "pending" }
  | { readonly status: "owned-elsewhere" }
  | { readonly status: "dismissed" }
  | { readonly status: "continued"; readonly threadId: ThreadId }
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
    readonly continueDesktop: (
      input: DesktopSessionInput,
    ) => Effect.Effect<
      DesktopSessionResult,
      ObservedSessionWriteError | ObservedSessionProjectError
    >;
  }
>()("marion-code/project/ObservedAgentSessions") {}

const LEGACY_READ_ONLY_SENTENCE =
  "This thread is read-only. Continue the session from Marion Agent.";
const CONTINUE_HERE_SENTENCE = "You can continue it here.";

export const noticeText = (state: ObservedSessionState, omittedMessageCount: number): string => {
  const status =
    state === "running"
      ? "Marion Agent is running this session. New messages show here while it works. You can send a message here when the run is done."
      : `Marion Agent ran this session. ${CONTINUE_HERE_SENTENCE}`;
  return `${status}${omittedText(omittedMessageCount)}`;
};

const omittedText = (count: number): string =>
  count > 0 ? ` ${count} earlier ${count === 1 ? "message is" : "messages are"} not shown.` : "";

export const desktopNoticeText = (appName: string, earlier: boolean): string =>
  `This chat continues a session from ${appName}. The original session stays as it is.${earlier ? " Its earliest messages are not shown." : ""}`;

export const withoutReadOnlyNotice = (message: string): string | null =>
  message.includes(LEGACY_READ_ONLY_SENTENCE)
    ? message.replace(LEGACY_READ_ONLY_SENTENCE, CONTINUE_HERE_SENTENCE)
    : null;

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
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const hostLaunchOptions = yield* Effect.serviceOption(
    ThreadHostLaunchOptions.ThreadHostLaunchOptionsStore,
  );
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const activity = yield* ObservedSessionActivity;
  const path = yield* Path.Path;
  const worktreeContext = yield* Effect.context<
    GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
  >();
  const homeDir = yield* HostProcess.HomeDirectory;
  const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;
  const serial = yield* Semaphore.make(1);
  const desktopSerial = yield* Semaphore.make(1);
  const tracked = new Map<
    ThreadId,
    { readonly version: string; readonly state: ObservedSessionState; readonly omitted: number }
  >();

  const remember = (
    threadId: ThreadId,
    entry: {
      readonly version: string;
      readonly state: ObservedSessionState;
      readonly omitted: number;
    },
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

  const recordActivity = (threadId: ThreadId, state: ObservedSessionState) =>
    Effect.map(DateTime.now, (now) =>
      activity.record(threadId, state, DateTime.toEpochMillis(now)),
    );

  const isLinkedWorktree = (repository: string, folder: string, threadId: ThreadId) =>
    WorktreeLifecycle.isLinkedWorktreeOf(repository, folder).pipe(
      Effect.provideContext(worktreeContext),
      Effect.catch((cause) =>
        Effect.logWarning(
          "Git could not tell if the session folder is a worktree of the repository. The thread does not use it as a worktree.",
          { threadId, repository, folder, cause },
        ).pipe(Effect.as(false)),
      ),
    );

  const storeSessionOptions = Effect.fn("ObservedAgentSessions.storeSessionOptions")(function* (
    threadId: ThreadId,
    options: ThreadHostLaunchOptions.StoredThreadHostLaunchOptions,
  ) {
    if (Option.isNone(hostLaunchOptions)) {
      return yield* new ObservedSessionWriteError({
        cause: "The host launch options store is missing, so the session folder cannot be kept.",
      });
    }
    yield* hostLaunchOptions.value
      .set(threadId, options)
      .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
  });

  const removeSessionOptions = (threadId: ThreadId) =>
    Option.isNone(hostLaunchOptions)
      ? Effect.void
      : hostLaunchOptions.value
          .remove(threadId)
          .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));

  const dropSessionOptions = (threadId: ThreadId) =>
    removeSessionOptions(threadId).pipe(
      Effect.catch((error) =>
        Effect.logError("Could not remove the session options of a thread that was not saved.", {
          threadId,
          cause: error.cause,
        }),
      ),
    );

  const noticeItemId = (threadId: ThreadId) =>
    TurnItemId.make(`${OBSERVED_EVENT_PREFIX}:notice:${threadId}`);

  const noticeEvent = (input: {
    readonly threadId: ThreadId;
    readonly at: DateTime.Utc;
    readonly message: string;
    readonly level?: "info" | undefined;
  }): OrchestrationV2DomainEvent => {
    const id = noticeItemId(input.threadId);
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
        message: input.message,
        ...(input.level === undefined ? {} : { level: input.level }),
      },
    };
  };

  const defaultRuntimeMode = Effect.fn("ObservedAgentSessions.defaultRuntimeMode")(function* (
    project: Project,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => new ObservedSessionWriteError({ cause })),
    );
    const mode = resolveProjectSettings(settings, project.id, project).settings.defaultRuntimeMode;
    return ceiling !== undefined && isRuntimeModeAbove(mode, ceiling) ? ceiling : mode;
  });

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

  const readTranscript = Effect.fn("ObservedAgentSessions.readTranscript")(function* (
    input: ObservedSessionInput,
    knownVersion: string | undefined,
  ) {
    if (isScannedSource(input.source)) {
      const read = yield* scanner.readSession({
        source: input.source,
        providerSessionId: input.providerSessionId,
        cwd: input.cwd,
        knownVersion,
      });
      if (read._tag === "Unchanged" || read._tag === "Unreadable") return read;
      if (read._tag === "Read") {
        const { thread } = read;
        return {
          _tag: "Read",
          transcript: {
            version: read.version,
            native: true,
            providerInstanceId: thread.providerInstanceId,
            providerSessionId: thread.providerSessionId,
            title: thread.title,
            model: thread.model ?? (input.model?.trim() || null),
            createdAt: thread.createdAt,
            messages: thread.messages,
            omittedMessageCount: thread.omittedMessageCount,
          },
        } satisfies ObservedTranscriptRead;
      }
    }
    return hostTranscript(input, knownVersion);
  });

  const create = Effect.fn("ObservedAgentSessions.create")(function* (
    input: SessionThreadInput,
    threadId: ThreadId,
    thread: ObservedTranscript,
    presentation: ThreadPresentation,
  ) {
    const project = yield* projectFor(input.projectRoot ?? input.cwd);
    const runtimeMode = yield* defaultRuntimeMode(project);
    const driver = ProviderDriverKind.make(input.source);
    const model = thread.model ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL;
    const sessionCwd = path.resolve(input.cwd);
    const outsideRoot = sessionCwd !== project.workspaceRoot;
    const linkedWorktree =
      thread.native && outsideRoot
        ? yield* isLinkedWorktree(project.workspaceRoot, sessionCwd, threadId)
        : false;
    const worktreePath = linkedWorktree ? sessionCwd : null;
    const sessionDirectory =
      !linkedWorktree && thread.native && driver === "claudeAgent" && outsideRoot
        ? sessionCwd
        : undefined;
    const sessionOptions =
      worktreePath === null && sessionDirectory === undefined
        ? undefined
        : {
            ...(isSameOrInsideProjectPath(project.workspaceRoot, sessionCwd)
              ? {}
              : { additionalDirectories: [project.workspaceRoot] }),
            ...(sessionDirectory === undefined ? {} : { sessionDirectory }),
          };
    const providerThreadId = idAllocator.derive.providerThread({
      driver,
      providerInstanceId: thread.providerInstanceId,
      nativeThreadId: thread.providerSessionId,
    });
    const createdAt = DateTime.makeUnsafe(thread.createdAt);
    const now = yield* DateTime.now;
    const title = (input.title?.trim() || thread.title.trim() || "Marion Agent session").slice(
      0,
      200,
    );
    const appThread: OrchestrationV2AppThread = {
      createdBy: presentation.createdBy,
      creationSource: "server",
      id: threadId,
      projectId: project.id,
      title,
      providerInstanceId: thread.providerInstanceId,
      modelSelection: {
        instanceId: thread.providerInstanceId,
        model,
        ...(input.modelOptions === undefined || input.modelOptions.length === 0
          ? {}
          : { options: input.modelOptions }),
      },
      runtimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      branch: null,
      worktreePath,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: providerThreadId,
      historyOrigin: "v1_import",
      tags: presentation.tags,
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
      nativeThreadRef: thread.native
        ? { driver, nativeId: thread.providerSessionId, strength: "strong" }
        : null,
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
    if (sessionOptions !== undefined) yield* storeSessionOptions(threadId, sessionOptions);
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
          message: presentation.notice,
          level: presentation.noticeLevel,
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
      {
        ...providerThread,
        nativeThreadRef: { driver, nativeId: thread.providerSessionId, strength: "strong" },
      },
    ).pipe(
      Effect.onError(() =>
        sessionOptions === undefined ? Effect.void : dropSessionOptions(threadId),
      ),
    );
    if (committed.length === 0) {
      if (sessionOptions !== undefined) {
        yield* removeSessionOptions(threadId);
      }
      return null;
    }
    return project;
  });

  const createObserved = Effect.fn("ObservedAgentSessions.createObserved")(function* (
    input: ObservedSessionInput,
    threadId: ThreadId,
    thread: ObservedTranscript,
  ) {
    const project = yield* create(input, threadId, thread, {
      createdBy: "agent",
      tags: [OBSERVED_THREAD_TAG],
      notice: noticeText(input.state, thread.omittedMessageCount),
    });
    if (project === null) return { status: "owned-elsewhere" } as const;
    yield* recordActivity(threadId, input.state);
    remember(threadId, {
      version: thread.version,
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
    const read = yield* readTranscript(input, known?.version);
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const records = yield* orchestrator
          .getThreadRecords(threadId, ["messages", "runs"])
          .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
        const continuedHere = records.runs.length > 0;
        if (continuedHere && startedAfterOwnerRuns(input, records.runs)) {
          return { status: "continued", threadId } as const;
        }
        yield* recordActivity(threadId, continuedHere ? "finished" : input.state);
        const stored = new Map(records.messages.map((message) => [message.id, message]));
        const omitted =
          read._tag === "Read" ? read.transcript.omittedMessageCount : (known?.omitted ?? 0);
        const changed =
          read._tag === "Read" && !continuedHere
            ? read.transcript.messages.flatMap((message, index) => {
                const slot = observedMessageSlot(index, omitted);
                const current = stored.get(
                  MessageId.make(`${threadId}:${messageSlotSuffix(slot)}`),
                );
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
        const noticeChanged = known?.state !== input.state || known.omitted !== omitted;
        const now = yield* DateTime.now;
        const events: Array<OrchestrationV2DomainEvent> = [...changed];
        if (noticeChanged && !continuedHere) {
          events.unshift(
            noticeEvent({
              threadId,
              at: records.thread.createdAt,
              message: noticeText(input.state, omitted),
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
          version: read._tag === "Read" ? read.transcript.version : (known?.version ?? ""),
          state: input.state,
          omitted,
        });
        if (read._tag === "Unreadable") return { status: "pending" } as const;
        const messageCount =
          read._tag === "Read" && !continuedHere ? read.transcript.messages.length : stored.size;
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

  const replaceReadOnlyNotices = Effect.fn("ObservedAgentSessions.replaceReadOnlyNotices")(
    function* () {
      const snapshot = yield* projectionStore
        .getShellSnapshot()
        .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
      const threadIds = [...snapshot.threads, ...snapshot.archivedThreads]
        .map((thread) => thread.id)
        .filter(isObservedSessionThread);
      let replaced = 0;
      for (const threadId of threadIds) {
        replaced += yield* threadCommands.withLock(
          threadId,
          Effect.gen(function* () {
            const notice = yield* projectionStore
              .getTurnItem({ threadId, itemId: noticeItemId(threadId) })
              .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
            if (notice === null || notice.type !== "system_notice") return 0;
            const message = withoutReadOnlyNotice(notice.message);
            if (message === null) return 0;
            yield* writeEvents([
              noticeEvent({ threadId, at: notice.startedAt ?? notice.updatedAt, message }),
            ]);
            return 1;
          }),
        );
      }
      return replaced;
    },
  );

  const existingThread = (threadId: ThreadId) =>
    orchestrator.getThreadRecords(threadId, []).pipe(
      Effect.map((records) => Option.some(records.thread)),
      Effect.catch((error) =>
        isProjectionStoreThreadNotFoundError(error.cause)
          ? Effect.succeed(Option.none<OrchestrationV2AppThread>())
          : Effect.fail(new ObservedSessionWriteError({ cause: error })),
      ),
    );

  const copyNativeSession = Effect.fn("ObservedAgentSessions.copyNativeSession")(function* (
    input: DesktopSessionInput,
  ) {
    const driver = ProviderDriverKind.make(input.source);
    const providerInstanceId = ProviderInstanceId.make(input.source);
    const modelSelection = {
      instanceId: providerInstanceId,
      model: input.model?.trim() || (DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL),
    };
    const runtimePolicy = {
      runtimeMode: "approval-required" as const,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      cwd: path.resolve(input.cwd),
    };
    const now = yield* DateTime.now;
    const adapter = yield* registry.get(providerInstanceId);
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId,
      threadId: input.threadId,
    });
    const session = yield* adapter.openSession({
      threadId: input.threadId,
      providerSessionId,
      modelSelection,
      runtimePolicy,
    });
    const copy = yield* session.forkThread({
      sourceProviderThread: {
        id: idAllocator.derive.providerThread({
          driver,
          providerInstanceId,
          nativeThreadId: input.providerSessionId,
        }),
        driver,
        providerInstanceId,
        providerSessionId: null,
        appThreadId: input.threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: input.providerSessionId, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: now,
        updatedAt: now,
      },
      targetThreadId: input.threadId,
      modelSelection,
      runtimePolicy,
    });
    return copy.nativeThreadRef?.nativeId ?? null;
  });

  const nativeCopy = (input: DesktopSessionInput) =>
    input.native && isScannedSource(input.source)
      ? copyNativeSession(input).pipe(
          Effect.scoped,
          Effect.timeout(DESKTOP_COPY_TIMEOUT),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Could not copy a desktop session. The new thread starts from its messages.",
              { provider: input.source, cause },
            ).pipe(Effect.as(null)),
          ),
        )
      : Effect.succeed(null);

  const continueDesktop: ObservedAgentSessions["Service"]["continueDesktop"] = Effect.fn(
    "ObservedAgentSessions.continueDesktop",
  )(function* (input) {
    const { threadId } = input;
    const existing = yield* existingThread(threadId);
    if (Option.isSome(existing)) {
      if (existing.value.deletedAt !== null) return { status: "deleted" } as const;
      if (existing.value.archivedAt !== null) {
        yield* orchestrator
          .dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make(`desktop-session:unarchive:${SecureRandom.uuidV4Unsafe()}`),
            threadId,
          })
          .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
      }
      const { messages: sent, providerThreads } = yield* orchestrator
        .getThreadRecords(threadId, ["messages", "providerThreads"])
        .pipe(Effect.mapError((cause) => new ObservedSessionWriteError({ cause })));
      const project = yield* projects
        .getById(existing.value.projectId)
        .pipe(
          Effect.mapError((cause) => new ObservedSessionProjectError({ cwd: input.cwd, cause })),
        );
      return {
        status: "ready",
        threadId,
        workspaceRoot: Option.match(project, {
          onNone: () => input.cwd,
          onSome: ({ workspaceRoot }) => workspaceRoot,
        }),
        nativeSessionId:
          firstOwnProviderThread(threadId, providerThreads)?.nativeThreadRef?.nativeId ?? null,
        created: false,
        messageReceived: sent.some((message) => message.id === input.messageId),
      } as const;
    }
    const nativeSessionId = yield* nativeCopy(input);
    const messages = input.messages
      .filter((message) => message.text.trim().length > 0)
      .slice(-OBSERVED_HOST_MESSAGE_LIMIT);
    const project = yield* threadCommands.withLock(
      threadId,
      create(
        input,
        threadId,
        {
          version: threadId,
          native: nativeSessionId !== null,
          providerInstanceId: ProviderInstanceId.make(input.source),
          providerSessionId: nativeSessionId ?? threadId,
          title: "",
          model: input.model?.trim() || null,
          createdAt: messages[0]?.createdAt ?? DateTime.formatIso(yield* DateTime.now),
          messages,
          omittedMessageCount: 0,
        },
        {
          createdBy: "user",
          tags: [],
          notice: desktopNoticeText(input.appName, input.earlier),
          noticeLevel: "info",
        },
      ),
    );
    return project === null
      ? ({ status: "owned-elsewhere" } as const)
      : ({
          status: "ready",
          threadId,
          workspaceRoot: project.workspaceRoot,
          nativeSessionId,
          created: true,
          messageReceived: false,
        } as const);
  }, desktopSerial.withPermits(1));

  const observe: ObservedAgentSessions["Service"]["observe"] = Effect.fn(
    "ObservedAgentSessions.observe",
  )(function* (input) {
    const threadId = observedSessionThreadId(input.source, input.providerSessionId);
    const existing = yield* existingThread(threadId);
    if (Option.isSome(existing)) {
      if (existing.value.deletedAt !== null) return { status: "dismissed" } as const;
      return yield* refresh(input, threadId);
    }
    const read = yield* readTranscript(input, undefined);
    if (read._tag !== "Read") return { status: "pending" } as const;
    return yield* threadCommands.withLock(
      threadId,
      createObserved(input, threadId, read.transcript),
    );
  }, serial.withPermits(1));

  yield* replaceReadOnlyNotices().pipe(
    serial.withPermits(1),
    Effect.flatMap((replaced) =>
      replaced === 0
        ? Effect.void
        : Effect.logInfo("Removed the read-only notice from Marion Agent threads.", { replaced }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not remove the read-only notice from Marion Agent threads.", {
        cause,
      }),
    ),
    Effect.forkScoped,
  );

  return ObservedAgentSessions.of({ observe, continueDesktop });
});

export const layer = Layer.effect(ObservedAgentSessions, make);
