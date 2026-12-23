// @effect-diagnostics nodeBuiltinImport:off
import { MAC_STEP_OUTPUT_LIMIT, type MacStepResult } from "@marion-code/contracts";
import { signalProcessGroup } from "@marion-code/provider-core/server/processGroup";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

export const MacStepTimeLimit = Context.Reference<Duration.Input>(
  "marion-code/servers/MacStepTimeLimit",
  { defaultValue: () => "10 minutes" },
);

/** What a login shell starts from. Everything else in this server's environment stays out. */
const PASSED_VARIABLES = [
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSH_AUTH_SOCK",
  "__CF_USER_TEXT_ENCODING",
];
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const KEPT_BYTES = MAC_STEP_OUTPUT_LIMIT * 8;

const ownShell = () => {
  try {
    return NodeOS.userInfo().shell || "/bin/zsh";
  } catch {
    return "/bin/zsh";
  }
};

/** Keeps only the end, so that a command that writes without limit cannot fill the memory. */
const outputEnd = () => {
  let kept = Buffer.alloc(0);
  let cut = false;
  return {
    add: (chunk: Buffer) => {
      const all = Buffer.concat([kept, chunk]);
      cut ||= all.length > KEPT_BYTES;
      kept = all.subarray(-KEPT_BYTES);
    },
    read: (): Pick<MacStepResult, "output" | "outputCut"> => {
      const text = NodeUtil.stripVTControlCharacters(kept.toString("utf8")).replaceAll("\0", "");
      return {
        output: text.slice(-MAC_STEP_OUTPUT_LIMIT).replace(/^[\uDC00-\uDFFF]/u, ""),
        outputCut: cut || text.length > MAC_STEP_OUTPUT_LIMIT,
      };
    },
  };
};

const signalGroup = (pid: number, signal: NodeJS.Signals) =>
  Effect.sync(() => {
    try {
      signalProcessGroup(pid, signal);
    } catch {
      return;
    }
  });

/** Waits for the word `done`. The end of its input without that word means that this server is gone. */
const GUARD = `read -r word && [ "$word" = done ] && exit
kill -s TERM -- "-$1"
sleep 3
kill -s KILL -- "-$1"`;

/**
 * A process of its own that ends the group of `pid` if this server goes away before `done`, also
 * after a crash or a forced stop, when nothing here can run any more.
 */
export const guardProcessGroup = (pid: number): { readonly done: () => void } => {
  const guard = NodeChildProcess.spawn("/bin/sh", ["-c", GUARD, "marion-mac-step", String(pid)], {
    cwd: "/",
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    env: { PATH: SYSTEM_PATH },
  });
  guard.on("error", () => undefined);
  guard.stdin.on("error", () => undefined);
  guard.unref();
  return { done: () => guard.stdin.end("done\n") };
};

/**
 * Runs `command` once in the owner's login shell and ends everything that it started: when it
 * finishes, at the time limit, on `stop`, and when this server closes or crashes.
 */
export const runMacStep = Effect.fn("macStep.run")(function* (
  step: { readonly command: string; readonly folder: string | null },
  stop: Deferred.Deferred<void>,
) {
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const limit = yield* MacStepTimeLimit;
  const shell = ownShell();
  const output = outputEnd();
  const exited = Deferred.makeUnsafe<number | null>();
  const closed = Deferred.makeUnsafe<void>();
  const started = Deferred.makeUnsafe<number, string>();
  const folder = NodePath.resolve(step.folder?.replace(/^~(?=\/|$)/u, () => home) ?? home);
  if (!NodeFS.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    return {
      outcome: "not_started",
      exitCode: null,
      output: "This folder is not on the Mac.",
      outputCut: false,
    } satisfies MacStepResult;
  }

  const spawnShell = Effect.sync(() => {
    const child = NodeChildProcess.spawn(shell, ["-l", "-c", step.command], {
      cwd: folder,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        HOME: home,
        ...Object.fromEntries(
          PASSED_VARIABLES.flatMap((name) =>
            environment[name] === undefined ? [] : [[name, environment[name]]],
          ),
        ),
        SHELL: shell,
        PATH: SYSTEM_PATH,
      },
    });
    const guard = child.pid === undefined ? undefined : guardProcessGroup(child.pid);
    child.stdout.on("data", output.add);
    child.stderr.on("data", output.add);
    child.once("spawn", () => Deferred.doneUnsafe(started, Effect.succeed(child.pid ?? 0)));
    child.once("error", (error) => Deferred.doneUnsafe(started, Effect.fail(error.message)));
    child.once("exit", (code) => Deferred.doneUnsafe(exited, Effect.succeed(code)));
    child.once("close", () => Deferred.doneUnsafe(closed, Effect.void));
    return { child, guard };
  });

  const end = Effect.fnUntraced(function* ({ child, guard }: Effect.Success<typeof spawnShell>) {
    const { pid } = child;
    if (pid === undefined) return;
    if (!(yield* Deferred.isDone(exited))) {
      yield* signalGroup(pid, "SIGTERM");
      yield* Deferred.await(exited).pipe(Effect.timeoutOption("3 seconds"));
    }
    yield* signalGroup(pid, "SIGKILL");
    guard?.done();
    yield* Deferred.await(closed).pipe(Effect.timeoutOption("1 second"));
    child.stdout?.destroy();
    child.stderr?.destroy();
  });

  return yield* Effect.acquireUseRelease(
    spawnShell,
    () =>
      Deferred.await(started).pipe(
        Effect.andThen(
          Effect.raceFirst(
            Effect.map(Deferred.await(exited), (exitCode) => ({
              outcome: "finished" as const,
              exitCode,
            })),
            Effect.as(Deferred.await(stop), { outcome: "stopped" as const, exitCode: null }),
          ),
        ),
        Effect.timeoutOrElse({
          duration: limit,
          orElse: () => Effect.succeed({ outcome: "timed_out" as const, exitCode: null }),
        }),
        Effect.catch((message) =>
          Effect.sync(() => {
            output.add(Buffer.from(message));
            return { outcome: "not_started" as const, exitCode: null };
          }),
        ),
      ),
    end,
  ).pipe(Effect.map((ended): MacStepResult => ({ ...ended, ...output.read() })));
});
