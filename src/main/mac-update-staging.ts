import { Effect, Schema } from "effect";

export const SQUIRREL_STAGE_TIMEOUT_MS = 120_000;

export interface SquirrelUpdater {
  checkForUpdates(): void;
  once(event: "update-downloaded", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "update-downloaded", listener: () => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
}

export class SquirrelStageFailed extends Schema.TaggedError<SquirrelStageFailed>()("SquirrelStageFailed", {
  cause: Schema.Defect(),
}) {}

export function stageSquirrelUpdate(
  updater: SquirrelUpdater,
  timeoutMs: number = SQUIRREL_STAGE_TIMEOUT_MS,
): Effect.Effect<void, SquirrelStageFailed> {
  return Effect.callback<void, SquirrelStageFailed>((resume) => {
    const staged = () => {
      forget();
      resume(Effect.void);
    };
    const failed = (error: Error) => {
      forget();
      resume(Effect.fail(new SquirrelStageFailed({ cause: error })));
    };
    const forget = () => {
      updater.removeListener("update-downloaded", staged);
      updater.removeListener("error", failed);
    };
    updater.once("update-downloaded", staged);
    updater.once("error", failed);
    try {
      updater.checkForUpdates();
    } catch (error) {
      failed(error instanceof Error ? error : new Error(String(error)));
    }
    return Effect.sync(forget);
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(new SquirrelStageFailed({ cause: new Error("Squirrel.Mac did not stage the update in time.") })),
    }),
  );
}

const SIGNATURE_REJECTED = /did not pass validation|code requirement|code signature/iu;

export function isSignatureRejection(cause: unknown): boolean {
  return SIGNATURE_REJECTED.test(cause instanceof Error ? cause.message : String(cause));
}
