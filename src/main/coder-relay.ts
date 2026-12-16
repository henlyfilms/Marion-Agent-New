import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentProviderId } from "@marion/contracts/agent-providers";
import {
  type AccountSessionUsage,
  type AgentCompaction,
  type ConversationWorkRun,
  isConversationWorkRun,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import { builderRunCompactionTokens } from "../backend/agent/bot-compaction";
import { builderInstructions, readBuilderSkills } from "../backend/agent/builder-skills";
import { coderFileMatches } from "../backend/agent/coder-file-evidence";
import {
  builderEngineProviders,
  CODER_DEFAULTS,
  type CoderRunnerProvider,
  coderRunnerProvider,
  MARION_CODE_PROVIDERS,
  marionCodeBuilderModel,
} from "../backend/agent/coder-relay-rules";
import { withPlanLimit } from "../backend/agent/coder-usage-meter";
import type {
  CoderContinuation,
  CoderFinished,
  CoderHost,
  CoderRecovery,
  CoderRunReport,
  CoderRunStart,
  CoderRunUsage,
  ParkedCoderRequest,
} from "../backend/agent/personal-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { endWorkRun, startWorkRun } from "../backend/agent/work-run-cards";
import { CoderFolderTurns } from "./coder-folder-turns";
import { type CoderRecoveryEntry, type CoderRecoveryState, decodeCoderRecovery } from "./coder-recovery";
import {
  type BuilderThreadOutcome,
  type BuilderThreadRunner,
  builderStallTimeoutMs,
  type ForeignBuilderRun,
} from "./marion-code/builder-thread-runs";
import { type MarionCodeRequestFailed, marionCodeHostOptions } from "./marion-code/marion-code-client";
import type { OllamaServerCheck } from "./marion-code/ollama-server";
import { ParkedCoderRequests } from "./parked-coder-requests";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const CODER_FOLDERS_FILE = "marion-coder-folders-v1.json";
const CODER_THREADS_FILE = "marion-coder-threads-v1.json";

const ERROR_LIMIT = 500;
const APPROVED_FOLDER_LIMIT = 200;
const CODER_SESSION_LIMIT = 200;
const WATCHED_THREAD_LIMIT = 12;
const THREAD_ID_LIMIT = 300;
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

interface BuilderThreadOrigin {
  conversationThreadId: string;
  turnId: string;
  card: ConversationWorkRun;
}

interface BuilderThreadEntry {
  threadId: string;
  agentId: string;
  reportedOrdinal: number;
  origin: BuilderThreadOrigin | null;
}

interface BuilderThreadIndex {
  threads: Record<string, BuilderThreadEntry>;
}

function decodeThreadOrigin(value: unknown): BuilderThreadOrigin | null {
  if (!isDynamicRecord(value) || !isString(value.conversationThreadId) || !isString(value.turnId)) return null;
  if (!isConversationWorkRun(value.card)) return null;
  return { conversationThreadId: value.conversationThreadId, turnId: value.turnId, card: value.card };
}

function decodeThreadIndex(parsed: unknown): BuilderThreadIndex | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.threads)) return null;
  const threads: Record<string, BuilderThreadEntry> = {};
  for (const [key, entry] of Object.entries(parsed.threads).slice(-CODER_SESSION_LIMIT)) {
    if (!/^[a-f0-9]{64}$/u.test(key) || !isDynamicRecord(entry)) continue;
    const { threadId, agentId, reportedOrdinal } = entry;
    if (!isString(threadId) || threadId.length === 0 || threadId.length > THREAD_ID_LIMIT || !isString(agentId))
      continue;
    threads[key] = {
      threadId,
      agentId,
      reportedOrdinal: typeof reportedOrdinal === "number" && Number.isFinite(reportedOrdinal) ? reportedOrdinal : 0,
      origin: decodeThreadOrigin(entry.origin),
    };
  }
  return { threads };
}

export type BuilderReport = (agentId: string, recovery: CoderRecovery) => Effect.Effect<void, ToolOperationFailed>;

export interface CoderRelayOptions {
  path: string;
  threads: BuilderThreadRunner;
  prepare?: (() => Effect.Effect<void, ToolOperationFailed>) | undefined;
  commandAvailable?: ((command: string) => Effect.Effect<boolean>) | undefined;
  ollamaServer?: (() => Effect.Effect<OllamaServerCheck>) | undefined;
  providerInstance?:
    | ((agentId: string, provider: CoderRunnerProvider) => Effect.Effect<string, MarionCodeRequestFailed>)
    | undefined;
  compactionWindowTokens?: (() => number | null) | undefined;
  agentCompaction?: ((agentId: string) => AgentCompaction | undefined) | undefined;
  offProviders?: (() => readonly AgentProviderId[]) | undefined;
  planUsage?: ((provider: AgentProviderId) => Effect.Effect<AccountSessionUsage | null>) | undefined;
  stallTimeoutMs?: (() => number) | undefined;
  report?: BuilderReport | undefined;
  fullAccess?: () => boolean;
  finished?: (run: CoderRunStart, report: CoderRunReport, startedAt: number) => void;
  builderSkillsDirectory?: string | undefined;
}

interface ActiveRun {
  runId: string;
  agentId: string;
  folder: string;
  controller: AbortController;
  provider: CoderRunStart["provider"];
  stoppedByOwner: boolean;
  threadId: string | null;
}

function currentBranch(folder: string): Promise<string | null> {
  const read = (args: readonly string[]) =>
    new Promise<string | null>((resolve) => {
      execFile("git", ["-C", folder, ...args], { timeout: 15_000 }, (error, stdout) =>
        resolve(error ? null : stdout.trim() || null),
      );
    });
  return read(["rev-parse", "--abbrev-ref", "HEAD"]).then((branch) =>
    branch === null || branch === "HEAD" ? read(["rev-parse", "HEAD"]) : branch,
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
  readonly #providerInstance: (
    agentId: string,
    provider: CoderRunnerProvider,
  ) => Effect.Effect<string, MarionCodeRequestFailed>;
  readonly #compactionWindowTokens: () => number | null;
  readonly #agentCompaction: (agentId: string) => AgentCompaction | undefined;
  readonly #offProviders: () => readonly AgentProviderId[];
  readonly #planUsage: (provider: AgentProviderId) => Effect.Effect<AccountSessionUsage | null>;
  readonly #stallTimeoutMs: () => number;
  readonly #report: BuilderReport | undefined;
  readonly #finished: CoderRelayOptions["finished"];
  readonly #fullAccess: () => boolean;
  readonly #builderSkillsDirectory: string | undefined;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #watchers = new Map<string, { close(): void }>();
  readonly #folderTurns = new CoderFolderTurns();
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
    this.#providerInstance =
      options.providerInstance ?? ((_agentId, provider) => Effect.succeed(MARION_CODE_PROVIDERS[provider].instanceId));
    this.#compactionWindowTokens = options.compactionWindowTokens ?? (() => null);
    this.#agentCompaction = options.agentCompaction ?? (() => undefined);
    this.#offProviders = options.offProviders ?? (() => []);
    this.#planUsage = options.planUsage ?? (() => Effect.succeed(null));
    this.#stallTimeoutMs = options.stallTimeoutMs ?? (() => builderStallTimeoutMs());
    this.#report = options.report;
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
  }

  threadFor(agentId: string, provider: CoderRunStart["provider"], folder: string, worktree = false): string | null {
    return this.#threadIndex.get().threads[this.#sessionKey(agentId, provider, folder, worktree)]?.threadId ?? null;
  }

  recoverInterrupted<E>(
    restore: (entry: CoderRecoveryEntry) => Effect.Effect<void, E>,
  ): Effect.Effect<void, PreferenceFileFailure | ToolOperationFailed | E> {
    return Effect.gen({ self: this }, function* () {
      for (const [id, entry] of Object.entries(this.#recovery.get().runs)) {
        if (this.#runs.has(id) || entry.reported) continue;
        if (this.waiting.get(entry.agentId, id)) yield* this.waiting.discard(entry.agentId, id);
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

  folderBusy(folder: string): boolean {
    return this.#folderTurns.waiting(folder);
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
    const sessionKey = this.#sessionKey(run.agentId, run.provider, run.folder, worktree);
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
        cause: new Error(
          off === coderRunnerProvider(run.provider)
            ? sourceText("error.provider.off", { provider: CODER_DEFAULTS[off].label })
            : sourceText("error.agent.coderEngineOff", {
                label: CODER_DEFAULTS[run.provider].label,
                engine: CODER_DEFAULTS[off].label,
              }),
        ),
      });
    const ollama = coderRunnerProvider(run.provider) === "ollama";
    if (!(yield* this.#commandAvailable(route.command)))
      return yield* new ToolOperationFailed({
        cause: new Error(
          ollama
            ? sourceText("error.agent.coderOllamaNeedsOpenCode")
            : sourceText("error.agent.coderProviderMissing", {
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
    };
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
    const launch = Effect.gen({ self: this }, function* () {
      yield* this.#prepare();
      planAtStart = yield* readPlan;
      const runner = coderRunnerProvider(run.provider);
      const instanceId = yield* this.#providerInstance(run.agentId, runner);
      const worktreeSpec = worktree ? yield* this.#worktreeSpec(run) : null;
      const indexed = run.newSession ? undefined : this.#threadIndex.get().threads[sessionKey];
      const known = indexed && worktree && this.#threadBusy(indexed.threadId, runId) ? undefined : indexed;
      active.threadId = known?.threadId ?? null;
      const oldSession = !worktree && this.#checkpoints.get().sessions[sessionKey] !== undefined;
      const skillsDirectory = this.#builderSkillsDirectory;
      const skills = yield* skillsDirectory ? readBuilderSkills(skillsDirectory) : Effect.succeed([]);
      return yield* this.#threads.run({
        runId,
        folder: run.folder,
        title: run.label,
        prompt: run.prompt,
        newThreadPrompt: `${builderInstructions(skills)}\n\n${run.prompt}`,
        threadId: known?.threadId ?? null,
        modelSelection: { ...marionCodeBuilderModel(run.provider, run.model, run.effort), instanceId },
        runtimeMode: this.#fullAccess() ? "full-access" : "auto",
        worktree: worktreeSpec,
        hostOptions: marionCodeHostOptions(
          run.mcpServers,
          run.addDirs,
          runner === "claude"
            ? builderRunCompactionTokens(
                { compaction: this.#agentCompaction(run.agentId) },
                this.#compactionWindowTokens(),
              )
            : null,
        ),
        signal: controller.signal,
        stallTimeoutMs: this.#stallTimeoutMs(),
        threadReady: (thread) => {
          threadId = thread.threadId;
          active.threadId = thread.threadId;
          replacedOldSession = !thread.resumed && !run.newSession && oldSession;
          if (!worktree || this.#indexFree(sessionKey, thread.threadId))
            Effect.runFork(this.#rememberThread(sessionKey, run, thread.threadId, oldSession));
          progress?.(decorate(emptyUsage));
        },
        progress: (usage) => progress?.(decorate(usage)),
      });
    });
    const guarded = Effect.suspend(() =>
      controller.signal.aborted ? Effect.fail(new Error(sourceText("error.agent.coderRunStoppedBeforeStart"))) : launch,
    );
    const execution = worktree ? guarded : this.#folderTurns.take(run.folder, guarded, controller.signal);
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
            yield* this.#rememberThread(sessionKey, run, threadId, false);
          if (controller.signal.aborted && !active.stoppedByOwner) return;
          yield* this.#settle(run, report, finished);
          this.#finished?.(run, report, startedAt);
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.#runs.delete(runId);
          terminal?.();
        }),
      ),
    );
    Effect.runFork(work);
  });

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

  #sessionKey(agentId: string, provider: CoderRunStart["provider"], folder: string, worktree: boolean): string {
    const parts = [agentId, coderRunnerProvider(provider), folder];
    return createHash("sha256")
      .update(JSON.stringify(worktree ? [...parts, "worktree"] : parts))
      .digest("hex");
  }

  #worktreeSpec(run: CoderRunStart): Effect.Effect<{ baseRef: string; branch: string }, ToolOperationFailed> {
    return Effect.promise(() => currentBranch(run.folder)).pipe(
      Effect.flatMap((baseRef) =>
        baseRef === null
          ? Effect.fail(
              new ToolOperationFailed({
                cause: new Error(sourceText("error.agent.coderWorktreeNeedsGit", { folder: run.folder })),
              }),
            )
          : Effect.succeed({ baseRef, branch: `marion/builder-${run.runId}` }),
      ),
    );
  }

  #threadBusy(threadId: string, exceptRunId: string): boolean {
    for (const active of this.#runs.values())
      if (active.runId !== exceptRunId && active.threadId === threadId) return true;
    return false;
  }

  #indexFree(key: string, threadId: string): boolean {
    const entry = this.#threadIndex.get().threads[key];
    return entry === undefined || entry.threadId === threadId;
  }

  #rememberThread(key: string, run: CoderRunStart, threadId: string, oldSession: boolean): Effect.Effect<void> {
    const origin: BuilderThreadOrigin | null = run.recovery
      ? { conversationThreadId: run.recovery.threadId, turnId: run.recovery.turnId, card: run.recovery.card }
      : null;
    return this.#threadIndex
      .update(({ threads }) => {
        const { [key]: previous, ...earlier } = threads;
        const entry: BuilderThreadEntry = {
          threadId,
          agentId: run.agentId,
          reportedOrdinal: previous?.threadId === threadId ? previous.reportedOrdinal : 0,
          origin: origin ?? previous?.origin ?? null,
        };
        return { threads: Object.fromEntries([...Object.entries(earlier), [key, entry]].slice(-CODER_SESSION_LIMIT)) };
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
    this.waiting.stop();
    for (const watcher of this.#watchers.values()) watcher.close();
    this.#watchers.clear();
    for (const run of this.#runs.values()) run.controller.abort();
    this.#runs.clear();
  }
}
