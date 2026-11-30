import { rm, stat } from "node:fs/promises";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Result } from "effect";
import { CoderUsageMeter } from "../backend/agent/coder-usage-meter";
import type { CoderHost, CoderRunReport, CoderRunStart, CoderRunUsage } from "../backend/agent/personal-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { writeClaudeMcpConfig } from "../backend/claude-client";
import { type CoderProcessRunner, coderCommand, jsonLine, parseCoderOutput } from "./coder-cli";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const CODER_FOLDERS_FILE = "marion-coder-folders-v1.json";

const ERROR_LIMIT = 500;
const APPROVED_FOLDER_LIMIT = 200;
const LIVE_USAGE_INTERVAL_MS = 10_000;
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

export interface CoderRelayOptions {
  path: string;
  stateDirectory: string;
  runner: CoderProcessRunner;
  fullAccess?: () => boolean;
  environment?: () => Record<string, string>;
  finished?: (run: CoderRunStart, report: CoderRunReport, startedAt: number) => void;
}

interface ActiveRun {
  runId: string;
  agentId: string;
  folder: string;
  controller: AbortController;
}

export class CoderRelay implements CoderHost {
  readonly #approvals: PreferenceStore<CoderFolderApprovals>;
  readonly #runner: CoderProcessRunner;
  readonly #stateDirectory: string;
  readonly #finished: CoderRelayOptions["finished"];
  readonly #fullAccess: () => boolean;
  readonly #environment: () => Record<string, string>;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #sessions = new Map<string, string>();

  constructor(options: CoderRelayOptions) {
    this.#approvals = new PreferenceStore({
      path: options.path,
      defaultValue: { folders: {} },
      decode: decodeApprovals,
    });
    this.#runner = options.runner;
    this.#stateDirectory = options.stateDirectory;
    this.#finished = options.finished;
    this.#fullAccess = options.fullAccess ?? (() => false);
    this.#environment = options.environment ?? (() => ({}));
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#approvals.load();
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

  running(): ReadonlyArray<{ runId: string; agentId: string; folder: string }> {
    return [...this.#runs.values()].map(({ runId, agentId, folder }) => ({ runId, agentId, folder }));
  }

  readonly start = Effect.fn("CoderRelay.start")(function* (
    this: CoderRelay,
    run: CoderRunStart,
    finished: (report: CoderRunReport) => void,
    progress?: (usage: CoderRunUsage) => void,
  ) {
    const folder = yield* Effect.tryPromise({
      try: () => stat(run.folder),
      catch: () => new ToolOperationFailed({ cause: new Error(`The folder ${run.folder} does not exist.`) }),
    });
    if (!folder.isDirectory())
      return yield* new ToolOperationFailed({ cause: new Error(`${run.folder} is not a folder.`) });
    const { runId } = run;
    const sessionKey = [run.agentId, run.provider, run.folder].join("\u0000");
    const resumeId = run.newSession ? null : (this.#sessions.get(sessionKey) ?? null);
    const controller = new AbortController();
    this.#runs.set(runId, { runId, agentId: run.agentId, folder: run.folder, controller });
    const startedAt = Date.now();
    const base = { runId, label: run.label, provider: run.provider, model: run.model, folder: run.folder };
    const execution = Effect.acquireUseRelease(
      this.#mcpConfigFile(run),
      (mcpConfigFile) =>
        this.#runner.run(
          coderCommand({
            ...run,
            resumeId,
            mcpConfigFile,
            addDirs: run.provider === "claude" ? run.addDirs : [],
            fullAccess: this.#fullAccess(),
            environment: this.#environment(),
          }),
          run.folder,
          controller.signal,
          progress ? liveUsage(run, progress) : undefined,
        ),
      (mcpConfigFile) =>
        mcpConfigFile === null
          ? Effect.void
          : Effect.promise(() => rm(mcpConfigFile, { force: true }).catch(() => undefined)),
    );
    const work = execution.pipe(
      Effect.result,
      Effect.map((outcome): CoderRunReport => {
        if (Result.isFailure(outcome))
          return {
            ...base,
            status: controller.signal.aborted ? "stopped" : "failed",
            text: "",
            error: outcome.failure.message.slice(0, ERROR_LIMIT),
            usage: null,
          };
        const parsed = parseCoderOutput(run.provider, outcome.success.stdout, run.model);
        if (parsed.sessionId) this.#sessions.set(sessionKey, parsed.sessionId);
        const failed = outcome.success.exitCode !== 0 || parsed.error !== null;
        const errorText = parsed.error ?? (outcome.success.stderr.trim() || `Exit code ${outcome.success.exitCode}`);
        return {
          ...base,
          status: failed ? "failed" : "completed",
          text: parsed.text,
          error: failed ? errorText.slice(0, ERROR_LIMIT) : null,
          usage: parsed.usage,
        };
      }),
      Effect.tap((report) =>
        Effect.sync(() => {
          this.#runs.delete(runId);
          finished(report);
          this.#finished?.(run, report, startedAt);
        }),
      ),
    );
    Effect.runFork(work);
  });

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

  dispose(): void {
    for (const run of this.#runs.values()) run.controller.abort();
    this.#runs.clear();
  }
}

export function liveUsage(
  run: Pick<CoderRunStart, "provider" | "model">,
  progress: (usage: CoderRunUsage) => void,
  now: () => number = Date.now,
): (chunk: string) => void {
  const meter = new CoderUsageMeter(run.provider, run.model);
  let partial = "";
  let shownAt: number | null = null;
  let pending = false;
  return (chunk) => {
    const lines = (partial + chunk).split("\n");
    partial = (lines.pop() ?? "").slice(-PARTIAL_LINE_LIMIT);
    for (const line of lines) for (const value of jsonLine(line)) pending = meter.feed(value) || pending;
    if (!pending || (shownAt !== null && now() - shownAt < LIVE_USAGE_INTERVAL_MS)) return;
    const reading = meter.reading();
    if (!reading) return;
    pending = false;
    shownAt = now();
    progress({ model: reading.model, context: reading.context, usage: reading.usage });
  };
}
