import type { DesktopSshEnvironmentTarget } from "@marion-code/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { buildSshChildEnvironment } from "./auth.ts";
import { baseSshArgs, buildSshHostSpecEffect, resolveSshCommand } from "./command.ts";
import { SshCommandError } from "./errors.ts";

const READY = "marion-sign-in-ready";
const ENDING = "marion-sign-in-ending";
const LONGEST_SIGN_IN_SECONDS = 900;

/** Ends by itself when nothing on that computer listens on the port any more. */
export function signInReturnScript(port: number): string {
  const listening = `:${port.toString(16).toUpperCase().padStart(4, "0")} [0-9A-F]+:[0-9A-F]+ 0A`;
  return [
    `echo ${READY}`,
    "n=0",
    `while [ $n -lt ${LONGEST_SIGN_IN_SECONDS} ] && cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -qE "${listening}"; do sleep 1; n=$((n+1)); done`,
    `echo ${ENDING}`,
    "sleep 2",
  ].join("; ");
}

const refusal = (stderr: string, exitCode: number | null, cause?: unknown) =>
  new SshCommandError({
    command: ["ssh"],
    exitCode,
    stderr,
    message: /address already in use|cannot listen to port/iu.test(stderr)
      ? "Another program on this Mac is waiting for a sign-in right now. Finish or cancel that one, then try again."
      : "The sign-in could not reach that computer. Try again.",
    ...(cause === undefined ? {} : { cause }),
  });

/**
 * A provider's sign-in page answers to a port on `localhost`. This carries that port from this
 * computer to `target`, so the program that waits there gets the answer. Runs until the sign-in
 * ends there; `ready` completes once the browser can open. After `onEnding` it takes no new page.
 */
export const carrySignInReturn = Effect.fn("ssh/signInReturn.carry")(
  function* (
    target: DesktopSshEnvironmentTarget,
    port: number,
    ready: Deferred.Deferred<void, SshCommandError>,
    onEnding: Effect.Effect<void> = Effect.void,
  ) {
    const hostSpec = yield* buildSshHostSpecEffect(target);
    const env = yield* buildSshChildEnvironment({ interactiveAuth: false });
    const command = yield* resolveSshCommand;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const args = [
      ...baseSshArgs(target, { batchMode: "yes" }),
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPath=none",
      "-T",
      "-L",
      `127.0.0.1:${port}:localhost:${port}`,
      "-L",
      `[::1]:${port}:localhost:${port}`,
      "--",
      hostSpec,
      `sh -c '${signInReturnScript(port)}'`,
    ];
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, { env, extendEnv: true, stdin: "ignore" }),
    );
    let stderr = "";
    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) =>
        Effect.sync(() => {
          stderr = (stderr + text).slice(-2_000);
        }),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        line.trim() === READY
          ? Deferred.succeed(ready, undefined)
          : line.trim() === ENDING
            ? onEnding
            : Effect.void,
      ),
      Effect.ignore,
      Effect.timeoutOption(`${LONGEST_SIGN_IN_SECONDS + 60} seconds`),
      Effect.flatMap((ended) => (Option.isNone(ended) ? Effect.ignore(child.kill()) : Effect.void)),
    );
    const exitCode = Number(yield* child.exitCode);
    yield* Deferred.fail(ready, refusal(stderr, exitCode));
  },
  Effect.scoped,
  (carried, _target, _port, ready, _onEnding) =>
    Effect.catch(carried, (cause) => Deferred.fail(ready, refusal("", null, cause))),
);
