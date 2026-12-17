// @effect-diagnostics nodeBuiltinImport:off - helpers run in a child process or a worker thread, which only Node APIs start.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";
import * as NodeWorkerThreads from "node:worker_threads";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@marion-code/shared/HostProcess";

export interface SelfHelperRequest {
  readonly entry: string | undefined;
  readonly args: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly execArgv?: ReadonlyArray<string>;
  readonly maxOldGenerationSizeMb?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
}

export interface SelfHelperResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export class SelfHelperError extends Schema.TaggedError<SelfHelperError>()("SelfHelperError", {
  reason: Schema.Literals(["start", "stdout-limit"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "start"
      ? "The Marion Code helper could not start."
      : "The Marion Code helper wrote more output than allowed.";
  }
}

const DEFAULT_STDERR_BYTES = 64 * 1024;
const UNCAUGHT_EXIT_CODE = 1;

interface Collected {
  readonly text: () => string;
  readonly overflowed: () => boolean;
}

function collect(
  stream: NodeStream.Readable | null | undefined,
  maxBytes: number,
  keepTail: boolean,
  onOverflow: () => void,
): Collected {
  const chunks: Buffer[] = [];
  let size = 0;
  let overflowed = false;
  stream?.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    size += chunk.length;
    if (size <= maxBytes) return;
    if (keepTail) {
      while (size > maxBytes && chunks.length > 1) size -= chunks.shift()!.length;
      return;
    }
    overflowed = true;
    onOverflow();
  });
  return {
    text: () => {
      const text = Buffer.concat(chunks).toString("utf8");
      return keepTail && text.length > maxBytes ? text.slice(-maxBytes) : text;
    },
    overflowed: () => overflowed,
  };
}

const runInProcess = (request: SelfHelperRequest, command: string) =>
  Effect.callback<SelfHelperResult, SelfHelperError>((resume) => {
    const environment: NodeJS.ProcessEnv = { ...request.environment, ELECTRON_RUN_AS_NODE: "1" };
    if (request.maxOldGenerationSizeMb !== undefined) {
      environment.NODE_OPTIONS = `${environment.NODE_OPTIONS ?? ""} --max-old-space-size=${request.maxOldGenerationSizeMb}`;
    }
    const child = NodeChildProcess.spawn(
      command,
      [
        ...(request.entry === undefined ? [] : [...(request.execArgv ?? []), request.entry]),
        ...request.args,
      ],
      { env: environment, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const stdout = collect(
      child.stdout,
      request.maxStdoutBytes ?? Number.POSITIVE_INFINITY,
      false,
      () => child.kill("SIGKILL"),
    );
    const stderr = collect(
      child.stderr,
      request.maxStderrBytes ?? DEFAULT_STDERR_BYTES,
      true,
      () => {},
    );
    child.once("error", (cause) =>
      resume(Effect.fail(new SelfHelperError({ reason: "start", cause }))),
    );
    child.once("close", (code, signal) => {
      if (stdout.overflowed()) {
        resume(Effect.fail(new SelfHelperError({ reason: "stdout-limit" })));
        return;
      }
      resume(
        Effect.succeed({
          exitCode: code ?? (signal === null ? UNCAUGHT_EXIT_CODE : 128),
          stdout: stdout.text(),
          stderr: stderr.text(),
        }),
      );
    });
    return Effect.sync(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
  });

const runInWorker = (request: SelfHelperRequest, entry: string) =>
  Effect.callback<SelfHelperResult, SelfHelperError>((resume) => {
    let worker: NodeWorkerThreads.Worker;
    try {
      worker = new NodeWorkerThreads.Worker(entry, {
        argv: [...request.args],
        env: { ...request.environment },
        stdin: false,
        stdout: true,
        stderr: true,
        ...(request.maxOldGenerationSizeMb === undefined
          ? {}
          : { resourceLimits: { maxOldGenerationSizeMb: request.maxOldGenerationSizeMb } }),
      });
    } catch (cause) {
      resume(Effect.fail(new SelfHelperError({ reason: "start", cause })));
      return;
    }
    let uncaught: string | undefined;
    const stdout = collect(
      worker.stdout,
      request.maxStdoutBytes ?? Number.POSITIVE_INFINITY,
      false,
      () => void worker.terminate(),
    );
    const stderr = collect(
      worker.stderr,
      request.maxStderrBytes ?? DEFAULT_STDERR_BYTES,
      true,
      () => {},
    );
    worker.on("error", (cause) => {
      uncaught = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    });
    worker.once("exit", (code) => {
      if (stdout.overflowed()) {
        resume(Effect.fail(new SelfHelperError({ reason: "stdout-limit" })));
        return;
      }
      const errorOutput = stderr.text();
      resume(
        Effect.succeed({
          exitCode: uncaught !== undefined && code === 0 ? UNCAUGHT_EXIT_CODE : code,
          stdout: stdout.text(),
          stderr: uncaught === undefined ? errorOutput : `${errorOutput}${uncaught}\n`,
        }),
      );
    });
    return Effect.promise(() => worker.terminate()).pipe(Effect.asVoid);
  });

export const runSelfHelper = Effect.fn("SelfHelper.run")(function* (request: SelfHelperRequest) {
  const command = yield* HostProcess.ExecutablePath;
  if ((yield* HostProcess.CanRunSelf) || request.entry === undefined) {
    return yield* runInProcess(request, command);
  }
  return yield* runInWorker(request, request.entry);
});
