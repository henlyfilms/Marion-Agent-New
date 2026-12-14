import { createHash } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { Effect, Result } from "effect";
import { readBuilderSkills } from "../backend/agent/builder-skills";
import { CoderActivityFeed } from "../backend/agent/coder-activity";
import { coderFileMatches } from "../backend/agent/coder-file-evidence";
import { CoderUsageMeter } from "../backend/agent/coder-usage-meter";
import type {
  CoderContinuation,
  CoderFinished,
  CoderHost,
  CoderRunReport,
  CoderRunStart,
  CoderRunUsage,
  ParkedCoderRequest,
} from "../backend/agent/personal-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { writeClaudeMcpConfig } from "../backend/claude-client";
import { classifyClaudeCliFailure, classifyClaudeSpawnError, claudeCliFailureText } from "./claude-cli-failure";
import { type CoderProcessRunner, coderCommand, jsonLine, parseCoderOutput } from "./coder-cli";
import { CoderFolderTurns } from "./coder-folder-turns";
import { type CoderRecoveryEntry, type CoderRecoveryState, decodeCoderRecovery } from "./coder-recovery";
import { coderSessionWatcher } from "./coder-session-id";
import { ParkedCoderRequests } from "./parked-coder-requests";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const CODER_FOLDERS_FILE = "marion-coder-folders-v1.json";

const ERROR_LIMIT = 500;
const APPROVED_FOLDER_LIMIT = 200;
const CODER_SESSION_LIMIT = 200;
const LIVE_USAGE_INTERVAL_MS = 10_000;
const LIVE_ACTIVITY_INTERVAL_MS = 1_500;
const PARTIAL_LINE_LIMIT = 4 * 1024 * 1024;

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
      return /^[a-f0-9]{64}$/u.test(key) && isString(session) && isCoderSessionId(session);
    })
    .slice(-CODER_SESSION_LIMIT);
  return { sessions: Object.fromEntries(entries) };
}

function isCoderSessionId(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,255}$/iu.test(value);
}

export interface ObservedCoderSession {
  runId: string;
  agentId: string;
  provider: "claude" | "codex";
  sessionId: string;
  folder: string;
  prompt: string;
}

export interface CoderSessionObserver {
  started: (session: ObservedCoderSession) => void;
  finished: (runId: string) => void;
}

export interface CoderRelayOptions {
  path: string;
  stateDirectory: string;
  runner: CoderProcessRunner;
  fullAccess?: () => boolean;
  environment?: () => Record<string, string>;
  finished?: (run: CoderRunStart, report: CoderRunReport, startedAt: number) => void;
  builderSkillsDirectory?: string | undefined;
  sessions?: CoderSessionObserver | undefined;
}

interface ActiveRun {
  runId: string;
  agentId: string;
  folder: string;
  controller: AbortController;
  provider: CoderRunStart["provider"];
  stoppedByOwner: boolean;
}

export class CoderRelay implements CoderHost {
  readonly waiting: ParkedCoderRequests;
  readonly #approvals: PreferenceStore<CoderFolderApprovals>;
  readonly #checkpoints: PreferenceStore<CoderSessionCheckpoints>;
  readonly #recovery: PreferenceStore<CoderRecoveryState>;
  readonly #runner: CoderProcessRunner;
  readonly #stateDirectory: string;
  readonly #finished: CoderRelayOptions["finished"];
  readonly #fullAccess: () => boolean;
  readonly #builderSkillsDirectory: string | undefined;
  readonly #environment: () => Record<string, string>;
  readonly #sessionObserver: CoderSessionObserver | undefined;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #sessions = new Map<string, string>();
  readonly #folderTurns = new CoderFolderTurns();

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
    this.#recovery = new PreferenceStore({
      path: join(dirname(options.path), "marion-coder-recovery-v1.json"),
      defaultValue: { runs: {} },
      decode: decodeCoderRecovery,
    });
    this.#runner = options.runner;
    this.#stateDirectory = options.stateDirectory;
    this.#finished = options.finished;
    this.#fullAccess = options.fullAccess ?? (() => false);
    this.#builderSkillsDirectory = options.builderSkillsDirectory;
    this.#environment = options.environment ?? (() => ({}));
    this.#sessionObserver = options.sessions;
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
      );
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
    const sessionKey = createHash("sha256")
      .update(JSON.stringify([run.agentId, run.provider, run.folder]))
      .digest("hex");
    const resumeId = () =>
      run.newSession ? null : (this.#sessions.get(sessionKey) ?? this.#checkpoints.get().sessions[sessionKey] ?? null);
    const controller = new AbortController();
    if (this.#runs.has(runId) || this.#recovery.get().runs[runId]) {
      return yield* new ToolOperationFailed({
        cause: new Error("This coder run already started. Check its work card."),
      });
    }
    if (run.continuation && [...this.#runs.values()].some(({ folder }) => folder === run.folder))
      return yield* new ToolOperationFailed({ cause: new Error("A Builder is working in the reviewed folder.") });
    const active: ActiveRun = {
      runId,
      agentId: run.agentId,
      folder: run.folder,
      controller,
      provider: run.provider,
      stoppedByOwner: false,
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
    let resumedFrom: string | null = null;
    const base = { runId, label: run.label, provider: run.provider, model: run.model, folder: run.folder };
    const launch = Effect.acquireUseRelease(
      this.#mcpConfigFile(run),
      (mcpConfigFile) => {
        resumedFrom = resumeId();
        const skillsDirectory = this.#builderSkillsDirectory;
        return (skillsDirectory ? readBuilderSkills(skillsDirectory) : Effect.succeed([])).pipe(
          Effect.flatMap((builderSkills) => {
            const live = progress ? liveCoderProgress(run, progress) : undefined;
            const watch = this.#watchSession(run);
            const onStdout =
              live || watch
                ? (chunk: string) => {
                    live?.onStdout(chunk);
                    watch?.(chunk);
                  }
                : undefined;
            return this.#runner
              .run(
                coderCommand({
                  ...run,
                  resumeId: resumedFrom,
                  mcpConfigFile,
                  addDirs: run.provider === "claude" ? run.addDirs : [],
                  builderSkills,
                  fullAccess: this.#fullAccess(),
                  environment: this.#environment(),
                }),
                run.folder,
                controller.signal,
                onStdout,
              )
              .pipe(Effect.ensuring(Effect.sync(() => live?.stop())));
          }),
        );
      },
      (mcpConfigFile) =>
        mcpConfigFile === null
          ? Effect.void
          : Effect.promise(() => rm(mcpConfigFile, { force: true }).catch(() => undefined)),
    );
    const execution = this.#folderTurns.take(
      run.folder,
      Effect.suspend(() =>
        controller.signal.aborted
          ? Effect.fail(new Error(sourceText("error.agent.coderRunStoppedBeforeStart")))
          : launch,
      ),
      controller.signal,
    );
    const work = execution.pipe(
      Effect.result,
      Effect.flatMap((outcome): Effect.Effect<CoderRunReport> => {
        if (controller.signal.aborted) {
          const partial = Result.isSuccess(outcome)
            ? parseCoderOutput(run.provider, outcome.success.stdout, run.model)
            : null;
          return Effect.succeed({
            ...base,
            status: "stopped",
            text: partial?.text ?? "",
            error: null,
            usage: partial?.usage ?? null,
          });
        }
        if (Result.isFailure(outcome))
          return Effect.succeed({
            ...base,
            status: "failed",
            text: "",
            error: (run.provider === "claude"
              ? claudeCliFailureText(classifyClaudeSpawnError(outcome.failure), outcome.failure.message)
              : outcome.failure.message
            ).slice(0, ERROR_LIMIT),
            usage: null,
          });
        const parsed = parseCoderOutput(run.provider, outcome.success.stdout, run.model);
        const failed = outcome.success.exitCode !== 0 || parsed.error !== null;
        const rawError = parsed.error ?? (outcome.success.stderr.trim() || `Exit code ${outcome.success.exitCode}`);
        const failure =
          failed && run.provider === "claude"
            ? classifyClaudeCliFailure({
                text: `${rawError}\n${outcome.success.stderr}`,
                exitCode: outcome.success.exitCode,
              })
            : "other";
        const errorText = failure === "other" ? rawError : claudeCliFailureText(failure, rawError);
        if (failure === "session-missing" && resumedFrom !== null)
          return this.#forgetSession(sessionKey).pipe(
            Effect.as<CoderRunReport>({
              ...base,
              status: "failed",
              text: "",
              error: errorText.slice(0, ERROR_LIMIT),
              usage: null,
            }),
          );
        const report: CoderRunReport = {
          ...base,
          status: failed ? "failed" : "completed",
          text: parsed.text,
          error: failed ? errorText.slice(0, ERROR_LIMIT) : null,
          usage: parsed.usage,
          ...(parsed.unfinishedSubagents ? { unfinishedSubagents: parsed.unfinishedSubagents } : {}),
        };
        if (parsed.unfinishedSubagents && parsed.unfinishedSubagents.length > 0)
          return this.#forgetSession(sessionKey).pipe(Effect.as(report));
        return parsed.sessionId && isCoderSessionId(parsed.sessionId) && run.provider !== "gemini"
          ? this.#saveSession(sessionKey, parsed.sessionId).pipe(Effect.as(report))
          : Effect.succeed(report);
      }),
      Effect.tap((report) =>
        Effect.gen({ self: this }, function* () {
          if (controller.signal.aborted && !active.stoppedByOwner) return;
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
          this.#finished?.(run, report, startedAt);
        }),
      ),
      Effect.catch((failure) =>
        Effect.sync(() => logger.warn("Could not finish recording a coder run.", { error: failure.cause })),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.#runs.delete(runId);
          this.#sessionObserver?.finished(runId);
          terminal?.();
        }),
      ),
    );
    Effect.runFork(work);
  });

  #watchSession(run: CoderRunStart): ((chunk: string) => void) | undefined {
    const observer = this.#sessionObserver;
    const provider = run.provider;
    if (!observer || (provider !== "claude" && provider !== "codex")) return undefined;
    return coderSessionWatcher(provider, (sessionId) =>
      observer.started({
        runId: run.runId,
        agentId: run.agentId,
        provider,
        sessionId,
        folder: run.folder,
        prompt: run.prompt,
      }),
    );
  }

  #saveSession(key: string, session: string): Effect.Effect<void> {
    this.#sessions.set(key, session);
    return this.#checkpoints
      .update(({ sessions }) => {
        const { [key]: _previous, ...earlier } = sessions;
        const entries = [...Object.entries(earlier), [key, session]].slice(-CODER_SESSION_LIMIT);
        return { sessions: Object.fromEntries(entries) };
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not save a coder session checkpoint.", { error: failure.cause })),
        ),
      );
  }

  #forgetSession(key: string): Effect.Effect<void> {
    this.#sessions.delete(key);
    if (this.#checkpoints.get().sessions[key] === undefined) return Effect.void;
    return this.#checkpoints
      .update(({ sessions }) => {
        const { [key]: _forgotten, ...remaining } = sessions;
        return { sessions: remaining };
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not clear a coder session checkpoint.", { error: failure.cause })),
        ),
      );
  }

  #mcpConfigFile(run: CoderRunStart): Effect.Effect<string | null> {
    if (run.provider !== "claude" || Object.keys(run.mcpServers).length === 0) return Effect.succeed(null);
    return writeClaudeMcpConfig(this.#stateDirectory, `coder-${run.runId}`, run.mcpServers).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          logger.warn("A coder run starts without the agent's MCP servers.", { error: failure.cause });
          return null;
        }),
      ),
    );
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
    this.waiting.stop();
    for (const run of this.#runs.values()) run.controller.abort();
    this.#runs.clear();
  }
}

export interface LiveCoderProgress {
  onStdout: (chunk: string) => void;
  stop: () => void;
}

export function liveCoderProgress(
  run: Pick<CoderRunStart, "provider" | "model">,
  progress: (usage: CoderRunUsage) => void,
  now: () => number = Date.now,
): LiveCoderProgress {
  const meter = new CoderUsageMeter(run.provider, run.model);
  const activity = new CoderActivityFeed(run.provider);
  let partial = "";
  let usageShownAt: number | null = null;
  let shownAt: number | null = null;
  let usagePending = false;
  let activityPending = false;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const show = () => {
    if (stopped) return;
    if (usagePending && !meter.reading()) usagePending = false;
    const at = now();
    const usageDue = usagePending && (usageShownAt === null || at - usageShownAt >= LIVE_USAGE_INTERVAL_MS);
    const activityWait = shownAt === null ? 0 : LIVE_ACTIVITY_INTERVAL_MS - (at - shownAt);
    const activityDue = activityPending && activityWait <= 0;
    if (activityPending && !activityDue && trailing === undefined)
      trailing = setTimeout(() => {
        trailing = undefined;
        show();
      }, activityWait);
    if (!usageDue && !activityDue) return;
    const reading = meter.reading();
    if (usageDue && reading) {
      usagePending = false;
      usageShownAt = at;
    }
    activityPending = false;
    shownAt = at;
    const entries = activity.entries();
    progress({
      model: reading?.model ?? null,
      context: reading?.context ?? null,
      usage: reading?.usage ?? null,
      ...(entries.length > 0 ? { activity: entries } : {}),
    });
  };
  return {
    onStdout: (chunk) => {
      try {
        const lines = (partial + chunk).split("\n");
        partial = (lines.pop() ?? "").slice(-PARTIAL_LINE_LIMIT);
        for (const line of lines)
          for (const value of jsonLine(line)) {
            usagePending = meter.feed(value) || usagePending;
            activityPending = activity.feed(value) || activityPending;
          }
        show();
      } catch (error) {
        logger.warn("Could not read a Builder's output.", { error });
      }
    },
    stop: () => {
      stopped = true;
      if (trailing !== undefined) clearTimeout(trailing);
      trailing = undefined;
    },
  };
}
