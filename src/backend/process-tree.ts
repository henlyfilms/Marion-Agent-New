import type { ChildProcess } from "node:child_process";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";

const logger = createMarionLogger("process-tree");

const FORCE_KILL_WAIT_MS = 2_000;

const STUCK_EXIT_WAIT_MS = 3_000;

class ProcessTreeFailed extends Schema.TaggedError<ProcessTreeFailed>()("ProcessTreeFailed", {
  cause: Schema.Defect(),
}) {}

interface ExitingProcess {
  readonly pid?: number | undefined;
  once(event: "exit", listener: () => void): unknown;
  off(event: "exit", listener: () => void): unknown;
}

export function exitAfterSignals(
  child: ExitingProcess,
  signals: { readonly end: () => void; readonly force: () => void },
): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    let wait = setTimeout(() => {
      signals.force();
      wait = setTimeout(() => {
        child.off("exit", exited);
        logger.warn("A process did not exit after a forced stop. Marion Agent does not wait for it.", {
          pid: child.pid,
        });
        resume(Effect.void);
      }, STUCK_EXIT_WAIT_MS);
    }, FORCE_KILL_WAIT_MS);
    const exited = () => {
      clearTimeout(wait);
      resume(Effect.void);
    };
    child.once("exit", exited);
    signals.end();
    return Effect.sync(() => {
      clearTimeout(wait);
      child.off("exit", exited);
    });
  });
}

export const endProcessTree = Effect.fn("ProcessTree.end")(function* (child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  yield* exitAfterSignals(child, {
    end: () => child.kill("SIGTERM"),
    force: () => child.kill("SIGKILL"),
  });
});

export const stopProcessTree = Effect.fn("ProcessTree.stop")(function* (child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  yield* Effect.try({ try: () => child.kill("SIGTERM"), catch: (cause) => new ProcessTreeFailed({ cause }) });
});
