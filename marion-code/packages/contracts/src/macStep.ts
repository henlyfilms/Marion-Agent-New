import * as Schema from "effect/Schema";

import { EnvironmentId, isNonBlank, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { hasOnlyPairedSurrogates } from "./threadMetadataMcp.ts";

/** What a computer without macOS does when a step needs the owner's Mac. */
export const MacStepsSetting = Schema.Literals(["ask", "without"]);
export type MacStepsSetting = typeof MacStepsSetting.Type;

/** A program gets these characters changed or cut, so it would not run what the card shows. */
const arrivesUnchanged = Schema.makeFilter(
  (text: string) => hasOnlyPairedSurrogates(text) && !text.includes("\0"),
  { message: "Must be text without null characters or broken Unicode" },
);
const exactText = (maximum: number) =>
  Schema.String.check(isNonBlank, Schema.isMaxLength(maximum), arrivesUnchanged);

export const MAC_STEP_OUTPUT_LIMIT = 8_000;
export const MacStepCommand = exactText(4_000);
export const MacStepFolder = exactText(1_000).check(
  Schema.isPattern(/^(?:\/|~$|~\/)/u, { message: "Must start with / or ~/" }),
);
export const MacStepReason = exactText(500);

export const MacStepResult = Schema.Struct({
  outcome: Schema.Literals(["finished", "timed_out", "stopped", "not_started", "unknown"]),
  /** Null when the command did not end by itself. */
  exitCode: Schema.NullOr(Schema.Int),
  /** The end of what the command wrote. */
  output: Schema.String.check(Schema.isMaxLength(MAC_STEP_OUTPUT_LIMIT)),
  outputCut: Schema.Boolean,
});
export type MacStepResult = typeof MacStepResult.Type;

export const MacStepAnswer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("declined") }),
  Schema.Struct({ type: Schema.Literal("ran"), result: MacStepResult }),
]);
export type MacStepAnswer = typeof MacStepAnswer.Type;

const MacStepKey = {
  environmentId: EnvironmentId,
  threadId: ThreadId,
  turnItemId: TurnItemId,
};

/** What the owner saw on the card and decided on this Mac. */
export const MacStepDecision = Schema.Struct({
  ...MacStepKey,
  command: MacStepCommand,
  folder: Schema.NullOr(MacStepFolder),
  allow: Schema.Boolean,
});
export type MacStepDecision = typeof MacStepDecision.Type;

/** A decided step, kept on the Mac until the computer of its chat has the answer. */
export const DecidedMacStep = Schema.Struct({
  ...MacStepKey,
  command: Schema.String,
  folder: Schema.NullOr(Schema.String),
  /** Null while it runs. */
  answer: Schema.NullOr(MacStepAnswer),
});
export type DecidedMacStep = typeof DecidedMacStep.Type;

export const StoredMacStep = Schema.Struct({ step: DecidedMacStep, reported: Schema.Boolean });
export type StoredMacStep = typeof StoredMacStep.Type;

export const MacStepRef = Schema.Struct({
  environmentId: EnvironmentId,
  turnItemId: TurnItemId,
});
export type MacStepRef = typeof MacStepRef.Type;

export const MacStepAnswerInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  /** `confirm` changes nothing: it fails unless the request may still run. */
  answer: Schema.Union([Schema.Struct({ type: Schema.Literal("confirm") }), MacStepAnswer]),
});
export type MacStepAnswerInput = typeof MacStepAnswerInput.Type;

export class MacStepRequestError extends Schema.TaggedError<MacStepRequestError>()(
  "MacStepRequestError",
  {
    /** `closed` stays closed. After `failed`, the same answer can be sent again. */
    reason: Schema.Literals(["closed", "failed"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "closed"
      ? "This request is no longer open."
      : "That computer could not save the answer.";
  }
}
