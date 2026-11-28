import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Result } from "effect";
import type { CoderHost, CoderRunReport, CoderRunStart } from "../backend/agent/marion-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { type CoderProcessRunner, coderCommand, parseCoderOutput } from "./coder-cli";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const CODER_FOLDERS_FILE = "marion-coder-folders-v1.json";

const ERROR_LIMIT = 500;
const APPROVED_FOLDER_LIMIT = 200;

const logger = createOpenBotLogger("coder-relay");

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
  runner: CoderProcessRunner;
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
  readonly #finished: CoderRelayOptions["finished"];
  readonly #runs = new Map<string, ActiveRun>();
  readonly #sessions = new Map<string, string>();

  constructor(options: CoderRelayOptions) {
    this.#approvals = new PreferenceStore({
      path: options.path,
      defaultValue: { folders: {} },
      decode: decodeApprovals,
    });
    this.#runner = options.runner;
    this.#finished = options.finished;
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#approvals.load();
  }

  folderApproved(agentId: string, folder: string): boolean {
    return this.#approvals.get().folders[agentId]?.includes(folder) === true;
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
  ) {
    const folder = yield* Effect.tryPromise({
      try: () => stat(run.folder),
      catch: () => new ToolOperationFailed({ cause: new Error(`The folder ${run.folder} does not exist.`) }),
    });
    if (!folder.isDirectory())
      return yield* new ToolOperationFailed({ cause: new Error(`${run.folder} is not a folder.`) });
    const runId = randomUUID().slice(0, 8);
    const sessionKey = [run.agentId, run.provider, run.folder].join("\u0000");
    const resumeId = run.newSession ? null : (this.#sessions.get(sessionKey) ?? null);
    const controller = new AbortController();
    this.#runs.set(runId, { runId, agentId: run.agentId, folder: run.folder, controller });
    const startedAt = Date.now();
    const command = coderCommand({ ...run, resumeId });
    const work = this.#runner.run(command, run.folder, controller.signal).pipe(
      Effect.result,
      Effect.map((outcome): CoderRunReport => {
        const base = { runId, label: run.label, provider: run.provider, model: run.model, folder: run.folder };
        if (Result.isFailure(outcome))
          return {
            ...base,
            status: controller.signal.aborted ? "stopped" : "failed",
            text: "",
            error: outcome.failure.message.slice(0, ERROR_LIMIT),
          };
        const parsed = parseCoderOutput(run.provider, outcome.success.stdout);
        if (parsed.sessionId) this.#sessions.set(sessionKey, parsed.sessionId);
        const failed = outcome.success.exitCode !== 0 || parsed.error !== null;
        const errorText = parsed.error ?? (outcome.success.stderr.trim() || `Exit code ${outcome.success.exitCode}`);
        return {
          ...base,
          status: failed ? "failed" : "completed",
          text: parsed.text,
          error: failed ? errorText.slice(0, ERROR_LIMIT) : null,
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
    return { runId };
  });

  dispose(): void {
    for (const run of this.#runs.values()) run.controller.abort();
    this.#runs.clear();
  }
}
