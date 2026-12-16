import type { Logger, LogValue } from "@marion/logging";
import { Cause, Effect } from "effect";

export function logFailure(logger: Logger, message: string, context: Record<string, LogValue> = {}) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.sync(() => logger.warn(message, { ...context, error: Cause.squash(cause) })),
      ),
    );
}
