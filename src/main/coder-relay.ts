import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentProviderId } from "@marion/contracts/agent-providers";
import type { AccountSessionUsage, AgentCompaction } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Fiber, Result, Semaphore } from "effect";
import { builderRunCompactionTokens } from "../backend/agent/bot-compaction";
import { builderInstructions, readBuilderSkills } from "../backend/agent/builder-skills";
import { coderFileMatches } from "../backend/agent/coder-file-evidence";
import {
  builderEngineProviders,
  CODER_DEFAULTS,
  CODER_PROVIDERS,
  type CoderRunnerProvider,
  coderEffortFor,
  coderRunnerProvider,
  MARION_CODE_PROVIDERS,
  marionCodeBuilderModel,
} from "../backend/agent/coder-relay-rules";
import { withPlanLimit } from "../backend/agent/coder-usage-meter";
import { isLoopback, ollamaCloudModel } from "../backend/agent/local-model-load";
import type {
  CoderContinuation,
  CoderFinished,
  CoderHost,
  CoderRecovery,
  CoderRunReport,
  CoderRunStart,
  CoderRunUsage,
  ParkedCoderRequest,
  ResumedCoderRun,
} from "../backend/agent/personal-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { endWorkRun, startWorkRun } from "../backend/agent/work-run-cards";
import type { HostMemory } from "../backend/host-memory";
import { noteOllamaModel } from "../backend/ollama-activity";
import type { OllamaServerCheck } from "../backend/ollama-server";
import { CoderFolderTurns } from "./coder-folder-turns";
import { type CoderRecoveryEntry, type CoderRecoveryState, decodeCoderRecovery } from "./coder-recovery";
import {
  type BuilderThreadIndex,
  type BuilderThreadOrigin,
  builderWorktreeBranch,
  decodeThreadIndex,
  folderThreadKey,
  type KnownBuilderThread,
  limitBuilderThreads,
  newestWorktreeThread,
  usedWorktree,
  worktreeThreadKey,
  worktreeThreadOfRun,
} from "./marion-code/builder-thread-index";
import {
  type BuilderThreadOutcome,
  type BuilderThreadRunner,
  builderStallTimeoutMs,
  type ForeignBuilderRun,
} from "./marion-code/builder-thread-runs";
import { cleanBuilderWorktree } from "./marion-code/builder-worktree-cleanup";
import {
  type MarionCodeClient,
  type MarionCodeRequestFailed,
  marionCodeHostOptions,
} from "./marion-code/marion-code-client";
import { ParkedCoderRequests } from "./parked-coder-requests";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const CODER_FOLDERS_FILE = "marion-coder-folders-v1.json";
const CODER_THREADS_FILE = "marion-coder-threads-v1.json";

const ERROR_LIMIT = 500;
const APPROVED_FOLDER_LIMIT = 200;
const CODER_SESSION_LIMIT = 200;
const WATCHED_THREAD_LIMIT = 12;
const NEW_THREAD_NOTICE_ID = "marion-agent-new-thread";
const NEW_THREAD_NOTICE = "The old Builder session cannot continue. A new Marion Code thread started.";

const logger = createMarionLogger("coder-relay");

interface CoderFolderApprovals {
  folders: Record<string, string[]>;
}

function decodeApprovals(parsed: unknown): CoderFolderApprovals | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.folders)) return null;
  const folders: Record<string, string[]> = {};
  for (const [agentId, list] of Object.entries(parsed.folders))
    if (Array.isArray(list)) folders[agentId] = list.filter(isString).slice(0, APPROVED_FOLDER_LIMIT);
  return { folders };
}

interface CoderSessionCheckpoints {
  sessions: Record<string, string>;
}

function decodeSessionCheckpoints(parsed: unknown): CoderSessionCheckpoints | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.sessions)) return null;
  const entries = Object.entries(parsed.sessions)
    .filter((entry): entry is [string, string] => {
      const [key, session] = entry;
      return /^[a-f0-9]{64}$/u.test(key) && isString(session) && /^[a-z0-9][a-z0-9_-]{0,255}$/iu.test(session);
    })
    .slice(-CODER_SESSION_LIMIT);
  return { sessions: Object.fromEntries(entries) };
}

export type BuilderResume = (agentId: string, recovery: CoderRecovery) => ResumedCoderRun | null;

export type BuilderReport = (agentId: string, recovery: CoderRecovery) => Effect.Effect<void, ToolOperationFailed>;

export interface CoderRelayOptions {
  path: string;
  threads: BuilderThreadRunner;
  prepare?: (() => Effect.Effect<void, ToolOperationFailed>) | undefined;
  commandAvailable?: ((command: string) => Effect.Effect<boolean>) | undefined;
  ollamaServer?: (() => Effect.Effect<OllamaServerCheck>) | undefined;
  localMemory?: (() => LocalMemory) | undefined;
  providerInstance?:
    | ((agentId: string, provider: CoderRunnerProvider) => Effect.Effect<string, MarionCodeRequestFailed>)
    | undefined;
  compactionWindowTokens?: (() => number | null) | undefined;
  agentCompaction?: ((agentId: string) => AgentCompaction | undefined) | undefined;
  offProviders?: (() => readonly AgentProviderId[]) | undefined;
  hiddenProviders?: (() => readonly AgentProviderId[]) | undefined;
  runEnded?: (() => void) | undefined;
  planUsage?: ((provider: AgentProviderId) => Effect.Effect<AccountSessionUsage | null>) | undefined;
  stallTimeoutMs?: (() => number) | undefined;
  report?: BuilderReport | undefined;
  resume?: BuilderResume | undefined;
  fullAccess?: () => boolean;
  finished?: (run: CoderRunStart, report: CoderRunReport, startedAt: number) => void;
  builderSkillsDirectory?: string | undefined;
}

type LocalMemory = Pick<HostMemory, "level" | "noteWaiting" | "subscribe">;

interface WorktreeBase {
  baseRef: string;
  baseCommit: string | null;
}

interface ActiveRun {
  runId: string;
  agentId: string;
  folder: string;
  controller: AbortController;
  provider: CoderRunStart["provider"];
  stoppedByOwner: boolean;
  threadId: string | null;
  usesLocalModel: boolean;
}

function worktreeBase(folder: string): Promise<WorktreeBase | null> {
  const read = (args: readonly string[]) =>
    new Promise<string | null>((resolve) => {
      execFile("git", ["-C", folder, ...args], { timeout: 15_000 }, (error, stdout) =>
        resolve(error ? null : stdout.trim() || null),
      );
    });
  return Promise.all([read(["rev-parse", "--abbrev-ref", "HEAD"]), read(["rev-parse", "HEAD"])]).then(
    ([branch, baseCommit]) => {
      const baseRef = branch === null || branch === "HEAD" ? baseCommit : branch;
      return baseRef === null ? null : { baseRef, baseCommit };
    },
  );
}

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export class CoderRelay implements CoderHost {
  readonly waiting: ParkedCoderRequests;
  readonly #approvals: PreferenceStore<CoderFolderApprovals>;
  readonly #checkpoints: PreferenceStore<CoderSessionCheckpoints>;
  readonly #threadIndex: PreferenceStore<BuilderThreadIndex>;
  readonly #recovery: PreferenceStore<CoderRecoveryState>;
  readonly #threads: BuilderThreadRunner;
  readonly #prepare: () => Effect.Effect<void, ToolOperationFailed>;
  readonly #commandAvailable: (command: string) => Effect.Effect<boolean>;
  readonly #ollamaServer: (() => Effect.Effect<OllamaServerCheck>) | undefined;
  readonly #localMemory: (() => LocalMemory) | undefined;
  readonly #providerInstance: (
    agentId: string,
    provider: CoderRunnerProvider,
  ) => Effect.Effect<string, MarionCodeRequestFailed>;
  readonly #compactionWindowTokens: () => number | null;
  readonly #agentCompaction: (agentId: string) => AgentCompaction | undefined;
  readonly #offProviders: () => readonly AgentProviderId[];
  readonly #hiddenProviders: () => readonly AgentProviderId[];
  readonly #runEnded: () => void;
  readonly #planUsage: (provider: AgentProviderId) => Effect.Effect<AccountSessionUsage | null>;
  readonly #stallTimeoutMs: () => number;
  readonly #report: BuilderReport | undefined;
  readonly #resume: BuilderResume | undefined;
  readonly #finished: CoderRelayOptions["finished"];
  readonly #fullAccess: () => boolean;
  readonly #builderSkillsDirectory: string | undefined;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #shutdown = new AbortController();
  readonly #watchers = new Map<string, { close(): void }>();
  readonly #folderTurns = new CoderFolderTurns();
  readonly #cleanup = Semaphore.makeUnsafe(1);
  #disposed = false;

  constructor(options: CoderRelayOptions) {
    this.waiting = new ParkedCoderRequests(join(dirname(options.path), "marion-coder-waiting-v1.json"));
    this.#approvals = new PreferenceStore({
      path: options.path,
      defaultValue: { folders: {} },
      decode: decodeApprovals,
    });
    this.#checkpoints = new PreferenceStore({
      path: join(dirname(options.path), "marion-coder-sessions-v1.json"),
      defaultValue: { sessions: {} },
      decode: decodeSessionCheckpoints,
    });
    this.#threadIndex = new PreferenceStore({
      path: join(dirname(options.path), CODER_THREADS_FILE),
      defaultValue: { threads: {} },
      decode: decodeThreadIndex,
    });
    this.#recovery = new PreferenceStore({
      path: join(dirname(options.path), "marion-coder-recovery-v1.json"),
      defaultValue: { runs: {} },
      decode: decodeCoderRecovery,
    });
    this.#threads = options.threads;
    this.#prepare = options.prepare ?? (() => Effect.void);
    this.#commandAvailable = options.commandAvailable ?? (() => Effect.succeed(true));
    this.#ollamaServer = options.ollamaServer;
    this.#localMemory = options.localMemory;
    this.#providerInstance =
      options.providerInstance ?? ((_agentId, provider) => Effect.succeed(MARION_CODE_PROVIDERS[provider].instanceId));
    this.#compactionWindowTokens = options.compactionWindowTokens ?? (() => null);
    this.#agentCompaction = options.agentCompaction ?? (() => undefined);
    this.#offProviders = options.offProviders ?? (() => []);
    this.#hiddenProviders = options.hiddenProviders ?? (() => []);
    this.#runEnded = options.runEnded ?? (() => undefined);
    this.#planUsage = options.planUsage ?? (() => Effect.succeed(null));
    this.#stallTimeoutMs = options.stallTimeoutMs ?? (() => builderStallTimeoutMs());
    this.#report = options.report;
    this.#resume = options.resume;
    this.#finished = options.finished;
    this.#fullAccess = options.fullAccess ?? (() => false);
    this.#builderSkillsDirectory = options.builderSkillsDirectory;
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#approvals
      .load()
      .pipe(
        Effect.andThen(this.waiting.load()),
        Effect.andThen(this.#recovery.load()),
        Effect.andThen(
          this.#checkpoints
            .load()
            .pipe(
              Effect.catch((failure) =>
                Effect.sync(() => logger.warn("Could not load coder session checkpoints.", { error: failure.cause })),
              ),
            ),
        ),
        Effect.andThen(
          this.#threadIndex
            .load()
            .pipe(
              Effect.catch((failure) =>
                Effect.sync(() => logger.warn("Could not load the Builder thread index.", { error: failure.cause })),
              ),
            ),
        ),
      );
  }

  watchThreads(): void {
    const keys = Object.entries(this.#threadIndex.get().threads)
      .filter(([, entry]) => entry.origin !== null)
      .slice(-WATCHED_THREAD_LIMIT)
      .map(([key]) => key);
    for (const key of keys) this.#watch(key);
    Effect.runFork(this.cleanWorktrees());
  }

  threadFor(agentId: string, provider: CoderRunStart["provider"], folder: string, worktree = false): string | null {
    const request = { agentId, provider, folder };
    const index = this.#threadIndex.get();
    const known = worktree
      ? newestWorktreeThread(index, request, () => false)?.entry
      : index.threads[folderThreadKey(request)];
    return known?.threadId ?? null;
  }

  cleanWorktrees(now = Date.now()): Effect.Effect<void> {
    return this.#cleanup.withPermit(
      Effect.gen({ self: this }, function* () {
        for (const [key, { threadId, worktree }] of Object.entries(this.#threadIndex.get().threads)) {
          if (this.#disposed) return;
          if (!worktree || worktree.cleaned || worktree.branch === null || this.#threadBusy(threadId)) continue;
          if (!(yield* this.#threads.idle(threadId)) || this.#threadBusy(threadId)) continue;
          const { kind } = yield* cleanBuilderWorktree(worktree, now);
          if (kind === "kept") continue;
          yield* this.#threadIndex.update((index) => {
            const saved = index.threads[key];
            if (!saved?.worktree || saved.worktree.usedAt !== worktree.usedAt) return index;
            return {
              threads: { ...index.threads, [key]: { ...saved, worktree: { ...saved.worktree, cleaned: true } } },
            };
          });
        }
      }).pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not clean the Builder worktrees.", { error: failure.cause })),
        ),
      ),
    );
  }

  recoverInterrupted<E>(
    restore: (entry: CoderRecoveryEntry) => Effect.Effect<void, E>,
  ): Effect.Effect<void, PreferenceFileFailure | ToolOperationFailed | E> {
    return Effect.gen({ self: this }, function* () {
      for (const [id, entry] of Object.entries(this.#recovery.get().runs)) {
        if (this.#runs.has(id) || entry.reported) continue;
        if (this.waiting.get(entry.agentId, id)) yield* this.waiting.discard(entry.agentId, id);
        const resumed = this.#reattach(id, entry, restore);
        if (resumed) {
          Effect.runFork(resumed);
          continue;
        }
        yield* restore(entry);
        yield* this.#finishRecovery(id);
      }
    });
  }

  #finishRecovery(runId: string): Effect.Effect<void, PreferenceFileFailure> {
    return this.#recovery
      .update(({ runs }) => {
        const entry = runs[runId];
        if (entry?.recovery.completion?.continuationRoutes)
          return { runs: { ...runs, [runId]: { ...entry, reported: true } } };
        const { [runId]: _cleared, ...remaining } = runs;
        return { runs: remaining };
      })
      .pipe(Effect.asVoid);
  }

  continuation(agentId: string, runId: string): CoderContinuation | undefined {
    const entry = this.#recovery.get().runs[runId];
    if (entry?.agentId !== agentId || !entry.reported || this.#runs.has(runId)) return undefined;
    const { card, completion } = entry.recovery;
    if (!card.folder || !completion?.continuationRoutes) return undefined;
    return { folder: card.folder, routes: completion.continuationRoutes };
  }

  parked(agentId: string, runId: string) {
    return this.waiting.get(agentId, runId);
  }

  waitsForQuota(agentId: string): boolean {
    return this.waiting.has(agentId);
  }

  park(request: ParkedCoderRequest) {
    return this.waiting.park(request);
  }

  discardParked(agentId: string, runId: string) {
    return this.waiting.discard(agentId, runId);
  }

  folderApproved(agentId: string, folder: string): boolean {
    return this.#fullAccess() || this.#approvals.get().folders[agentId]?.includes(folder) === true;
  }

  approveFolder(agentId: string, folder: string): Effect.Effect<void> {
    return this.#approvals
      .update((current) => {
        const list = current.folders[agentId] ?? [];
        if (list.includes(folder)) return current;
        return { folders: { ...current.folders, [agentId]: [...list, folder].slice(-APPROVED_FOLDER_LIMIT) } };
      })
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not save a coder folder approval.", { error: failure.cause })),
        ),
      );
  }

  unsettled(agentId: string, runId: string): boolean {
    const entry = this.#recovery.get().runs[runId];
    return this.#runs.get(runId)?.agentId === agentId || (entry?.agentId === agentId && !entry.reported);
  }

  folderBusy(folder: string): boolean {
    return this.#folderTurns.waiting(folder);
  }

  usesLocalModel(): boolean {
    return [...this.#runs.values()].some((run) => run.usesLocalModel);
  }

  syncRuntimeMode(client: Pick<MarionCodeClient, "setRuntimeMode">): Effect.Effect<void> {
    return Effect.suspend(() => {
      const ids = new Set<string>();
      for (const run of this.#runs.values()) if (run.threadId && !run.controller.signal.aborted) ids.add(run.threadId);
      const mode = this.#fullAccess() ? "full-access" : "auto";
      return Effect.forEach(
        ids,
        (id) =>
          client
            .setRuntimeMode(id, mode)
            .pipe(
              Effect.catch((failure) =>
                Effect.sync(() =>
                  logger.warn("Could not update Builder access.", { threadId: id, detail: failure.detail }),
                ),
              ),
            ),
        { concurrency: 8, discard: true },
      );
    });
  }

  running(): ReadonlyArray<{ runId: string; agentId: string; folder: string; provider: CoderRunStart["provider"] }> {
    return [...this.#runs.values()].map(({ runId, agentId, folder, provider }) => ({
      runId,
      agentId,
      folder,
      provider,
    }));
  }

  readonly start = Effect.fn("CoderRelay.start")(function* (
    this: CoderRelay,
    run: CoderRunStart,
    finished: CoderFinished,
    progress?: (usage: CoderRunUsage) => void,
    terminal?: () => void,
  ) {
    const { runId } = run;
    const worktree = run.worktree === true;
    const route = MARION_CODE_PROVIDERS[coderRunnerProvider(run.provider)];
    const sessionKey = worktree ? worktreeThreadKey(run, runId) : folderThreadKey(run);
    const controller = new AbortController();
    if (this.#runs.has(runId) || this.#recovery.get().runs[runId]) {
      return yield* new ToolOperationFailed({
        cause: new Error("This coder run already started. Check its work card."),
      });
    }
    if (run.continuation && [...this.#runs.values()].some(({ folder }) => folder === run.folder))
      return yield* new ToolOperationFailed({ cause: new Error("A Builder is working in the reviewed folder.") });
    const off = builderEngineProviders(run.provider).find((engine) => this.#offProviders().includes(engine));
    if (off !== undefined)
      return yield* new ToolOperationFailed({
        cause: new Error(sourceText("error.provider.off", { provider: CODER_DEFAULTS[off].label })),
      });
    const hidden = builderEngineProviders(run.provider).find((engine) => this.#hiddenProviders().includes(engine));
    if (hidden !== undefined)
      return yield* new ToolOperationFailed({
        cause: new Error(sourceText("error.provider.hidden", { provider: CODER_DEFAULTS[hidden].label })),
      });
    const followed = worktree && !run.newSession && run.followRunId ? this.#followedThread(run, run.followRunId) : null;
    if (followed === null && worktree && !run.newSession && run.followRunId)
      return yield* new ToolOperationFailed({
        cause: new Error(
          sourceText("error.agent.coderFollowRunMissing", {
            runId: run.followRunId,
            folder: run.folder,
            label: CODER_DEFAULTS[run.provider].label,
          }),
        ),
      });
    const ollama = coderRunnerProvider(run.provider) === "ollama";
    if (route.command !== null && !(yield* this.#commandAvailable(route.command)))
      return yield* new ToolOperationFailed({
        cause: new Error(
          sourceText("error.agent.coderProviderMissing", {
            label: CODER_DEFAULTS[run.provider].label,
            command: route.command,
          }),
        ),
      });
    const ollamaServer = ollama && this.#ollamaServer ? yield* this.#ollamaServer() : null;
    if (ollamaServer && !ollamaServer.reachable)
      return yield* new ToolOperationFailed({
        cause: new Error(sourceText("error.agent.coderOllamaUnreachable", { address: ollamaServer.address })),
      });
    const active: ActiveRun = {
      runId,
      agentId: run.agentId,
      folder: run.folder,
      controller,
      provider: run.provider,
      stoppedByOwner: false,
      threadId: null,
      usesLocalModel: false,
    };
    const localModel =
      ollama && !ollamaCloudModel(run.model) && (ollamaServer === null || isLoopback(ollamaServer.address))
        ? run.model
        : null;
    this.#runs.set(runId, active);
    yield* Effect.tryPromise({
      try: () => stat(run.folder),
      catch: () => new ToolOperationFailed({ cause: new Error(`The folder ${run.folder} does not exist.`) }),
    }).pipe(
      Effect.flatMap((folder) =>
        folder.isDirectory()
          ? Effect.void
          : Effect.fail(new ToolOperationFailed({ cause: new Error(`${run.folder} is not a folder.`) })),
      ),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (exit._tag === "Failure") this.#runs.delete(runId);
        }),
      ),
    );
    const recovery = run.recovery;
    const continuation = run.continuation;
    if (continuation && (!recovery || !(yield* coderFileMatches(run.folder, continuation.evidence)))) {
      this.#runs.delete(runId);
      return yield* new ToolOperationFailed({
        cause: new Error("The reviewed file changed. Reconcile the effects again."),
      });
    }
    if (recovery) {
      let registered = false;
      yield* this.#recovery
        .update(({ runs }) => {
          if (!continuation) {
            registered = true;
            return { runs: { ...runs, [runId]: { agentId: run.agentId, recovery } } };
          }
          const prior = this.continuation(run.agentId, continuation.runId);
          if (
            !prior ||
            prior.folder !== run.folder ||
            !run.newSession ||
            !prior.routes.some(
              ({ provider, model, effort }) =>
                provider === run.provider && model === run.model && effort === run.effort,
            )
          )
            return { runs };
          const { [continuation.runId]: _consumed, ...remaining } = runs;
          registered = true;
          return { runs: { ...remaining, [runId]: { agentId: run.agentId, recovery } } };
        })
        .pipe(
          Effect.uninterruptible,
          Effect.mapError(({ cause }) => new ToolOperationFailed({ cause })),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (exit._tag === "Failure") this.#runs.delete(runId);
            }),
          ),
        );
      if (!registered) {
        this.#runs.delete(runId);
        return yield* new ToolOperationFailed({
          cause: new Error("This Builder continuation is no longer available."),
        });
      }
    }
    if (this.waiting.get(run.agentId, runId)) {
      yield* this.waiting.discard(run.agentId, runId).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            this.#runs.delete(runId);
          }),
        ),
      );
    }
    const startedAt = Date.now();
    const base = { runId, label: run.label, provider: run.provider, model: run.model, folder: run.folder };
    let threadId: string | null = null;
    let replacedOldSession = false;
    let threadKey = sessionKey;
    let known: KnownBuilderThread | null = null;
    let branchBase: WorktreeBase | null = null;
    let created: WorktreeBase | null = null;
    let planAtStart: AccountSessionUsage | null = null;
    let planNow: AccountSessionUsage | null = null;
    const readPlan = this.#planUsage(coderRunnerProvider(run.provider));
    const decorate = (usage: CoderRunUsage): CoderRunUsage => ({
      ...usage,
      usage: withPlanLimit(usage.usage, planAtStart, planNow),
      ...(threadId ? { marionCodeThreadId: threadId } : {}),
      ...(replacedOldSession
        ? {
            activity: [
              { id: NEW_THREAD_NOTICE_ID, kind: "note" as const, detail: NEW_THREAD_NOTICE, status: "done" as const },
              ...(usage.activity ?? []),
            ],
          }
        : {}),
    });
    const emptyUsage: CoderRunUsage = { model: null, context: null, usage: null };
    let threadSave: Fiber.Fiber<void> | undefined;
    const launch = Effect.gen({ self: this }, function* () {
      yield* this.#prepare();
      planAtStart = yield* readPlan;
      const runner = coderRunnerProvider(run.provider);
      const instanceId = yield* this.#providerInstance(run.agentId, runner);
      branchBase = worktree ? yield* this.#worktreeBase(run) : null;
      known = run.newSession ? null : worktree ? (followed ?? this.#freeWorktreeThread(run)) : this.#folderThread(run);
      active.threadId = known?.entry.threadId ?? null;
      const oldSession = !worktree && this.#checkpoints.get().sessions[sessionKey] !== undefined;
      const skillsDirectory = this.#builderSkillsDirectory;
      const skills = yield* skillsDirectory ? readBuilderSkills(skillsDirectory) : Effect.succeed([]);
      return yield* this.#threads.run({
        runId,
        folder: run.folder,
        title: run.label,
        prompt: run.prompt,
        newThreadPrompt: `${builderInstructions(skills)}\n\n${run.prompt}`,
        threadId: known?.entry.threadId ?? null,
        modelSelection: { ...marionCodeBuilderModel(run.provider, run.model, run.effort), instanceId },
        runtimeMode: this.#fullAccess() ? "full-access" : "auto",
        currentRuntimeMode: () => (this.#fullAccess() ? "full-access" : "auto"),
        worktree: branchBase ? { baseRef: branchBase.baseRef, branch: builderWorktreeBranch(runId) } : null,
        hostOptions: marionCodeHostOptions(
          run.mcpServers,
          run.addDirs,
          builderRunCompactionTokens(
            { compaction: this.#agentCompaction(run.agentId) },
            this.#compactionWindowTokens(),
            runner,
          ),
        ),
        signal: controller.signal,
        shutdown: this.#shutdown.signal,
        stallTimeoutMs: this.#stallTimeoutMs(),
        threadReady: (thread) => {
          threadId = thread.threadId;
          active.threadId = thread.threadId;
          replacedOldSession = !thread.resumed && !run.newSession && oldSession;
          if (thread.resumed && known) threadKey = known.key;
          else created = branchBase;
          threadSave = Effect.runFork(
            this.#rememberThread(threadKey, run, thread.threadId, { oldSession, created }).pipe(
              Effect.andThen(this.#rememberRecoveryThread(runId, thread.threadId)),
            ),
          );
          progress?.(decorate(emptyUsage));
        },
        progress: (usage) => progress?.(decorate(usage)),
      });
    }).pipe(Effect.ensuring(Effect.suspend(() => (threadSave ? Fiber.join(threadSave) : Effect.void))));
    const guarded = Effect.suspend(() =>
      controller.signal.aborted ? Effect.fail(new Error(sourceText("error.agent.coderRunStoppedBeforeStart"))) : launch,
    );
    const started = Effect.suspend(() => {
      if (localModel !== null && !controller.signal.aborted) {
        if (!this.#memoryFree(localModel)) return Effect.succeed(null);
        active.usesLocalModel = true;
        noteOllamaModel(localModel);
      }
      return guarded;
    });
    const attempt = worktree ? started : this.#folderTurns.take(run.folder, started, controller.signal);
    const execution = Effect.gen({ self: this }, function* () {
      for (;;) {
        if (localModel !== null) yield* this.#untilMemoryFree(localModel, controller.signal);
        const outcome = yield* attempt;
        if (outcome !== null) return outcome;
      }
    });
    const work = execution.pipe(
      Effect.result,
      Effect.tap(() =>
        Effect.gen(function* () {
          if (planAtStart !== null) planNow = yield* readPlan;
        }),
      ),
      Effect.map((outcome): CoderRunReport => {
        if (Result.isFailure(outcome)) {
          const stopped = controller.signal.aborted;
          return {
            ...base,
            status: stopped ? "stopped" : "failed",
            text: "",
            error: stopped ? null : failureText(outcome.failure).slice(0, ERROR_LIMIT),
            usage: threadId ? decorate(emptyUsage) : null,
          };
        }
        return this.#reportOf(base, outcome.success, decorate);
      }),
      Effect.tap((report) =>
        Effect.gen({ self: this }, function* () {
          if (worktree && threadId !== null && !this.#disposed)
            yield* this.#rememberThread(threadKey, run, threadId, { created });
          if (controller.signal.aborted && !active.stoppedByOwner) return;
          yield* this.#settle(run, report, finished);
          this.#finished?.(run, report, startedAt);
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.#runs.delete(runId);
          this.#runEnded();
          terminal?.();
        }),
      ),
      Effect.andThen(Effect.suspend(() => (worktree && !this.#disposed ? this.cleanWorktrees() : Effect.void))),
    );
    Effect.runFork(work);
  });

  #reattach<E>(
    runId: string,
    entry: CoderRecoveryEntry,
    restore: (entry: CoderRecoveryEntry) => Effect.Effect<void, E>,
  ): Effect.Effect<void> | null {
    const { agentId, recovery } = entry;
    const { card } = recovery;
    const { folder, marionCodeThreadId: threadId } = card;
    const provider = CODER_PROVIDERS.find((candidate) => candidate === card.provider);
    if (recovery.completion || !threadId || !folder || !provider) return null;
    const resumed = this.#resume?.(agentId, recovery);
    if (!resumed) return null;
    const known = worktreeThreadOfRun(this.#threadIndex.get(), agentId, runId);
    const run: CoderRunStart = {
      runId,
      agentId,
      provider,
      model: card.model ?? CODER_DEFAULTS[provider].model,
      effort: coderEffortFor(provider, card.effort ?? "medium"),
      folder,
      prompt: recovery.handoff,
      newSession: false,
      label: CODER_DEFAULTS[provider].label,
      mcpServers: {},
      addDirs: [],
      worktree: known !== null,
      recovery,
    };
    const controller = new AbortController();
    const active: ActiveRun = {
      runId,
      agentId,
      folder,
      controller,
      provider,
      stoppedByOwner: false,
      threadId,
      usesLocalModel: coderRunnerProvider(provider) === "ollama" && !ollamaCloudModel(run.model),
    };
    this.#runs.set(runId, active);
    resumed.changed();
    const base = { runId, label: run.label, provider, model: run.model, folder };
    const decorate = (usage: CoderRunUsage): CoderRunUsage => ({ ...usage, marionCodeThreadId: threadId });
    const follow = Effect.suspend(() =>
      this.#prepare().pipe(
        Effect.andThen(
          this.#threads.follow({
            runId,
            threadId,
            signal: controller.signal,
            shutdown: this.#shutdown.signal,
            stallTimeoutMs: this.#stallTimeoutMs(),
            progress: (usage) => resumed.progress(decorate(usage)),
          }),
        ),
      ),
    );
    const execution = known ? follow : this.#folderTurns.take(folder, follow, controller.signal);
    return execution.pipe(
      Effect.result,
      Effect.flatMap((result) =>
        Effect.gen({ self: this }, function* () {
          if (controller.signal.aborted && !active.stoppedByOwner) return;
          const outcome = Result.isSuccess(result) ? result.success : null;
          if (Result.isFailure(result))
            logger.warn("Could not follow a Builder run after a restart.", {
              runId,
              threadId,
              error: toLogValue(result.failure),
            });
          if (!active.stoppedByOwner && (outcome === null || outcome.cutByRestart)) {
            yield* restore(entry);
            yield* this.#finishRecovery(runId);
            return;
          }
          const report: CoderRunReport = outcome
            ? this.#reportOf(base, outcome, decorate)
            : { ...base, status: "stopped", text: "", error: null, usage: null };
          if (known) yield* this.#rememberThread(known.key, run, threadId, { created: null });
          yield* this.#settle(run, report, resumed.finished);
          this.#finished?.(run, report, Date.parse(card.startedAt) || Date.now());
        }),
      ),
      Effect.catch((failure) =>
        Effect.sync(() =>
          logger.error("Could not record a Builder run after a restart.", { runId, error: toLogValue(failure) }),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.#runs.delete(runId);
          this.#runEnded();
          resumed.changed();
        }),
      ),
    );
  }

  #memoryFree(localModel: string): boolean {
    const memory = this.#localMemory?.();
    return !memory || memory.level("local", localModel) === "ok";
  }

  #untilMemoryFree(localModel: string, signal: AbortSignal): Effect.Effect<void> {
    return Effect.callback<void>((resume) => {
      const memory = this.#localMemory?.();
      if (!memory) {
        resume(Effect.void);
        return;
      }
      const close = () => {
        unsubscribe();
        signal.removeEventListener("abort", check);
      };
      const check = () => {
        if (!signal.aborted && !this.#memoryFree(localModel)) {
          memory.noteWaiting?.("local");
          return;
        }
        close();
        resume(Effect.void);
      };
      const unsubscribe = memory.subscribe(check);
      signal.addEventListener("abort", check);
      check();
      return Effect.sync(close);
    });
  }

  #rememberRecoveryThread(runId: string, threadId: string): Effect.Effect<void> {
    return this.#recovery
      .update((state) => {
        const entry = state.runs[runId];
        if (!entry || entry.recovery.completion || entry.recovery.card.marionCodeThreadId === threadId) return state;
        const recovery = { ...entry.recovery, card: { ...entry.recovery.card, marionCodeThreadId: threadId } };
        return { runs: { ...state.runs, [runId]: { ...entry, recovery } } };
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.warn("Could not save the thread of a running Builder.", { runId, error: failure.cause }),
          ),
        ),
      );
  }

  #reportOf(
    base: Pick<CoderRunReport, "runId" | "label" | "provider" | "model" | "folder">,
    outcome: BuilderThreadOutcome,
    decorate: (usage: CoderRunUsage) => CoderRunUsage,
  ): CoderRunReport {
    const usage = decorate({
      ...(outcome.usage ?? { model: null, context: null, usage: null }),
      waitingForOwner: null,
    });
    if (outcome.status === "stalled") {
      const minutes = Math.max(1, Math.round((outcome.silentMs ?? this.#stallTimeoutMs()) / 60_000));
      return {
        ...base,
        status: "failed",
        text: outcome.text,
        error: sourceText("error.agent.coderStalled", { minutes }),
        usage,
      };
    }
    return {
      ...base,
      status: outcome.status,
      text: outcome.text,
      error: outcome.status === "failed" ? (outcome.error ?? "The Builder run failed.").slice(0, ERROR_LIMIT) : null,
      ...(outcome.usageLimited ? { usageLimited: true } : {}),
      usage,
    };
  }

  #settle(run: CoderRunStart, report: CoderRunReport, finished: CoderFinished): Effect.Effect<void> {
    const { runId, recovery } = run;
    const normal = Effect.gen({ self: this }, function* () {
      yield* finished(report, (completion) =>
        recovery
          ? this.#recovery
              .update(({ runs }) => ({
                runs: { ...runs, [runId]: { agentId: run.agentId, recovery: { ...recovery, completion } } },
              }))
              .pipe(
                Effect.asVoid,
                Effect.mapError(({ cause }) => new ToolOperationFailed({ cause })),
              )
          : Effect.void,
      ) ?? Effect.void;
      if (recovery) yield* this.#finishRecovery(runId);
    });
    return normal.pipe(
      Effect.catch((failure) => {
        logger.error("Could not record the result of a Builder run. Marion Agent reports it another way.", {
          runId,
          status: report.status,
          error: failure.cause,
        });
        const report$ = this.#report;
        if (!recovery || !report$) {
          logger.error("A Builder run has no recovery record. Its card can stay open.", { runId });
          return Effect.void;
        }
        const error = sourceText("error.agent.coderSettleFailed");
        const threadId = report.usage?.marionCodeThreadId;
        const card = endWorkRun(threadId ? { ...recovery.card, marionCodeThreadId: threadId } : recovery.card, {
          status: report.status === "stopped" ? "stopped" : "failed",
          error,
        });
        const text = `Builder ${runId} (${report.label}) ended with status ${report.status}. ${error}`;
        return report$(run.agentId, { ...recovery, completion: { card, text } }).pipe(
          Effect.andThen(this.#finishRecovery(runId)),
          Effect.catch((second) =>
            Effect.sync(() =>
              logger.error(
                "Could not report a Builder run that ended. Marion Agent closes its card at the next start.",
                { runId, error: second.cause },
              ),
            ),
          ),
        );
      }),
    );
  }

  #worktreeBase(run: CoderRunStart): Effect.Effect<WorktreeBase, ToolOperationFailed> {
    return Effect.promise(() => worktreeBase(run.folder)).pipe(
      Effect.flatMap((found) =>
        found === null
          ? Effect.fail(
              new ToolOperationFailed({
                cause: new Error(sourceText("error.agent.coderWorktreeNeedsGit", { folder: run.folder })),
              }),
            )
          : Effect.succeed(found),
      ),
    );
  }

  #folderThread(run: CoderRunStart): KnownBuilderThread | null {
    const key = folderThreadKey(run);
    const entry = this.#threadIndex.get().threads[key];
    return entry ? { key, entry } : null;
  }

  #freeWorktreeThread(run: CoderRunStart): KnownBuilderThread | null {
    return newestWorktreeThread(this.#threadIndex.get(), run, (threadId) => this.#threadBusy(threadId, run.runId));
  }

  #followedThread(run: CoderRunStart, followRunId: string): KnownBuilderThread | null {
    const known = worktreeThreadOfRun(this.#threadIndex.get(), run.agentId, followRunId);
    const worktree = known?.entry.worktree;
    return worktree?.folder === run.folder && worktree.runner === coderRunnerProvider(run.provider) ? known : null;
  }

  #threadBusy(threadId: string, exceptRunId?: string): boolean {
    for (const active of this.#runs.values())
      if (active.runId !== exceptRunId && active.threadId === threadId) return true;
    return false;
  }

  #rememberThread(
    key: string,
    run: CoderRunStart,
    threadId: string,
    { oldSession = false, created = null }: { oldSession?: boolean; created?: WorktreeBase | null },
  ): Effect.Effect<void> {
    const origin: BuilderThreadOrigin | null = run.recovery
      ? { conversationThreadId: run.recovery.threadId, turnId: run.recovery.turnId, card: run.recovery.card }
      : null;
    return this.#threadIndex
      .update(({ threads }) => {
        const { [key]: previous, ...earlier } = threads;
        const sameThread = previous?.threadId === threadId ? previous : null;
        const entry = {
          threadId,
          agentId: run.agentId,
          reportedOrdinal: sameThread?.reportedOrdinal ?? 0,
          origin: origin ?? previous?.origin ?? null,
          worktree: run.worktree ? usedWorktree(sameThread?.worktree ?? null, run, created, Date.now()) : null,
        };
        return { threads: limitBuilderThreads({ ...earlier, [key]: entry }) };
      })
      .pipe(
        Effect.andThen(
          oldSession
            ? this.#checkpoints.update(({ sessions }) => {
                const { [key]: _replaced, ...remaining } = sessions;
                return { sessions: remaining };
              })
            : Effect.void,
        ),
        Effect.tap(() => Effect.sync(() => this.#watch(key))),
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.error("Could not save the Marion Code thread of a Builder run.", {
              runId: run.runId,
              error: failure.cause,
            }),
          ),
        ),
      );
  }

  #watch(key: string): void {
    const entry = this.#threadIndex.get().threads[key];
    if (this.#disposed || !entry || !this.#report) return;
    const current = this.#watchers.get(key);
    current?.close();
    this.#watchers.delete(key);
    this.#watchers.set(
      key,
      this.#threads.watch(entry.threadId, entry.reportedOrdinal, (foreign) => this.#foreignRunEnded(key, foreign)),
    );
    for (const [oldest, watcher] of this.#watchers) {
      if (this.#watchers.size <= WATCHED_THREAD_LIMIT) break;
      watcher.close();
      this.#watchers.delete(oldest);
    }
  }

  #foreignRunEnded(key: string, foreign: ForeignBuilderRun): void {
    const entry = this.#threadIndex.get().threads[key];
    const report = this.#report;
    if (!entry?.origin || !report || entry.threadId !== foreign.threadId || foreign.ordinal <= entry.reportedOrdinal)
      return;
    const { origin } = entry;
    const notice = sourceText("error.agent.coderThreadContinued");
    const started = startWorkRun({
      id: `${origin.card.id}-${foreign.ordinal}`,
      kind: "coder",
      provider: origin.card.provider,
      model: foreign.model ?? origin.card.model,
      effort: origin.card.effort,
      title: origin.card.title,
      folder: origin.card.folder,
      step: { kind: "start", detail: notice },
    });
    const card = endWorkRun(
      { ...started, marionCodeThreadId: entry.threadId },
      { status: foreign.status, error: foreign.error },
    );
    const text = [notice, foreign.text, foreign.error ?? ""].filter((part) => part !== "").join("\n\n");
    const recovery: CoderRecovery = {
      threadId: origin.conversationThreadId,
      turnId: origin.turnId,
      card,
      handoff: "",
      completion: { card, text },
    };
    const work = report(entry.agentId, recovery).pipe(
      Effect.andThen(
        this.#threadIndex.update(({ threads }) => {
          const saved = threads[key];
          if (!saved || saved.threadId !== foreign.threadId) return { threads };
          return {
            threads: {
              ...threads,
              [key]: { ...saved, reportedOrdinal: Math.max(saved.reportedOrdinal, foreign.ordinal) },
            },
          };
        }),
      ),
      Effect.catch((failure) =>
        Effect.sync(() =>
          logger.error("Could not report a run that the owner started in Marion Code.", {
            threadId: foreign.threadId,
            ordinal: foreign.ordinal,
            error: toLogValue(failure.cause),
          }),
        ),
      ),
    );
    Effect.runFork(work);
  }

  stop(agentId: string, runId?: string): number {
    let stopped = 0;
    for (const run of this.#runs.values()) {
      if (run.agentId !== agentId || (runId !== undefined && run.runId !== runId)) continue;
      if (run.controller.signal.aborted) continue;
      run.stoppedByOwner = true;
      run.controller.abort();
      stopped += 1;
    }
    return stopped;
  }

  dispose(): void {
    this.#disposed = true;
    this.#shutdown.abort();
    this.waiting.stop();
    for (const watcher of this.#watchers.values()) watcher.close();
    this.#watchers.clear();
    for (const run of this.#runs.values()) run.controller.abort();
    this.#runs.clear();
  }
}
