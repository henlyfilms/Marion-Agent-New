import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ToolFailure } from "./toolTypes.ts";

const SEARCH_TIMEOUT = "30 seconds";
const NOTHING_FOUND = 1;

export interface SearchProcess {
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}

export interface SearchInput extends SearchProcess {
  readonly expression: string;
  readonly ignoreCase: boolean;
  readonly files: ReadonlyArray<string>;
  readonly mostLines: number;
}

export interface FoundLine {
  readonly path: string;
  readonly line: string;
  readonly text: string;
}

const foundLine = (output: string): FoundLine | undefined => {
  const pathEnd = output.indexOf("\0");
  const lineEnd = output.indexOf(":", pathEnd);
  return pathEnd < 0 || lineEnd < 0
    ? undefined
    : {
        path: output.slice(0, pathEnd),
        line: output.slice(pathEnd + 1, lineEnd),
        text: output.slice(lineEnd + 1),
      };
};

export const searchFiles = Effect.fn("OllamaSearch.searchFiles")(
  function* (input: SearchInput) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        "grep",
        [
          "-nHIE",
          "--null",
          ...(input.ignoreCase ? ["-i"] : []),
          "-e",
          input.expression,
          "--",
          ...input.files,
        ],
        {
          env: {
            ...input.environment,
            LC_ALL: input.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
          },
          extendEnv: false,
          stdin: "ignore",
          stderr: "ignore",
          forceKillAfter: "1 second",
        },
      ),
    );
    const output = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.take(input.mostLines),
      Stream.runCollect,
    );
    const found = output.flatMap((line) => foundLine(line) ?? []);
    if (found.length > 0) return found;
    const code = Number(yield* child.exitCode);
    if (code > NOTHING_FOUND) {
      return yield* new ToolFailure({
        detail: "The search failed. Make sure that the pattern is a valid regular expression.",
      });
    }
    return found;
  },
  (effect) =>
    effect.pipe(
      Effect.scoped,
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new ToolFailure({ detail: `The search could not run: ${cause.message}` })),
      }),
      Effect.timeoutOption(SEARCH_TIMEOUT),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new ToolFailure({ detail: "The search took too long. Use a simpler pattern." }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    ),
);
