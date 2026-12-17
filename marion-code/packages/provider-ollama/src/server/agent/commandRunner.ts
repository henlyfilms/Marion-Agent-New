import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ToolFailure } from "./toolTypes.ts";

const PROGRESS_INTERVAL_MS = 1_000;
const REST_OF_OUTPUT_WAIT = "500 millis";
const FORCE_STOP_AFTER = "2 seconds";

export interface CommandInput {
  readonly command: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly timeoutMs: number;
  readonly outputCharacters: number;
  readonly onProgress: (output: string) => Effect.Effect<void>;
}

export interface CommandOutcome {
  readonly output: string;
  readonly exitCode: number | undefined;
  readonly timedOut: boolean;
}

export interface LimitedOutput {
  readonly append: (text: string) => void;
  readonly read: () => string;
}

export function makeLimitedOutput(limit: number): LimitedOutput {
  const headLimit = Math.floor(limit / 3);
  const tailLimit = limit - headLimit;
  let head = "";
  let tail = "";
  let removed = 0;
  return {
    append: (text) => {
      const room = headLimit - head.length;
      head += text.slice(0, Math.max(0, room));
      tail += text.slice(Math.max(0, room));
      if (tail.length > tailLimit) {
        removed += tail.length - tailLimit;
        tail = tail.slice(tail.length - tailLimit);
      }
    },
    read: () =>
      removed === 0
        ? `${head}${tail}`
        : `${head}\n[${removed} characters were removed here. Write long output to a file and read parts of it.]\n${tail}`,
  };
}

const shellCommand = (input: CommandInput) =>
  input.platform === "win32"
    ? ({ command: "cmd.exe", args: ["/d", "/s", "/c", input.command] } as const)
    : ({ command: "/bin/bash", args: ["-c", input.command] } as const);

export const runShellCommand = Effect.fn("OllamaCommand.runShellCommand")(function* (
  input: CommandInput,
): Effect.fn.Return<CommandOutcome, ToolFailure, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const shell = shellCommand(input);
  const output = makeLimitedOutput(input.outputCharacters);
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make(shell.command, shell.args, {
            cwd: input.cwd,
            env: input.environment,
            extendEnv: false,
            stdin: "ignore",
            detached: input.platform !== "win32",
            forceKillAfter: FORCE_STOP_AFTER,
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) => new ToolFailure({ detail: `The command could not start: ${cause.message}` }),
          ),
        );
      let lastProgressAt = yield* Clock.currentTimeMillis;
      const reader = yield* Stream.merge(
        child.stdout.pipe(Stream.decodeText()),
        child.stderr.pipe(Stream.decodeText()),
      ).pipe(
        Stream.runForEach(
          Effect.fnUntraced(function* (text) {
            output.append(text);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
            lastProgressAt = now;
            yield* input.onProgress(output.read());
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      const exit = yield* child.exitCode.pipe(Effect.result, Effect.timeoutOption(input.timeoutMs));
      if (Option.isNone(exit)) {
        return { output: output.read(), exitCode: undefined, timedOut: true };
      }
      yield* Fiber.await(reader).pipe(Effect.timeoutOption(REST_OF_OUTPUT_WAIT));
      return {
        output: output.read(),
        exitCode: Result.isSuccess(exit.value) ? Number(exit.value.success) : undefined,
        timedOut: false,
      };
    }),
  );
});
