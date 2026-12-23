import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { DesktopSshEnvironmentTargetSchema } from "./ipc.ts";

/** The number of one move. It names a folder on each computer, so it can hold nothing else. */
export const ChatMoveId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{8,64}$/u));
export type ChatMoveId = typeof ChatMoveId.Type;

/** Something that does not go along, in words for the owner. */
export const ChatMoveLeft = Schema.Struct({ what: Schema.String, why: Schema.String });
export type ChatMoveLeft = typeof ChatMoveLeft.Type;

/** `busy` clears by itself; `both-changed` and `version` need the owner. */
export const ChatMoveFailureReason = Schema.Literals([
  "busy",
  "refused",
  "both-changed",
  "version",
  "cancelled",
  "unreachable",
  "failed",
]);
export type ChatMoveFailureReason = typeof ChatMoveFailureReason.Type;

/** A computer that takes part in a move: null is this Mac, else one reached through SSH. */
export const ChatMoveEnd = Schema.NullOr(DesktopSshEnvironmentTargetSchema);
export type ChatMoveEnd = typeof ChatMoveEnd.Type;

export const ChatMoveRequest = Schema.Struct({
  threadId: ThreadId,
  from: ChatMoveEnd,
  to: ChatMoveEnd,
  /** The project there that the chat joins; null finds the same project or makes it. */
  projectId: Schema.NullOr(ProjectId),
  /** What the window calls the other computer, until that computer answers with its name. */
  toLabel: Schema.optionalKey(Schema.String),
});
export type ChatMoveRequest = typeof ChatMoveRequest.Type;

/** What a move would do, before it starts. */
export const ChatMovePreview = Schema.Struct({
  title: Schema.String,
  toLabel: Schema.String,
  blocked: Schema.NullOr(Schema.Struct({ reason: ChatMoveFailureReason, message: Schema.String })),
  /** The project there that the chat joins, or null when it is made. */
  projectTitle: Schema.NullOr(Schema.String),
  left: Schema.Array(ChatMoveLeft),
});
export type ChatMovePreview = typeof ChatMovePreview.Type;

export const ChatMovePhase = Schema.Literals([
  "preparing",
  "sending",
  "committing",
  "finishing",
  "undoing",
  "done",
  "failed",
  "cancelled",
]);
export type ChatMovePhase = typeof ChatMovePhase.Type;

export const ChatMoveProgress = Schema.Struct({
  moveId: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  toLabel: Schema.String,
  phase: ChatMovePhase,
  /** True while a computer does not answer and Marion tries again. */
  waiting: Schema.Boolean,
  /** True while the owner may open the chat on this Mac without the answer of the other computer. */
  canOpenHere: Schema.optionalKey(Schema.Boolean),
  /** True for a move that ended and that no window showed to the owner yet. */
  untold: Schema.optionalKey(Schema.Boolean),
  sentBytes: Schema.Number,
  totalBytes: Schema.Number,
  left: Schema.Array(ChatMoveLeft),
  /** The part of `left` that the first check could not know yet. */
  late: Schema.optionalKey(Schema.Array(ChatMoveLeft)),
  error: Schema.NullOr(Schema.Struct({ reason: ChatMoveFailureReason, message: Schema.String })),
  arrival: Schema.NullOr(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      projectId: ProjectId,
      root: Schema.String,
      replaced: Schema.Array(Schema.String),
      replacedIn: Schema.NullOr(Schema.String),
    }),
  ),
});
export type ChatMoveProgress = typeof ChatMoveProgress.Type;
