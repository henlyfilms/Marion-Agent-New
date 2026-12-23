import {
  ChatMoveId,
  type ChatMoveLeft,
  CommandId,
  EventId,
  isListedThreadLineage,
  isRuntimeModeAbove,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadHandoff,
  type Project,
  ProjectId,
  RuntimeMode,
  type ServerSettings,
  ThreadId,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as KeyedLock from "@marion-code/shared/KeyedLock";
import { resolveProjectSettings } from "@marion-code/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { isDesktopSessionThread } from "../../orchestration-v2/desktopSessionThreads.ts";
import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import { flushCommits, syncFile } from "../../persistence/durable.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { resolveWorktreesDirectory } from "../../worktreesDirectory.ts";
import { packFolder, scanFolder, unpackFolder } from "./chatMoveFolder.ts";
import * as MoveGit from "./chatMoveGit.ts";
import { heldNote, stayInside } from "./chatMoveGuard.ts";
import {
  CHAT_MOVE_FORMAT,
  type ChatMoveArrival,
  ChatMoveArrival as ChatMoveArrivalSchema,
  ChatMoveError,
  type ChatMoveManifest,
  ChatMoveManifest as ChatMoveManifestSchema,
  type ChatMovePart,
  type ChatMovePlace,
  ChatMovePlace as ChatMovePlaceSchema,
  type ChatMoveProject,
  type ChatMoveSession,
  type ChatMoveWork,
  MOVED_IN_EVENT_PREFIX,
} from "./chatMovePackage.ts";
import {
  chatContent,
  chatFamily,
  chatSources,
  chatStoreShape,
  replaceChatRows,
  writeChatRows,
} from "./chatMoveRows.ts";
import {
  findSessionFiles,
  isSessionDriver,
  nativeSessionsOf,
  sessionHome,
  sessionTarget,
} from "./chatMoveSessions.ts";
import type { ChatMoveCheck, ChatMoveSide, ChatMoveStatus } from "./chatMoveSide.ts";
import { hashFile } from "./fileHash.ts";
import { type FileJournal, openJournal, undoJournal } from "./fileJournal.ts";
import { isPrivateFile, PRIVATE_REASON } from "./privateFiles.ts";

/** How long one question may wait for a long step to end before the caller must ask again. */
const LONG_STEP_ANSWER = "20 seconds";
const TOUCH_EVERY_MS = 60_000;
const RELEASE_AFTER_MINUTES = 30;
const DELETE_ARRIVING_AFTER_HOURS = 24;

const Place = Schema.Struct({ tip: Schema.String, tree: Schema.String });

/** What this computer remembers about one move. */
const Detail = Schema.Struct({
  threads: Schema.Array(ThreadId),
  history: Schema.Array(Schema.String),
  manifest: Schema.optionalKey(ChatMoveManifestSchema),
  arrival: Schema.optionalKey(ChatMoveArrivalSchema),
  /** What the chat held when it left, to notice a copy that went on by itself. */
  content: Schema.optionalKey(Schema.String),
  sessionFiles: Schema.optionalKey(
    Schema.Array(Schema.Struct({ file: Schema.String, sha256: Schema.String })),
  ),
  /** States the folder here can be in after a return that was cut off. */
  places: Schema.optionalKey(Schema.Array(Place)),
  worktree: Schema.optionalKey(Schema.Struct({ repository: Schema.String, path: Schema.String })),
  /** The computer that the chat goes to. */
  to: Schema.optionalKey(ChatMovePlaceSchema),
  /** What this move made here, to take it away again when the move does not end. */
  createdFolder: Schema.optionalKey(Schema.String),
  createdProject: Schema.optionalKey(ProjectId),
  /** Older versions of files that could not be put back. */
  keptIn: Schema.optionalKey(Schema.String),
  projectId: Schema.optionalKey(ProjectId),
});
type Detail = typeof Detail.Type;

const decodeDetail = Schema.decodeUnknownEffect(Schema.fromJsonString(Detail));
const encodeDetail = Schema.encodeEffect(Schema.fromJsonString(Detail));

type SourceState = "preparing" | "ready" | "sealed" | "done" | "released";
type TargetState = "receiving" | "placing" | "committed" | "cancelled";

export class ChatMove extends Context.Service<
  ChatMove,
  ChatMoveSide & {
    /** Points an older copy here to the computer that has the chat now. */
    readonly follow: (input: {
      readonly moveId: string;
      readonly threadId: ThreadId;
      readonly to: ChatMovePlace;
    }) => Effect.Effect<void, ChatMoveError>;
    /** Settles what a restart cut off, then frees chats whose move was given up. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("marion-code/servers/move/ChatMove") {}

const isChatMoveError = Schema.is(ChatMoveError);
const isMoveId = Schema.is(ChatMoveId);
const NO_NUMBER = "The move has no valid number.";
const refuse = (reason: ChatMoveError["reason"], message: string) =>
  new ChatMoveError({ reason, message });

const plain =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ChatMoveError, R> =>
    effect.pipe(
      Effect.tapError((cause) =>
        isChatMoveError(cause) ? Effect.void : Effect.logWarning("chat-move.failed", { cause }),
      ),
      Effect.mapError((cause) => (isChatMoveError(cause) ? cause : refuse("failed", message))),
    );

const decodeMode = Schema.decodeUnknownSync(RuntimeMode);
const parseRow = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const NOT_NOW = "This chat is still working. Wait until it is done, or stop it, and move it then.";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const handoffGit = yield* HandoffGit.HandoffGit;
  const random = yield* SecureRandom.SecureRandom;
  const home = yield* HostProcess.HomeDirectory;
  const processes = yield* VcsProcess.VcsProcess;
  const locks = yield* KeyedLock.make<string>();
  const context = Context.make(SqlClient.SqlClient, sql).pipe(
    Context.add(FileSystem.FileSystem, fileSystem),
    Context.add(Path.Path, path),
    Context.add(VcsProcess.VcsProcess, processes),
    Context.add(HostProcess.HomeDirectory, home),
    Context.add(HostProcess.Environment, yield* HostProcess.Environment),
  );
  const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideContext(effect, context);

  const packing = yield* FiberMap.make<string, ChatMoveManifest, ChatMoveError>();
  const placing = yield* FiberMap.make<string, ChatMoveArrival, ChatMoveError>();
  const notPacked = new Map<string, ChatMoveError>();
  /** Moves that a caller cancelled while their files are still being placed. */
  const stopped = new Set<string>();
  const bigSteps = Effect.provideService(HandoffGit.StepTimeout, MoveGit.STEP_TIMEOUT_MS);

  const movesFolder = path.join(config.stateDir, "chat-moves");
  const folderOf = (moveId: string) => path.join(movesFolder, moveId);
  const partsFolder = (moveId: string) => path.join(folderOf(moveId), "parts");
  const partFile = (moveId: string, name: string) => path.join(partsFolder(moveId), name);
  const safetyFolder = (moveId: string) => path.join(folderOf(moveId), "safety");
  const heldFolder = (moveId: string) => path.join(folderOf(moveId), "held");
  /** A number from another computer names a folder here, so anything else is refused first. */
  const numbered =
    <Input extends { readonly moveId: string }, A>(
      handle: (input: Input) => Effect.Effect<A, ChatMoveError>,
    ) =>
    (input: Input) =>
      isMoveId(input.moveId) ? handle(input) : Effect.fail(refuse("failed", NO_NUMBER));
  /** Waits until what was decided so far also survives a power loss. */
  const settled = flushCommits().pipe(provided);
  const discard = (folder: string) =>
    fileSystem.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore);

  const place = environment.getDescriptor.pipe(
    Effect.map(({ environmentId, label }): ChatMovePlace => ({ environmentId, label })),
  );

  interface MoveRecord<State> {
    readonly state: State;
    readonly threadId: ThreadId;
    readonly detail: Detail;
  }

  const readRecord = Effect.fnUntraced(function* <State extends string>(
    moveId: string,
    role: "source" | "target",
  ) {
    const [row] = yield* sql<{ state: State; thread_id: string; detail_json: string }>`
      SELECT state, thread_id, detail_json FROM chat_moves
      WHERE move_id = ${moveId} AND role = ${role}
    `;
    if (row === undefined) return null;
    return {
      state: row.state,
      threadId: ThreadId.make(row.thread_id),
      detail: yield* decodeDetail(row.detail_json),
    } satisfies MoveRecord<State>;
  });
  const sourceRecord = (moveId: string) => readRecord<SourceState>(moveId, "source");
  const targetRecord = (moveId: string) => readRecord<TargetState>(moveId, "target");

  const writeRecord = Effect.fnUntraced(function* (
    moveId: string,
    role: "source" | "target" | "support",
    record: MoveRecord<string>,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO chat_moves (move_id, role, thread_id, state, detail_json, created_at, updated_at)
      VALUES (${moveId}, ${role}, ${record.threadId}, ${record.state},
        ${yield* encodeDetail(record.detail)}, ${now}, ${now})
      ON CONFLICT (move_id, role) DO UPDATE SET
        state = excluded.state,
        detail_json = excluded.detail_json,
        updated_at = excluded.updated_at
    `;
  });

  /** The last time the chat left this computer for good. */
  const lastDeparture = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ move_id: string; detail_json: string }>`
      SELECT move_id, detail_json FROM chat_moves
      WHERE thread_id = ${threadId} AND role = 'source' AND state = 'done'
      ORDER BY updated_at DESC, rowid DESC LIMIT 1
    `;
    if (row === undefined) return null;
    return { moveId: row.move_id, detail: yield* decodeDetail(row.detail_json) };
  });

  const historyOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ detail_json: string }>`
      SELECT detail_json FROM chat_moves
      WHERE thread_id = ${threadId}
        AND ((role = 'source' AND state = 'done') OR (role = 'target' AND state = 'committed'))
      ORDER BY updated_at DESC, rowid DESC LIMIT 1
    `;
    return row === undefined ? [] : (yield* decodeDetail(row.detail_json)).history;
  });

  const readThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ found: number }>`
      SELECT 1 AS found FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `;
    if (row === undefined) return null;
    return (yield* projections.getThreadRecords(threadId, [])).thread;
  });

  /** Null for a chat that is gone or deleted: nothing goes on in it, so a move has no work there. */
  const openThread = (threadId: ThreadId) =>
    readThread(threadId).pipe(
      Effect.map((thread) => (thread === null || thread.deletedAt !== null ? null : thread)),
    );

  const readProject = Effect.fnUntraced(function* (projectId: ProjectId) {
    return Option.getOrNull(yield* projects.getById(projectId));
  });

  const providerIds = settingsService.getSettings.pipe(
    Effect.map((settings) => ["claudeAgent", "codex", ...Object.keys(settings.providerInstances)]),
  );

  /** Pairs of projects that a move already joined. */
  const joinedProjects = Effect.fnUntraced(function* () {
    const rows = yield* sql<{ role: string; detail_json: string }>`
      SELECT role, detail_json FROM chat_moves
      WHERE role IN ('source', 'target') AND state IN ('done', 'committed', 'placing', 'receiving')
      ORDER BY updated_at DESC
    `;
    return yield* Effect.forEach(rows, (row) =>
      decodeDetail(row.detail_json).pipe(
        Effect.map((detail) => ({ role: row.role, detail })),
        Effect.option,
      ),
    ).pipe(Effect.map((found) => found.flatMap(Option.toArray)));
  });

  const describeProject = Effect.fnUntraced(function* (project: Project, root: string) {
    const isGit = yield* handoffGit.canPack(root);
    const repository = isGit ? yield* MoveGit.describeRepository(project.workspaceRoot) : null;
    const here = (yield* place).environmentId;
    const joined = yield* joinedProjects();
    return {
      id: project.id,
      title: project.title,
      folderName: path.basename(project.workspaceRoot),
      kind: isGit ? "git" : "folder",
      scratch: yield* folders.isScratchProject(project.id),
      repositoryKey: project.repositoryIdentity?.canonicalKey ?? null,
      rootCommit: repository?.rootCommit ?? null,
      remoteUrl: repository?.remoteUrl ?? null,
      peers: joined.flatMap(({ role, detail }) => {
        const { manifest } = detail;
        if (manifest === undefined) return [];
        if (role === "target" && detail.projectId === project.id) {
          return [{ environmentId: manifest.from.environmentId, projectId: manifest.project.id }];
        }
        return role === "source" &&
          detail.arrival !== undefined &&
          manifest.from.environmentId === here &&
          manifest.project.id === project.id
          ? [{ environmentId: detail.arrival.environmentId, projectId: detail.arrival.projectId }]
          : [];
      }),
    } satisfies ChatMoveProject;
  });

  const findProject = Effect.fnUntraced(function* (
    wanted: ChatMoveProject,
    chosen: ProjectId | null,
  ) {
    if (chosen !== null) return yield* readProject(chosen);
    if (wanted.scratch) return null;
    const here = (yield* place).environmentId;
    for (const peer of wanted.peers) {
      if (peer.environmentId !== here) continue;
      const known = yield* readProject(peer.projectId);
      if (known !== null && (yield* fileSystem.exists(known.workspaceRoot))) return known;
    }
    if (wanted.kind !== "git") return null;
    let byCommit: Project | null = null;
    for (let cursor: number | null = 0; cursor !== null;) {
      const page: {
        readonly projects: ReadonlyArray<Project>;
        readonly nextCursor: number | null;
      } = yield* projects.listPage({ cursor, limit: 100 });
      for (const project of page.projects) {
        if (!(yield* handoffGit.canPack(project.workspaceRoot))) continue;
        if (
          wanted.repositoryKey !== null &&
          project.repositoryIdentity?.canonicalKey === wanted.repositoryKey
        ) {
          return project;
        }
        if (
          byCommit === null &&
          wanted.rootCommit !== null &&
          (yield* MoveGit.hasCommit(project.workspaceRoot, wanted.rootCommit))
        ) {
          byCommit = project;
        }
      }
      cursor = page.nextCursor;
    }
    return byCommit;
  });

  const activity = Effect.fnUntraced(function* (family: ReadonlyArray<ThreadId>) {
    const ids = sql`(SELECT value FROM json_each(${encodeIds(family)}))`;
    const [row] = yield* sql<{ runs: number; requests: number }>`
      SELECT
        (SELECT COUNT(*) FROM orchestration_v2_projection_runs
          WHERE thread_id IN ${ids}
            AND status NOT IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
        ) AS runs,
        (SELECT COUNT(*) FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id IN ${ids} AND status = 'pending') AS requests
    `;
    if ((row?.runs ?? 0) > 0) return NOT_NOW;
    if ((row?.requests ?? 0) > 0) return "This chat waits for an answer from you. Answer it first.";
    for (const threadId of family) {
      const shell = yield* threads.getThreadShell(threadId);
      if ((shell?.pendingBackgroundTasks?.length ?? 0) > 0) {
        return "A command of this chat still runs in the background. Wait for it or stop it first.";
      }
    }
    return null;
  });

  /** What stays here and can be known before the chat is packed. */
  const leftBehind = Effect.fnUntraced(function* (input: {
    readonly family: ReadonlyArray<ThreadId>;
    readonly root: string;
    readonly isGit: boolean;
  }) {
    const { family, root } = input;
    const left: Array<ChatMoveLeft> = [];
    const [row] = yield* sql<{ schedules: number }>`
      SELECT COUNT(*) AS schedules FROM scheduled_tasks
      WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(family)}))
    `;
    if ((row?.schedules ?? 0) > 0) {
      left.push({
        what: "Schedules of this chat",
        why: "They run on the computer that holds them.",
      });
    }
    const settings = yield* settingsService.getSettings;
    for (const threadId of family) {
      const isHelper = threadId !== family[0];
      const { thread, providerThreads } = yield* projections.getThreadRecords(threadId, [
        "providerThreads",
      ]);
      if (isHelper && thread.worktreePath !== null && thread.worktreePath !== root) {
        left.push({
          what: `The separate folder of the helper “${thread.title}”`,
          why: "Only its messages go along.",
        });
      }
      for (const { driver } of nativeSessionsOf(providerThreads)) {
        if (isSessionDriver(driver)) continue;
        left.push({
          what: `The ${driver} memory of this chat`,
          why: "Only Claude and Codex can take theirs along. The chat goes on with a summary.",
        });
      }
      if (isHelper) continue;
      const active = providerThreads.filter(({ id }) => id === thread.activeProviderThreadId);
      for (const { driver, instanceId, nativeId } of nativeSessionsOf(active)) {
        if (!isSessionDriver(driver)) continue;
        const from = yield* sessionHome(settings, driver, instanceId);
        const files = from === null ? [] : yield* findSessionFiles(from, driver, nativeId);
        if (files.length > 0) continue;
        left.push({
          what: "The memory of the AI for this chat",
          why: "Its file is no longer on this computer. The chat goes on with a summary.",
        });
      }
    }
    if (input.isGit) left.push(...(yield* MoveGit.whatStays(root)));
    return [...new Map(left.map((item) => [item.what, item])).values()];
  });

  const inspect = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (isDesktopSessionThread(threadId)) {
      return yield* refuse(
        "refused",
        "This chat belongs to another app on this Mac. It stays here, because that app needs it.",
      );
    }
    const thread = yield* readThread(threadId);
    if (thread === null || thread.deletedAt !== null) {
      return yield* refuse("refused", "This chat is not on this computer.");
    }
    if (thread.handoff?.state === "departed") {
      return yield* refuse("refused", `This chat is on ${thread.handoff.label} now.`);
    }
    if (!isListedThreadLineage(thread.lineage)) {
      return yield* refuse("refused", "This belongs to another chat and moves together with it.");
    }
    const project = yield* readProject(thread.projectId);
    if (project === null) {
      return yield* refuse("refused", "The project of this chat no longer exists.");
    }
    const root = thread.worktreePath ?? project.workspaceRoot;
    if (!(yield* fileSystem.exists(root))) {
      return yield* refuse("refused", `The folder of this chat is missing: ${root}`);
    }
    return { thread, project, root, family: yield* chatFamily(threadId) };
  });

  const check: ChatMoveSide["check"] = Effect.fn("ChatMove.check")(
    function* ({ threadId }) {
      yield* threads.ensureLegacyTranscript(threadId);
      const { thread, project, root, family } = yield* inspect(threadId);
      const described = yield* describeProject(project, root);
      const busy =
        thread.handoff !== undefined && thread.handoff.state !== "failed"
          ? "This chat is already being moved."
          : yield* activity(family);
      const left = yield* leftBehind({ family, root, isGit: described.kind === "git" });
      let blocked: ChatMoveCheck["blocked"] =
        busy === null ? null : { reason: "busy", message: busy };
      if (described.kind === "folder") {
        yield* scanFolder(root).pipe(
          Effect.tap((scanned) => Effect.sync(() => left.push(...scanned.left))),
          Effect.catchIf(isChatMoveError, (error) =>
            Effect.sync(() => {
              blocked = { reason: "refused", message: error.message };
            }),
          ),
        );
      }
      return {
        threadId,
        title: thread.title,
        place: yield* place,
        shape: yield* chatStoreShape(),
        history: yield* historyOf(threadId),
        project: described,
        providers: [thread.providerInstanceId],
        blocked,
        left,
      };
    },
    provided,
    plain("Marion could not read this chat."),
  );

  const setHandoff = (
    threadId: ThreadId,
    moveId: string,
    step: string,
    expected: OrchestrationV2ThreadHandoff["state"] | null,
    handoff: OrchestrationV2ThreadHandoff | null,
  ) =>
    threads.dispatch({
      type: "thread.handoff.update",
      commandId: CommandId.make(`command:chat-move:${moveId}:${threadId}:${step}`),
      threadId,
      expected,
      handoff,
    });

  const releaseThreads = Effect.fnUntraced(function* (
    moveId: string,
    family: ReadonlyArray<ThreadId>,
  ) {
    for (const threadId of family) {
      const thread = yield* openThread(threadId);
      if (thread?.handoff?.state !== "departing" || thread.handoff.handoffId !== moveId) continue;
      yield* setHandoff(threadId, moveId, "release", "departing", null);
    }
  });

  const releaseNow = Effect.fnUntraced(function* (moveId: string) {
    const record = yield* sourceRecord(moveId);
    if (record === null || record.state === "released") return;
    if (record.state === "done") {
      return yield* refuse("refused", "This chat already moved.");
    }
    yield* releaseThreads(moveId, record.detail.threads);
    const { manifest: _manifest, ...detail } = record.detail;
    yield* writeRecord(moveId, "source", { ...record, detail, state: "released" });
    yield* settled;
    yield* discard(folderOf(moveId));
  });

  /** Ends the provider programs of the chat, so that their own record of it is complete. */
  const quiet = Effect.fnUntraced(function* (moveId: string, family: ReadonlyArray<ThreadId>) {
    for (const threadId of family) {
      const { providerSessions } = yield* projections.getThreadRecords(threadId, [
        "providerSessions",
      ]);
      const bound = yield* sql<{ provider_session_id: string }>`
        SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
        WHERE thread_id = ${threadId}
      `;
      const open = new Set(bound.map((row) => row.provider_session_id));
      for (const session of providerSessions) {
        if (!open.has(session.id)) continue;
        yield* threads.dispatch({
          type: "provider-session.detach",
          commandId: CommandId.make(`command:chat-move:${moveId}:${threadId}:${session.id}`),
          threadId,
          providerSessionId: session.id,
          reason: "The chat moves to another computer.",
        });
      }
    }
    const ids = encodeIds(family);
    for (let attempt = 0; attempt < 150; attempt++) {
      const [row] = yield* sql<{ waiting: number }>`
        SELECT COUNT(*) AS waiting FROM orchestration_v2_effect_outbox
        WHERE thread_id IN (SELECT value FROM json_each(${ids}))
          AND status IN ('pending', 'running')
      `;
      if ((row?.waiting ?? 0) === 0) return;
      yield* Effect.sleep("200 millis");
    }
    return yield* refuse("busy", "This chat still finishes something. Try again in a moment.");
  });

  const pack = Effect.fnUntraced(function* (input: {
    readonly moveId: string;
    readonly threadId: ThreadId;
    readonly known: ReadonlyArray<string>;
    readonly history: ReadonlyArray<string>;
  }) {
    const { thread, project, root, family } = yield* inspect(input.threadId);
    const settings = yield* settingsService.getSettings;
    const out = partsFolder(input.moveId);
    yield* fileSystem.makeDirectory(out, { recursive: true });
    const names: Array<string> = [];
    const isGit = yield* handoffGit.canPack(root);
    const left = yield* leftBehind({ family, root, isGit });
    const add = (name: string) => {
      names.push(name);
      return partFile(input.moveId, name);
    };

    const content = yield* chatContent(family);
    yield* writeChatRows(family, add("rows"));
    const sources: Array<ChatMoveManifest["sources"][number]> = [];
    for (const [index, threadId] of (yield* chatSources(family)).entries()) {
      const rows = `source-${index + 1}`;
      yield* writeChatRows([threadId], add(rows));
      sources.push({ threadId, rows });
    }

    const sessions: Array<ChatMoveSession> = [];
    const sessionFiles: Array<{ readonly file: string; readonly name: string }> = [];
    const attachments: Array<ChatMoveManifest["attachments"][number]> = [];
    const attached = new Set<string>();
    for (const threadId of [...family, ...sources.map((source) => source.threadId)]) {
      for (const id of yield* projections.getThreadAttachmentIds(threadId, {
        includeShownByLiveFork: true,
      })) {
        const file = resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: id,
        });
        if (file === null || attached.has(file)) continue;
        attached.add(file);
        const part = `attachment-${attached.size}`;
        yield* fileSystem.copyFile(file, add(part));
        attachments.push({ part, path: path.relative(config.attachmentsDir, file) });
      }
    }
    for (const threadId of family) {
      const { providerThreads } = yield* projections.getThreadRecords(threadId, [
        "providerThreads",
      ]);
      for (const { driver, instanceId, nativeId } of nativeSessionsOf(providerThreads)) {
        if (!isSessionDriver(driver)) continue;
        const from = yield* sessionHome(settings, driver, instanceId);
        const files = from === null ? [] : yield* findSessionFiles(from, driver, nativeId);
        for (const { file, path: relative } of files) {
          if (sessionFiles.some((known) => known.file === file)) continue;
          const part = `session-${sessions.length + 1}`;
          yield* fileSystem.copyFile(file, add(part));
          sessions.push({ part, driver, instanceId, path: relative });
          sessionFiles.push({ file, name: part });
        }
      }
    }

    let work: ChatMoveWork;
    if (isGit) {
      const repository = yield* MoveGit.describeRepository(root);
      const packed = yield* handoffGit
        .pack({
          cwd: root,
          handoffId: input.moveId,
          outDir: out,
          leaveBehind: isPrivateFile,
          known: input.known,
          maxBundleBytes: MoveGit.MAX_GIT_BYTES,
        })
        .pipe(
          bigSteps,
          Effect.catchTags({
            HandoffTooLargeError: () =>
              Effect.fail(refuse("refused", "The history of this project is too large to copy.")),
            HandoffGitStepError: (error) => Effect.fail(refuse("failed", error.message)),
          }),
        );
      yield* fileSystem.rename(packed.bundlePath, add("bundle"));
      for (const what of packed.leftBehind) {
        if (!left.some((known) => known.what === what)) left.push({ what, why: PRIVATE_REASON });
      }
      const refs = new Set<string>();
      for (const threadId of [...family, ...sources.map((source) => source.threadId)]) {
        const { checkpoints } = yield* projections.getThreadRecords(threadId, ["checkpoints"]);
        for (const { ref, status } of checkpoints) if (status === "ready") refs.add(ref);
      }
      const states = yield* MoveGit.packStates({
        root,
        moveId: input.moveId,
        refs,
        known: [...input.known, packed.tip],
        bundle: partFile(input.moveId, "states"),
      });
      const tooLarge = states.bytes > MoveGit.MAX_STATES_BYTES;
      if (tooLarge) yield* fileSystem.remove(partFile(input.moveId, "states"));
      if (states.bytes > 0 && !tooLarge) names.push("states");
      if (tooLarge || states.dropped > 0) {
        left.push({
          what: "Some older versions of files",
          why: tooLarge
            ? "They are too large to copy, so going back to them does not work there."
            : "They are no longer on this computer, or they can hold keys or passwords.",
        });
      }
      const inStates = states.cleaned.filter((file) => !left.some(({ what }) => what === file));
      if (inStates.length > 0) {
        left.push({ what: `Older versions of ${inStates.join(", ")}`, why: PRIVATE_REASON });
      }
      work = {
        kind: "git",
        bundle: "bundle",
        states: states.bytes > 0 && !tooLarge ? "states" : null,
        stateRefs: tooLarge ? [] : states.refs,
        branch: packed.branch,
        tip: packed.tip,
        tree: packed.tree,
        snapshot: packed.snapshot,
        prefix: repository.prefix,
        lfs: packed.lfs,
      };
    } else {
      const packed = yield* packFolder({ root, archive: partFile(input.moveId, "archive") });
      if (packed.archive !== null) names.push("archive");
      left.push(...packed.left);
      work = {
        kind: "folder",
        archive: packed.archive === null ? null : "archive",
        files: packed.files,
      };
    }
    const parts = yield* Effect.forEach(
      names,
      (name) =>
        hashFile(partFile(input.moveId, name)).pipe(
          Effect.map((hashed): ChatMovePart => ({ name, ...hashed })),
        ),
      { concurrency: 4 },
    );
    const hashes = new Map(parts.map((part) => [part.name, part.sha256]));
    const manifest: ChatMoveManifest = {
      format: CHAT_MOVE_FORMAT,
      moveId: input.moveId,
      from: yield* place,
      threadId: input.threadId,
      title: thread.title,
      threads: family,
      sources,
      history: input.history,
      shape: yield* chatStoreShape(),
      root,
      project: yield* describeProject(project, root),
      rows: "rows",
      sessions,
      attachments,
      work,
      parts,
      left,
    };
    return {
      manifest,
      content,
      sessionFiles: sessionFiles.map(({ file, name }) => ({
        file,
        sha256: hashes.get(name) ?? "",
      })),
    };
  });

  const prepareOnce = ({
    moveId,
    threadId,
    to,
    known,
  }: Parameters<ChatMoveSide["prepare"]>[0]): Effect.Effect<ChatMoveManifest, ChatMoveError> =>
    locks
      .withLock(
        threadId,
        Effect.gen(function* () {
          const existing = yield* sourceRecord(moveId);
          if (existing !== null) {
            if (existing.state === "ready" && existing.detail.manifest !== undefined) {
              return existing.detail.manifest;
            }
            return yield* (
              notPacked.get(moveId) ??
              refuse("cancelled", "This move already ended. Start it again.")
            );
          }
          yield* threads.ensureLegacyTranscript(threadId);
          const { thread, family } = yield* inspect(threadId);
          if (thread.handoff !== undefined && thread.handoff.state !== "failed") {
            return yield* refuse("busy", "This chat is already being moved.");
          }
          const busy = yield* activity(family);
          if (busy !== null) return yield* refuse("busy", busy);
          const detail: Detail = {
            threads: family,
            history: [...(yield* historyOf(threadId)), moveId],
            to,
          };
          yield* writeRecord(moveId, "source", { state: "preparing", threadId, detail });
          return yield* Effect.gen(function* () {
            for (const member of family) {
              const { handoff } = (yield* readThread(member)) ?? {};
              yield* setHandoff(member, moveId, "departing", handoff?.state ?? null, {
                state: "departing",
                handoffId: moveId,
                environmentId: to.environmentId,
                label: to.label,
                kind: "computer",
              }).pipe(
                Effect.tapError((cause) => Effect.logWarning("chat-move.not-fenced", { cause })),
                Effect.mapError(() => refuse("busy", NOT_NOW)),
              );
            }
            yield* quiet(moveId, family);
            const still = yield* activity(family);
            if (still !== null) return yield* refuse("busy", still);
            const { manifest, content, sessionFiles } = yield* pack({
              moveId,
              threadId,
              known,
              history: detail.history,
            });
            yield* writeRecord(moveId, "source", {
              state: "ready",
              threadId,
              detail: { ...detail, manifest, content, sessionFiles },
            });
            return manifest;
          }).pipe(Effect.onError(() => releaseNow(moveId).pipe(Effect.ignoreCause({ log: true }))));
        }),
      )
      .pipe(
        provided,
        plain("Marion could not pack this chat. It stays where it is."),
        Effect.tapError((error) => Effect.sync(() => notPacked.set(moveId, error))),
      );

  /** Packing goes on by itself, so a line that breaks or a slow disk does not end it. */
  const prepare: ChatMoveSide["prepare"] = Effect.fn("ChatMove.prepare")(function* (input) {
    const running = FiberMap.getUnsafe(packing, input.moveId);
    const fiber = Option.isSome(running)
      ? running.value
      : yield* FiberMap.run(packing, input.moveId, prepareOnce(input), { onlyIfMissing: true });
    const ended = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(LONG_STEP_ANSWER));
    if (Option.isNone(ended)) return null;
    return Exit.hasInterrupts(ended.value)
      ? yield* refuse("cancelled", "This move already ended. Start it again.")
      : yield* ended.value;
  });

  const touch = Effect.fnUntraced(function* (moveId: string, role: "source" | "target") {
    yield* sql`
      UPDATE chat_moves SET updated_at = ${DateTime.formatIso(yield* DateTime.now)}
      WHERE move_id = ${moveId} AND role = ${role}
    `;
  });

  /** While bytes flow, nobody gave the move up, however slow the line is. */
  const staysInUse =
    (moveId: string, role: "source" | "target") =>
    <A, E>(stream: Stream.Stream<A, E>): Stream.Stream<A, E> =>
      Stream.suspend(() => {
        let last: number | null = null;
        return stream.pipe(
          Stream.tap(() =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              last ??= now;
              if (now - last < TOUCH_EVERY_MS) return;
              last = now;
              yield* touch(moveId, role).pipe(Effect.ignore);
            }),
          ),
        );
      });

  const readPart: ChatMoveSide["readPart"] = (moveId, name) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const record = isMoveId(moveId) ? yield* sourceRecord(moveId) : null;
        const part = record?.detail.manifest?.parts.find((candidate) => candidate.name === name);
        if (record === null || part === undefined || record.state !== "ready") {
          return yield* refuse("cancelled", "This move already ended. Start it again.");
        }
        yield* touch(moveId, "source");
        return fileSystem.stream(partFile(moveId, name)).pipe(
          Stream.mapError(() => refuse("failed", "A file of this move could not be read.")),
          staysInUse(moveId, "source"),
        );
      }).pipe(plain("A file of this move could not be read.")),
    );

  const withSource = <A, E>(
    moveId: string,
    message: string,
    use: (
      record: MoveRecord<SourceState>,
    ) => Effect.Effect<A, E, SqlClient.SqlClient | FileSystem.FileSystem>,
  ) =>
    Effect.gen(function* () {
      const found = yield* sourceRecord(moveId);
      if (found === null) return yield* refuse("cancelled", "This computer has no such move.");
      return yield* locks.withLock(
        found.threadId,
        Effect.gen(function* () {
          const record = yield* sourceRecord(moveId);
          return yield* use(record ?? found);
        }),
      );
    }).pipe(provided, plain(message));

  /** Whether another program went on with the provider's own record of the chat. */
  const hasChanged = Effect.fnUntraced(function* (sessionFiles: Detail["sessionFiles"] = []) {
    for (const session of sessionFiles) {
      if (!(yield* fileSystem.exists(session.file))) continue;
      if ((yield* hashFile(session.file)).sha256 !== session.sha256) return true;
    }
    return false;
  });

  const seal: ChatMoveSide["seal"] = ({ moveId }) =>
    withSource(
      moveId,
      "The move could not go on.",
      Effect.fnUntraced(function* (record) {
        if (record.state === "ready") {
          const { threads: family, content, sessionFiles } = record.detail;
          if ((yield* chatContent(family)) !== content || (yield* hasChanged(sessionFiles))) {
            return yield* refuse(
              "busy",
              "The chat went on while it was being sent, so it stays where it is. Move it again.",
            );
          }
          yield* writeRecord(moveId, "source", { ...record, state: "sealed" });
        } else if (record.state !== "sealed" && record.state !== "done") {
          return yield* refuse("cancelled", "This move already ended. Start it again.");
        }
        yield* settled;
      }),
    );

  const finish: ChatMoveSide["finish"] = ({ moveId, arrival }) =>
    withSource(moveId, "The old copy of this chat could not be closed.", (record) =>
      Effect.gen(function* () {
        if (record.state === "done") return yield* settled;
        const { threads: family, content, to } = record.detail;
        const opened = record.state === "released";
        if (opened && (content === undefined || (yield* chatContent(family)) !== content)) {
          return yield* refuse(
            "both-changed",
            "The chat went on here too, so both copies stay open.",
          );
        }
        for (const threadId of family) {
          const { handoff } = (yield* openThread(threadId)) ?? { handoff: null };
          if (handoff === null || handoff?.state === "departed") continue;
          const isMine = handoff?.state === "departing" && handoff.handoffId === moveId;
          if (!isMine && !(opened && handoff === undefined)) continue;
          yield* setHandoff(threadId, moveId, "departed", handoff?.state ?? null, {
            state: "departed",
            handoffId: moveId,
            environmentId: arrival.environmentId,
            label: handoff?.label ?? to?.label ?? arrival.environmentId,
            threadId,
          });
        }
        yield* writeRecord(moveId, "source", {
          ...record,
          state: "done",
          detail: { ...record.detail, arrival },
        });
        yield* settled;
        yield* discard(folderOf(moveId));
      }),
    );

  const release: ChatMoveSide["release"] = Effect.fn("ChatMove.release")(function* ({ moveId }) {
    yield* FiberMap.remove(packing, moveId);
    const record = yield* sourceRecord(moveId);
    if (record !== null) return yield* locks.withLock(record.threadId, releaseNow(moveId));
    // Without this mark, packing that is asked for late would close the chat for nobody.
    yield* writeRecord(moveId, "source", {
      state: "released",
      threadId: ThreadId.make("unknown"),
      detail: { threads: [], history: [] },
    });
    yield* settled;
  }, plain("The chat could not be opened again on this computer."));

  /** The state of an older copy here, and whether the chat may come back over it. */
  const localCopy = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* readThread(threadId);
    if (thread === null || thread.deletedAt !== null) return "none" as const;
    return thread.handoff?.state === "departed" ? ("moved-away" as const) : ("here" as const);
  });

  const refuseChangedCopy = Effect.fnUntraced(function* (coming: {
    readonly threadId: ThreadId;
    readonly history: ReadonlyArray<string>;
  }) {
    const copy = yield* localCopy(coming.threadId);
    if (copy === "none") return null;
    if (copy === "here") {
      return yield* refuse(
        "both-changed",
        "The other computer also has an open copy of this chat. Marion never mixes two copies. Delete the copy that you do not need, then move the chat.",
      );
    }
    const departed = yield* lastDeparture(coming.threadId);
    if (departed === null || !coming.history.includes(departed.moveId)) {
      return yield* refuse(
        "both-changed",
        "The copy on this computer comes from a different move. Marion never mixes two copies.",
      );
    }
    if ((yield* chatContent(departed.detail.threads)) !== departed.detail.content) {
      return yield* refuse(
        "both-changed",
        "The chat went on in both places. Marion never mixes two copies, so it stays where it is.",
      );
    }
    if (yield* hasChanged(departed.detail.sessionFiles)) {
      return yield* refuse(
        "both-changed",
        "Someone went on with this chat in another program on this computer. Marion never mixes two copies, so it stays where it is.",
      );
    }
    return departed;
  });

  const describe: ChatMoveSide["describe"] = Effect.fn("ChatMove.describe")(
    function* ({ threadId, history, project, projectId }) {
      const found = yield* findProject(project, projectId);
      const departed = yield* lastDeparture(threadId);
      const root = departed?.detail.manifest?.root;
      const repository =
        root !== undefined && (yield* fileSystem.exists(root))
          ? root
          : (found?.workspaceRoot ?? null);
      return {
        place: yield* place,
        shape: yield* chatStoreShape(),
        copy: yield* localCopy(threadId),
        blocked: yield* refuseChangedCopy({ threadId, history }).pipe(
          Effect.as(null),
          Effect.catchIf(isChatMoveError, ({ reason, message }) =>
            Effect.succeed({ reason, message }),
          ),
        ),
        known:
          project.kind === "git" && repository !== null && (yield* handoffGit.canPack(repository))
            ? yield* MoveGit.knownCommits(repository)
            : [],
        project: found === null ? null : { id: found.id, title: found.title },
        providers: yield* providerIds,
      };
    },
    provided,
    plain("That computer could not look for the project."),
  );

  const begin: ChatMoveSide["begin"] = ({ manifest }) =>
    locks
      .withLock(
        manifest.threadId,
        Effect.gen(function* () {
          const { moveId } = manifest;
          if (!isMoveId(moveId)) return yield* refuse("failed", NO_NUMBER);
          const existing = yield* targetRecord(moveId);
          if (existing?.state === "committed" || existing?.state === "receiving") return;
          if (existing !== null) {
            return yield* refuse("cancelled", "This move was cancelled. Start it again.");
          }
          const shape = yield* chatStoreShape();
          const tables = new Set([...Object.keys(shape), ...Object.keys(manifest.shape)]);
          if ([...tables].some((table) => shape[table] !== manifest.shape[table])) {
            return yield* refuse(
              "version",
              "The two computers have different versions of Marion. Update both, then move the chat.",
            );
          }
          yield* fileSystem.makeDirectory(partsFolder(moveId), {
            recursive: true,
          });
          yield* writeRecord(moveId, "target", {
            state: "receiving",
            threadId: manifest.threadId,
            detail: { threads: manifest.threads, history: manifest.history, manifest },
          });
        }),
      )
      .pipe(provided, plain("That computer could not take the chat."));

  const writePart: ChatMoveSide["writePart"] = Effect.fn("ChatMove.writePart")(
    function* (moveId, name, body) {
      const record = isMoveId(moveId) ? yield* targetRecord(moveId) : null;
      if (record?.state === "committed") return;
      const part = record?.detail.manifest?.parts.find((candidate) => candidate.name === name);
      if (record?.state !== "receiving" || part === undefined) {
        return yield* refuse("cancelled", "This move already ended. Start it again.");
      }
      const file = partFile(moveId, name);
      const partial = `${file}.${(yield* random.uuidV4()).slice(0, 8)}.partial`;
      let received = 0;
      yield* touch(moveId, "target");
      yield* body.pipe(
        staysInUse(moveId, "target"),
        Stream.mapEffect((chunk) => {
          received += chunk.byteLength;
          return received > part.bytes
            ? Effect.fail(refuse("failed", "More arrived than was announced."))
            : Effect.succeed(chunk);
        }),
        Stream.run(fileSystem.sink(partial)),
        Effect.andThen(hashFile(partial)),
        Effect.filterOrFail(
          (hashed) => hashed.bytes === part.bytes && hashed.sha256 === part.sha256,
          () => refuse("failed", "A file did not arrive as it was sent."),
        ),
        Effect.andThen(fileSystem.rename(partial, file)),
        Effect.onError(() => fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      );
    },
    provided,
    plain("A file of this move could not be saved."),
  );

  interface Placed {
    readonly root: string;
    readonly projectId: ProjectId;
    /** Null when the chat works in the folder of the project itself. */
    readonly worktreePath: string | null;
    readonly branch: string | null;
    readonly createdProject: boolean;
    readonly replaced: ReadonlyArray<string>;
    /** New settings of AI tools that were not taken in. */
    readonly held: ReadonlyArray<string>;
  }

  const freeFolder = Effect.fnUntraced(function* (name: string) {
    const parent = folders.namedProjectsRoot;
    yield* fileSystem.makeDirectory(parent, { recursive: true });
    const clean = name.replace(/[^\p{L}\p{N}._ -]+/gu, "-").replace(/^\.+/u, "") || "project";
    for (let attempt = 1; attempt < 1000; attempt++) {
      const folder = path.join(parent, attempt === 1 ? clean : `${clean}-${attempt}`);
      const made = yield* fileSystem.makeDirectory(folder).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (made) return folder;
    }
    return yield* refuse("failed", "There is no free folder name for this project.");
  });

  const placeFiles = Effect.fnUntraced(function* (input: {
    readonly manifest: ChatMoveManifest;
    readonly chosen: ProjectId | null;
    readonly guarded: boolean;
    readonly departed: { readonly moveId: string; readonly detail: Detail } | null;
    readonly journal: FileJournal;
    readonly undo: (step: Effect.Effect<void>) => void;
    readonly remember: (change: Partial<Detail>) => Effect.Effect<void, ChatMoveError>;
  }) {
    const { manifest, departed, journal, undo, guarded } = input;
    const { moveId, work, project: wanted } = manifest;
    const before = departed === null ? null : yield* readThread(manifest.threadId);
    const oldProject = before === null ? null : yield* readProject(before.projectId);
    const oldRoot =
      before === null ? null : (before.worktreePath ?? oldProject?.workspaceRoot ?? null);
    const shared = departed?.detail.manifest?.work;
    // A folder that became a Git project there, or the other way round, does not fit over this one.
    const fits = shared === undefined || shared.kind === work.kind;
    const returns =
      fits && oldRoot !== null && oldProject !== null && (yield* fileSystem.exists(oldRoot))
        ? { root: oldRoot, project: oldProject, worktreePath: before?.worktreePath ?? null }
        : null;
    const projectHere = Effect.gen(function* () {
      const found = fits ? yield* findProject(wanted, input.chosen) : null;
      if (found === null) return null;
      const isGit = yield* handoffGit.canPack(found.workspaceRoot);
      return isGit === (work.kind === "git") ? found : null;
    });

    const createProject = Effect.fnUntraced(function* (folder: string, workspaceRoot: string) {
      const projectId = ProjectId.make(yield* random.uuidV4());
      yield* input.remember({ projectId, createdProject: projectId });
      const commandId = CommandId.make(`command:chat-move:${moveId}:project:${projectId}`);
      yield* projects.create({ commandId, projectId, title: wanted.title, workspaceRoot });
      undo(
        projects
          .delete({
            commandId: CommandId.make(`command:chat-move:${moveId}:project-undo:${projectId}`),
            projectId,
            force: true,
          })
          .pipe(Effect.andThen(discard(folder)), Effect.ignoreCause({ log: true })),
      );
      return projectId;
    });

    if (work.kind === "folder") {
      const unpack = (root: string) =>
        unpackFolder({
          root,
          archive: work.archive === null ? null : partFile(moveId, work.archive),
          files: work.files,
          shared: returns !== null && shared?.kind === "folder" ? shared.files : [],
          workFolder: path.join(folderOf(moveId), "unpacked"),
          journal,
          holdIn: guarded ? heldFolder(moveId) : null,
        });
      if (returns !== null) {
        return {
          root: returns.root,
          projectId: returns.project.id,
          worktreePath: returns.worktreePath,
          branch: null,
          createdProject: false,
          ...(yield* unpack(returns.root)),
        } satisfies Placed;
      }
      if (wanted.scratch) {
        const { projectId } = yield* folders.ensureScratchProject;
        const folder = Option.getOrNull(
          yield* folders.folderForThread({
            projectId,
            threadId: manifest.threadId,
            text: manifest.title,
          }),
        );
        if (folder === null) {
          return yield* refuse("failed", "That computer has no place for chats without a project.");
        }
        undo(discard(folder));
        yield* input.remember({ projectId, createdFolder: folder });
        return {
          root: folder,
          projectId,
          worktreePath: folder,
          branch: null,
          createdProject: false,
          ...(yield* unpack(folder)),
        } satisfies Placed;
      }
      const found = yield* projectHere;
      if (found !== null) {
        return {
          root: found.workspaceRoot,
          projectId: found.id,
          worktreePath: null,
          branch: null,
          createdProject: false,
          ...(yield* unpack(found.workspaceRoot)),
        } satisfies Placed;
      }
      const folder = yield* freeFolder(wanted.folderName);
      undo(discard(folder));
      yield* input.remember({ createdFolder: folder });
      const unpacked = yield* unpack(folder);
      return {
        root: folder,
        projectId: yield* createProject(folder, folder),
        worktreePath: null,
        branch: null,
        createdProject: true,
        ...unpacked,
      } satisfies Placed;
    }

    const bundlePath = partFile(moveId, work.bundle);
    const unpackStates = (root: string) =>
      MoveGit.unpackStates({
        root,
        moveId,
        bundle: work.states === null ? null : partFile(moveId, work.states),
        refs: work.stateRefs,
      });
    /** Checks the work that Git just wrote, and puts the settings of AI tools back. */
    const settleWork = Effect.fnUntraced(function* (place: {
      readonly top: string;
      readonly root: string;
      readonly base: string | null;
    }) {
      yield* stayInside(place.top, place.root);
      if (!guarded) return [];
      const known = shared?.kind === "git" ? shared.tree : place.base;
      const { held, giveBack } = yield* MoveGit.holdSettings({
        root: place.top,
        base: known,
        came: work.snapshot,
        folder: heldFolder(moveId),
      });
      undo(giveBack);
      return held;
    });
    const inWorktree = Effect.fnUntraced(function* (target: Project) {
      const settings = yield* settingsService.getSettings;
      const parent = resolveWorktreesDirectory(
        settings.worktreesDirectory,
        config.worktreesDir,
        path,
        home,
      );
      if (parent === null) {
        return yield* refuse(
          "failed",
          "The place for working copies is not usable there. Fix it in Settings → Storage.",
        );
      }
      const placeWorktree = Effect.fnUntraced(function* (branch: string | null) {
        const name = (branch ?? "").replace(/\//gu, "-").trim().replace(/^\.+$/u, "") || "chat";
        const preferred = path.join(parent, path.basename(target.workspaceRoot), name);
        const worktree = (yield* fileSystem.exists(preferred))
          ? `${preferred}-${moveId.slice(0, 8)}`
          : preferred;
        yield* input.remember({
          worktree: { repository: target.workspaceRoot, path: worktree },
        });
        const applied = yield* handoffGit
          .apply({
            repoRoot: target.workspaceRoot,
            worktreePath: worktree,
            handoffId: moveId,
            bundlePath,
            branch,
            tip: work.tip,
            snapshot: work.snapshot,
            submodules: resolveProjectSettings(settings, target.id).settings.worktreeSubmodules,
          })
          .pipe(bigSteps);
        undo(applied.undo);
        return { worktree, branch: applied.branch };
      });
      const applied = yield* placeWorktree(work.branch).pipe(
        Effect.catchTags({
          HandoffBranchCheckedOutError: () =>
            placeWorktree(`${work.branch}-moved-${moveId.slice(0, 8)}`),
          HandoffBranchDivergedError: () =>
            placeWorktree(`${work.branch}-moved-${moveId.slice(0, 8)}`),
        }),
        Effect.catchTag("HandoffGitStepError", (error) =>
          Effect.fail(refuse("failed", error.message)),
        ),
      );
      const root = work.prefix === "" ? applied.worktree : path.join(applied.worktree, work.prefix);
      yield* unpackStates(applied.worktree);
      const held = yield* settleWork({
        top: applied.worktree,
        root,
        base: yield* MoveGit.treeOf(target.workspaceRoot),
      });
      return {
        root,
        projectId: target.id,
        worktreePath: root,
        branch: applied.branch,
        createdProject: false,
        replaced: [],
        held,
      } satisfies Placed;
    });

    if (returns !== null && shared?.kind === "git") {
      const states = [...(departed?.detail.places ?? []), { tip: shared.tip, tree: shared.tree }];
      const after = { tip: work.tip, tree: work.tree };
      if (departed !== null) {
        const record = yield* sourceRecord(departed.moveId);
        if (record !== null) {
          yield* writeRecord(departed.moveId, "source", {
            ...record,
            detail: { ...record.detail, places: [after, ...(record.detail.places ?? [])] },
          });
        }
      }
      for (const from of states) {
        const advanced = yield* handoffGit
          .advance({
            cwd: returns.root,
            handoffId: moveId,
            bundlePath,
            branch: work.branch,
            tip: work.tip,
            snapshot: work.snapshot,
            from,
            leaveBehind: isPrivateFile,
          })
          .pipe(bigSteps);
        if (advanced === null) continue;
        undo(advanced.undo);
        yield* unpackStates(returns.root);
        const { topLevel } = yield* MoveGit.describeRepository(returns.root);
        const held = yield* settleWork({ top: topLevel, root: returns.root, base: shared.tree });
        return {
          root: returns.root,
          projectId: returns.project.id,
          worktreePath: returns.worktreePath,
          branch: advanced.branch,
          createdProject: false,
          replaced: [],
          held,
        } satisfies Placed;
      }
    }
    const target = returns?.project ?? (yield* projectHere);
    if (target !== null) {
      yield* input.remember({ projectId: target.id });
      return yield* inWorktree(target);
    }
    const folder = yield* freeFolder(wanted.folderName);
    undo(discard(folder));
    yield* input.remember({ createdFolder: folder });
    const base = yield* MoveGit.createRepository({
      folder,
      bundle: bundlePath,
      moveId,
      branch: work.branch,
      tip: work.tip,
      remoteUrl: wanted.remoteUrl,
    });
    const root = work.prefix === "" ? folder : path.join(folder, work.prefix);
    const advanced = yield* handoffGit
      .advance({
        cwd: folder,
        handoffId: moveId,
        bundlePath,
        branch: null,
        tip: work.tip,
        snapshot: work.snapshot,
        from: base,
      })
      .pipe(bigSteps);
    const projectId = yield* createProject(folder, root);
    if (advanced === null) {
      const created = yield* readProject(projectId);
      if (created === null) return yield* refuse("failed", "The project could not be created.");
      return { ...(yield* inWorktree(created)), createdProject: true };
    }
    yield* unpackStates(folder);
    const held = yield* settleWork({ top: folder, root, base: null });
    return {
      root,
      projectId,
      worktreePath: null,
      branch: work.branch,
      createdProject: true,
      replaced: [],
      held,
    } satisfies Placed;
  });

  const placeSessions = Effect.fnUntraced(function* (input: {
    readonly manifest: ChatMoveManifest;
    readonly settings: ServerSettings;
    readonly root: string;
    readonly journal: FileJournal;
  }) {
    const { manifest, journal } = input;
    const notes: Array<ChatMoveLeft> = [];
    const replaced: Array<string> = [];
    const asLeft = new Map(
      ((yield* lastDeparture(manifest.threadId))?.detail.sessionFiles ?? []).map(
        ({ file, sha256 }) => [file, sha256] as const,
      ),
    );
    const root = yield* fileSystem.realPath(input.root);
    for (const session of manifest.sessions) {
      const folder = yield* sessionHome(input.settings, session.driver, session.instanceId);
      const target =
        folder === null
          ? null
          : yield* sessionTarget({
              home: folder,
              driver: session.driver,
              path: session.path,
              root,
            });
      if (target === null) {
        notes.push({
          what: "The memory of the AI for this chat",
          why: `The account “${session.instanceId}” is not set up here. The chat goes on with a summary.`,
        });
        continue;
      }
      const expected = manifest.parts.find((part) => part.name === session.part)?.sha256;
      if (yield* fileSystem.exists(target)) {
        const here = (yield* hashFile(target)).sha256;
        if (here === expected) continue;
        if (asLeft.get(target) !== here) replaced.push(target);
      }
      yield* journal.place(partFile(manifest.moveId, session.part), target, 0o600);
    }
    for (const attachment of manifest.attachments) {
      const target = path.join(config.attachmentsDir, attachment.path);
      if (path.dirname(target) !== config.attachmentsDir) {
        return yield* refuse("failed", "An attachment of this chat has no valid name.");
      }
      if (yield* fileSystem.exists(target)) continue;
      yield* journal.place(partFile(manifest.moveId, attachment.part), target, 0o600);
    }
    return { notes, replaced };
  });

  const storeRows = Effect.fnUntraced(function* (input: {
    readonly manifest: ChatMoveManifest;
    readonly placed: Placed;
    readonly arrival: ChatMoveArrival;
    readonly guarded: boolean;
  }) {
    const { manifest, placed, guarded } = input;
    const { moveId } = manifest;
    const now = yield* DateTime.now;
    const older = new Map(
      yield* Effect.forEach(manifest.threads, (threadId) =>
        readThread(threadId).pipe(Effect.map((thread) => [String(threadId), thread] as const)),
      ),
    );
    const scopes = new Map(
      (yield* sql<{ scope_id: string; cwd: string }>`
        SELECT scope_id, json_extract(payload_json, '$.cwd') AS cwd
        FROM orchestration_v2_projection_checkpoint_scopes
        WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(manifest.threads)}))
      `).map(({ scope_id: id, cwd }) => [id, cwd] as const),
    );
    const nowhere = path.join(folderOf(moveId), "not-here");
    /** A folder outside the chat means nothing here, and a rewind would write into it. */
    const moveFolder = (folder: string, before: string = nowhere) => {
      if (folder === manifest.root) return placed.root;
      const inner = path.relative(manifest.root, path.resolve(manifest.root, folder));
      const isInside =
        folder.startsWith(`${manifest.root}/`) && inner !== "" && inner.split("/")[0] !== "..";
      return isInside ? path.join(placed.root, inner) : before;
    };
    const settings = yield* settingsService.getSettings;
    const usual = resolveProjectSettings(settings, placed.projectId).settings.defaultRuntimeMode;
    /** What the owner allowed here goes on. The other computer can only ask for less. */
    const permissions = (
      thread: Readonly<Record<string, unknown>>,
      copy: Effect.Success<ReturnType<typeof readThread>> | undefined,
    ) => {
      const mode = decodeMode(thread.runtimeMode);
      const ceiling = copy?.runtimeMode ?? usual;
      const recovery = thread.limitRecovery;
      return {
        runtimeMode: isRuntimeModeAbove(mode, ceiling) ? ceiling : mode,
        toolOverrides: copy?.toolOverrides,
        ...(typeof recovery === "object" && recovery !== null
          ? { limitRecovery: { ...recovery, autoResume: false } }
          : {}),
      };
    };
    const changeWith =
      (support: boolean) => (table: string, row: Record<string, string | number | null>) => {
        if (typeof row.payload_json !== "string") return row;
        if (table === "orchestration_v2_projection_threads") {
          const { handoff: _handoff, ...payload } = parseRow(row.payload_json);
          const main = row.thread_id === manifest.threadId;
          const copy = older.get(String(row.thread_id));
          const same = payload.worktreePath === null || payload.worktreePath === manifest.root;
          const keep = !main && !support && copy != null && copy.worktreePath !== null && !same;
          const deletedAt = support ? DateTime.formatIso(now) : payload.deletedAt;
          const allowed = guarded ? permissions(payload, copy ?? undefined) : null;
          return {
            ...row,
            ...(allowed === null ? {} : { runtime_mode: allowed.runtimeMode }),
            project_id: placed.projectId,
            deleted_at: support ? DateTime.formatIso(now) : (row.deleted_at ?? null),
            payload_json: encodeRow({
              ...payload,
              projectId: placed.projectId,
              worktreePath: keep ? copy.worktreePath : placed.worktreePath,
              ...(main ? { branch: placed.branch } : {}),
              ...("guestShare" in payload ? { guestShare: null } : {}),
              ...allowed,
              deletedAt,
            }),
          };
        }
        if (table === "orchestration_v2_projection_provider_sessions") {
          const { startupPhase: _phase, ...payload } = parseRow(row.payload_json);
          return {
            ...row,
            status: "stopped",
            payload_json: encodeRow({
              ...payload,
              status: "stopped",
              cwd: moveFolder(String(payload.cwd)),
            }),
          };
        }
        if (table === "orchestration_v2_projection_checkpoint_scopes") {
          const payload = parseRow(row.payload_json);
          return {
            ...row,
            payload_json: encodeRow({
              ...payload,
              cwd: moveFolder(String(payload.cwd), scopes.get(String(row.scope_id))),
            }),
          };
        }
        if (support && table === "orchestration_v2_projection_runs" && row.completed_at === null) {
          const completedAt = DateTime.formatIso(now);
          return {
            ...row,
            status: "interrupted",
            completed_at: completedAt,
            payload_json: encodeRow({
              ...parseRow(row.payload_json),
              status: "interrupted",
              queuePosition: null,
              completedAt,
            }),
          };
        }
        if (
          support &&
          table === "orchestration_v2_projection_runtime_requests" &&
          row.status === "pending"
        ) {
          const resolvedAt = DateTime.formatIso(now);
          return {
            ...row,
            status: "cancelled",
            resolved_at: resolvedAt,
            payload_json: encodeRow({
              ...parseRow(row.payload_json),
              status: "cancelled",
              resolvedAt,
            }),
          };
        }
        if (table === "orchestration_v2_projection_turn_items" && row.type === "mac_step") {
          const payload = parseRow(row.payload_json);
          if (payload.stepStatus !== "waiting") return row;
          return {
            ...row,
            status: "cancelled",
            payload_json: encodeRow({
              ...payload,
              status: "cancelled",
              stepStatus: "cancelled",
              completedAt: DateTime.formatIso(now),
            }),
          };
        }
        return row;
      };
    yield* eventSink.adoptThreads({
      threadIds: manifest.threads,
      store: Effect.gen(function* () {
        const current = yield* targetRecord(moveId);
        if (current?.state !== "placing" || stopped.has(moveId)) {
          return yield* refuse("cancelled", "This move was cancelled.");
        }
        for (const { threadId, rows } of manifest.sources) {
          const [support] = yield* sql<{ found: number }>`
            SELECT 1 AS found FROM chat_moves
            WHERE move_id = ${`support:${threadId}`} AND role = 'support'
          `;
          if ((yield* readThread(threadId)) !== null && support === undefined) continue;
          yield* replaceChatRows({
            file: partFile(moveId, rows),
            replace: [threadId],
            change: changeWith(true),
          });
          yield* writeRecord(`support:${threadId}`, "support", {
            state: "support",
            threadId,
            detail: { threads: [threadId], history: [] },
          });
        }
        yield* replaceChatRows({
          file: partFile(moveId, manifest.rows),
          replace: manifest.threads,
          change: changeWith(false),
        });
        yield* sql`
          DELETE FROM chat_moves WHERE role = 'support'
            AND thread_id IN (SELECT value FROM json_each(${encodeIds(manifest.threads)}))
        `;
        yield* writeRecord(moveId, "target", {
          ...current,
          state: "committed",
          detail: { ...current.detail, arrival: input.arrival, projectId: placed.projectId },
        });
        return yield* Effect.forEach(manifest.threads, (threadId) =>
          projections.getThreadProjection(threadId).pipe(
            Effect.map(({ thread }): OrchestrationV2DomainEvent => ({
              id: EventId.make(`${MOVED_IN_EVENT_PREFIX}${moveId}:${threadId}`),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: thread,
            })),
          ),
        );
      }).pipe(provided),
    });
  });

  /** The chat is here now. A caller hears that only when a power loss cannot undo it. */
  const committed = settled.pipe(
    Effect.tapError((cause) => Effect.logWarning("chat-move.not-settled", { cause })),
    Effect.mapError(() =>
      refuse("unreachable", "That computer could not write to its disk. Marion tries again."),
    ),
  );

  const untouched = ({
    worktree: _worktree,
    createdFolder: _folder,
    createdProject: _project,
    ...detail
  }: Detail): Detail => detail;

  /** Undoes a commit that was cut off, so that the files here are as they were before it. */
  const takeBack = Effect.fnUntraced(function* (moveId: string) {
    const record = yield* targetRecord(moveId);
    if (record?.state !== "placing") return;
    if (!(yield* undoJournal(safetyFolder(moveId)))) {
      return yield* refuse(
        "failed",
        `Some files could not be put back. Their older versions are in ${safetyFolder(moveId)}.`,
      );
    }
    const { worktree, createdFolder, createdProject } = record.detail;
    if (worktree !== undefined && (yield* fileSystem.exists(worktree.path))) {
      yield* MoveGit.removeWorktree(worktree.repository, worktree.path);
    }
    if (createdProject !== undefined && (yield* readProject(createdProject)) !== null) {
      yield* projects.delete({
        commandId: CommandId.make(`command:chat-move:${moveId}:project-undo:${createdProject}`),
        projectId: createdProject,
        force: true,
      });
    }
    if (createdFolder !== undefined) yield* discard(createdFolder);
    yield* writeRecord(moveId, "target", {
      ...record,
      state: "receiving",
      detail: untouched(record.detail),
    });
    yield* discard(safetyFolder(moveId));
  });

  /** Every chat that arrives must be new here, or be the copy that left with this chat. */
  const refuseOtherChats = Effect.fnUntraced(function* (
    manifest: ChatMoveManifest,
    departed: { readonly detail: Detail } | null,
  ) {
    const { threadId, threads: family, sources } = manifest;
    const own = new Set<string>([
      threadId,
      ...(departed?.detail.threads ?? []),
      ...(yield* chatFamily(threadId)),
    ]);
    const incoming = new Set<string>(family);
    const isOwn = Effect.fnUntraced(function* (id: ThreadId) {
      if (own.has(id)) return true;
      const thread = yield* readThread(id);
      if (thread === null) return true;
      const [support] = yield* sql`
        SELECT 1 FROM chat_moves WHERE move_id = ${`support:${id}`} AND role = 'support'
      `;
      return support !== undefined;
    });
    const all = yield* Effect.forEach(family, isOwn);
    if (
      family[0] !== threadId ||
      incoming.size !== family.length ||
      !all.every(Boolean) ||
      sources.some((source) => incoming.has(source.threadId))
    ) {
      return yield* refuse(
        "refused",
        "What arrived would change another chat on this computer. The chat stays where it is.",
      );
    }
  });

  const commitOnce = Effect.fnUntraced(function* (
    moveId: string,
    chosen: ProjectId | null,
    guarded: boolean,
  ) {
    yield* takeBack(moveId);
    const found = yield* targetRecord(moveId);
    if (found?.state === "committed" && found.detail.arrival !== undefined) {
      yield* committed;
      return found.detail.arrival;
    }
    const manifest = found?.detail.manifest;
    if (found === null || found.state !== "receiving" || manifest === undefined) {
      return yield* refuse("cancelled", "This move already ended. Start it again.");
    }
    for (const part of manifest.parts) {
      const arrived = yield* hashFile(partFile(moveId, part.name)).pipe(Effect.option);
      if (Option.isNone(arrived) || arrived.value.sha256 !== part.sha256) {
        return yield* refuse("failed", "Not all files of this chat have arrived.");
      }
    }
    const departed = yield* refuseChangedCopy(manifest);
    yield* refuseOtherChats(manifest, departed);
    const undo: Array<Effect.Effect<void>> = [];
    let restored = true;
    const undoAll = Effect.suspend(() =>
      Effect.forEach(undo.toReversed(), (step) => step, { discard: true }),
    );
    let detail: Detail = found.detail;
    const remember = (change: Partial<Detail>) => {
      detail = { ...detail, ...change };
      return writeRecord(moveId, "target", { ...found, state: "placing", detail }).pipe(
        plain("The move could not be written down."),
      );
    };
    yield* remember({});
    yield* settled;
    return yield* Effect.gen(function* () {
      const journal = yield* openJournal(safetyFolder(moveId));
      undo.push(
        journal.undo.pipe(
          Effect.map((done) => {
            restored = done;
          }),
        ),
      );
      const placed = yield* placeFiles({
        manifest,
        chosen,
        guarded,
        departed,
        journal,
        undo: (step) => undo.push(step),
        remember,
      });
      const { notes, replaced: oldSessions } = yield* placeSessions({
        manifest,
        settings: yield* settingsService.getSettings,
        root: placed.root,
        journal,
      });
      const replaced = [...placed.replaced, ...oldSessions];
      yield* journal.settle;
      if (manifest.work.kind === "git") {
        const { tip, snapshot } = manifest.work;
        const top = (yield* MoveGit.describeRepository(placed.root)).topLevel;
        yield* Effect.forEach(
          yield* MoveGit.uncommittedFiles(top, tip, snapshot),
          (file) => syncFile(path.join(top, file)).pipe(Effect.ignore),
          { concurrency: 8, discard: true },
        );
      }
      const arrival: ChatMoveArrival = {
        environmentId: (yield* place).environmentId,
        threadId: manifest.threadId,
        projectId: placed.projectId,
        root: placed.root,
        branch: placed.branch,
        replaced,
        replacedIn: replaced.length === 0 ? null : safetyFolder(moveId),
        createdProject: placed.createdProject,
        notes:
          placed.held.length === 0 ? notes : [...notes, heldNote(placed.held, heldFolder(moveId))],
      };
      yield* storeRows({ manifest, placed, arrival, guarded });
      yield* committed;
      yield* discard(partsFolder(moveId));
      if (arrival.replacedIn === null && placed.held.length === 0) {
        yield* discard(folderOf(moveId));
      }
      return arrival;
    }).pipe(
      Effect.onError(() =>
        Effect.gen(function* () {
          const now = yield* targetRecord(moveId);
          if (now?.state !== "placing") return;
          yield* undoAll;
          if (!restored) return;
          yield* writeRecord(moveId, "target", {
            ...now,
            state: "receiving",
            detail: untouched(now.detail),
          });
          yield* discard(safetyFolder(moveId));
        }).pipe(Effect.ignoreCause({ log: true })),
      ),
    );
  });

  /** Placing goes on by itself, because a large project can need longer than a line stays open. */
  const commit: ChatMoveSide["commit"] = Effect.fn("ChatMove.commit")(
    function* ({ moveId, projectId, guarded = false }) {
      const record = yield* targetRecord(moveId);
      if (record === null) return yield* refuse("cancelled", "This computer has no such move.");
      const fiber = yield* FiberMap.run(
        placing,
        moveId,
        // A caller that goes away must not leave the files half placed.
        locks
          .withLock(record.threadId, commitOnce(moveId, projectId, guarded))
          .pipe(
            Effect.uninterruptible,
            provided,
            plain("The chat could not be opened there. It stays where it is."),
          ),
        { onlyIfMissing: true },
      );
      const ended = yield* Fiber.await(fiber).pipe(Effect.timeoutOption(LONG_STEP_ANSWER));
      return Option.isNone(ended) ? null : yield* ended.value;
    },
    provided,
    plain("The chat could not be opened there. It stays where it is."),
  );

  const statusOf = (record: MoveRecord<TargetState> | null): ChatMoveStatus => ({
    state: record === null ? "none" : record.state === "placing" ? "receiving" : record.state,
    arrival: record?.detail.arrival ?? null,
    ...(record?.detail.keptIn === undefined ? {} : { keptIn: record.detail.keptIn }),
  });

  const status: ChatMoveSide["status"] = ({ moveId }) =>
    targetRecord(moveId).pipe(
      Effect.tap((record) => (record?.state === "committed" ? committed : Effect.void)),
      Effect.map(statusOf),
      plain("The move could not be read."),
    );

  const cancel: ChatMoveSide["cancel"] = Effect.fn("ChatMove.cancel")(
    function* ({ moveId }) {
      stopped.add(moveId);
      const found = yield* targetRecord(moveId);
      const settle = Effect.gen(function* () {
        const undone = yield* takeBack(moveId).pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("chat-move.not-taken-back", { moveId, cause }).pipe(Effect.as(false)),
          ),
        );
        const record = yield* targetRecord(moveId);
        if (record?.state === "committed") {
          yield* committed;
          return statusOf(record);
        }
        const keptIn = undone ? record?.detail.keptIn : safetyFolder(moveId);
        const cancelled = {
          state: "cancelled" as const,
          threadId: record?.threadId ?? ThreadId.make("unknown"),
          detail: { threads: [], history: [], ...(keptIn === undefined ? {} : { keptIn }) },
        };
        yield* writeRecord(moveId, "target", cancelled);
        yield* settled;
        yield* discard(keptIn === undefined ? folderOf(moveId) : partsFolder(moveId));
        return statusOf(cancelled);
      });
      return yield* found === null ? settle : locks.withLock(found.threadId, settle);
    },
    provided,
    plain("The move could not be cancelled there."),
  );

  const follow: ChatMove["Service"]["follow"] = Effect.fn("ChatMove.follow")(function* ({
    moveId,
    threadId,
    to,
  }) {
    const here = yield* place;
    if (to.environmentId === here.environmentId) return;
    const family = (yield* lastDeparture(threadId))?.detail.threads ?? [];
    for (const member of family) {
      const thread = yield* readThread(member);
      if (thread?.handoff?.state !== "departed") continue;
      yield* setHandoff(member, moveId, "follow", "departed", {
        ...thread.handoff,
        environmentId: to.environmentId,
        label: to.label,
      });
    }
  }, plain("The old copy still names the previous computer."));

  const each = Effect.fnUntraced(function* <E>(
    query: Statement.Statement<{ readonly move_id: string }>,
    settle: (moveId: string) => Effect.Effect<unknown, E>,
  ) {
    for (const { move_id: moveId } of yield* query) {
      yield* settle(moveId).pipe(Effect.ignoreCause({ log: true }));
    }
  });

  const giveUpOld = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const idle = DateTime.formatIso(DateTime.subtract(now, { minutes: RELEASE_AFTER_MINUTES }));
    const old = DateTime.formatIso(DateTime.subtract(now, { hours: DELETE_ARRIVING_AFTER_HOURS }));
    yield* each(
      sql<{ move_id: string }>`SELECT move_id FROM chat_moves
        AS mine WHERE role = 'source' AND state = 'ready' AND updated_at < ${idle}
          AND NOT EXISTS (SELECT 1 FROM chat_moves AS lead
            WHERE lead.move_id = mine.move_id AND lead.role = 'broker'
              AND lead.state NOT IN ('done', 'failed', 'cancelled'))`,
      (moveId) => release({ moveId }),
    );
    yield* each(
      sql<{ move_id: string }>`SELECT move_id FROM chat_moves
        WHERE role = 'target' AND state = 'receiving' AND updated_at < ${old}`,
      (moveId) => cancel({ moveId }),
    );
  });

  const start: ChatMove["Service"]["start"] = Effect.fn("ChatMove.start")(
    function* () {
      yield* each(
        sql<{
          move_id: string;
        }>`SELECT move_id FROM chat_moves WHERE role = 'target' AND state = 'placing'`,
        (moveId) => takeBack(moveId).pipe(provided),
      );
      yield* each(
        sql<{ move_id: string }>`SELECT move_id FROM chat_moves
        WHERE role = 'source' AND state = 'preparing'`,
        (moveId) => release({ moveId }),
      );
      yield* each(
        sql<{ move_id: string }>`SELECT move_id FROM chat_moves
        WHERE role = 'source' AND state = 'ready'`,
        (moveId) => touch(moveId, "source"),
      );
      yield* Stream.tick("5 minutes").pipe(
        Stream.runForEach(() => giveUpOld.pipe(Effect.ignoreCause({ log: true }))),
        Effect.forkScoped,
      );
    },
    Effect.ignoreCause({ log: true }),
  );

  return ChatMove.of({
    check,
    prepare: numbered(prepare),
    readPart,
    seal: numbered(seal),
    finish: numbered(finish),
    release: numbered(release),
    describe,
    begin,
    writePart,
    commit: numbered(commit),
    status: numbered(status),
    cancel: numbered(cancel),
    follow,
    start,
  });
});

export const layer = Layer.effect(ChatMove, make);
