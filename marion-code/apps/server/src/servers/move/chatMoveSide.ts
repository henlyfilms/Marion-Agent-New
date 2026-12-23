import {
  ChatMoveFailureReason,
  ChatMoveId,
  ChatMoveLeft,
  ProjectId,
  ThreadId,
} from "@marion-code/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import {
  ChatMoveArrival,
  type ChatMoveError,
  ChatMoveManifest,
  ChatMovePlace,
  ChatMoveProject,
  GitObjectId,
} from "./chatMovePackage.ts";

const Shape = Schema.Record(Schema.String, Schema.String);

export const ChatMoveCheck = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  place: ChatMovePlace,
  shape: Shape,
  history: Schema.Array(Schema.String),
  project: ChatMoveProject,
  providers: Schema.Array(Schema.String),
  /** Null when the chat can move now. */
  blocked: Schema.NullOr(
    Schema.Struct({ reason: Schema.Literals(["busy", "refused"]), message: Schema.String }),
  ),
  left: Schema.Array(ChatMoveLeft),
});
export type ChatMoveCheck = typeof ChatMoveCheck.Type;

export const ChatMoveDestination = Schema.Struct({
  place: ChatMovePlace,
  shape: Shape,
  copy: Schema.Literals(["none", "moved-away", "here"]),
  /** Why this chat may not come here, or null. */
  blocked: Schema.NullOr(Schema.Struct({ reason: ChatMoveFailureReason, message: Schema.String })),
  known: Schema.Array(GitObjectId),
  project: Schema.NullOr(Schema.Struct({ id: ProjectId, title: Schema.String })),
  providers: Schema.Array(Schema.String),
});
export type ChatMoveDestination = typeof ChatMoveDestination.Type;

export const ChatMoveStatus = Schema.Struct({
  state: Schema.Literals(["none", "receiving", "committed", "cancelled"]),
  arrival: Schema.NullOr(ChatMoveArrival),
  /** Older versions of files there that could not be put back, in this folder. */
  keptIn: Schema.optionalKey(Schema.String),
});
export type ChatMoveStatus = typeof ChatMoveStatus.Type;

const MoveInput = Schema.Struct({ moveId: ChatMoveId });

/** The questions one computer asks another, with what goes in and what comes back. */
export const CHAT_MOVE_ACTIONS = {
  check: { input: Schema.Struct({ threadId: ThreadId }), output: ChatMoveCheck },
  prepare: {
    input: Schema.Struct({
      moveId: ChatMoveId,
      threadId: ThreadId,
      to: ChatMovePlace,
      known: Schema.Array(GitObjectId),
    }),
    /** Null while the computer still packs; ask again. */
    output: Schema.NullOr(ChatMoveManifest),
  },
  seal: { input: MoveInput, output: Schema.Null },
  finish: {
    input: Schema.Struct({ moveId: ChatMoveId, arrival: ChatMoveArrival }),
    output: Schema.Null,
  },
  release: { input: MoveInput, output: Schema.Null },
  describe: {
    input: Schema.Struct({
      threadId: ThreadId,
      history: Schema.Array(Schema.String),
      project: ChatMoveProject,
      projectId: Schema.NullOr(ProjectId),
    }),
    output: ChatMoveDestination,
  },
  begin: { input: Schema.Struct({ manifest: ChatMoveManifest }), output: Schema.Null },
  commit: {
    input: Schema.Struct({
      moveId: ChatMoveId,
      projectId: Schema.NullOr(ProjectId),
      /** True for a chat that does not come from the Mac: it may not bring new permissions along. */
      guarded: Schema.optionalKey(Schema.Boolean),
    }),
    /** Null while the computer still places the files; ask again. */
    output: Schema.NullOr(ChatMoveArrival),
  },
  status: { input: MoveInput, output: ChatMoveStatus },
  cancel: { input: MoveInput, output: ChatMoveStatus },
} as const;

type Input<Action extends keyof typeof CHAT_MOVE_ACTIONS> =
  (typeof CHAT_MOVE_ACTIONS)[Action]["input"]["Type"];

type Result<A> = Effect.Effect<A, ChatMoveError>;

/** What a computer does for a move, whether it sends the chat or receives it. */
export interface ChatMoveSide {
  readonly check: (input: Input<"check">) => Result<ChatMoveCheck>;
  readonly prepare: (input: Input<"prepare">) => Result<ChatMoveManifest | null>;
  readonly readPart: (moveId: string, name: string) => Stream.Stream<Uint8Array, ChatMoveError>;
  /** From here on only an answer from the other computer decides where the chat is. */
  readonly seal: (input: Input<"seal">) => Result<void>;
  readonly finish: (input: Input<"finish">) => Result<void>;
  readonly release: (input: Input<"release">) => Result<void>;
  readonly describe: (input: Input<"describe">) => Result<ChatMoveDestination>;
  readonly begin: (input: Input<"begin">) => Result<void>;
  readonly writePart: <E>(
    moveId: string,
    name: string,
    body: Stream.Stream<Uint8Array, E>,
  ) => Result<void>;
  readonly commit: (input: Input<"commit">) => Result<ChatMoveArrival | null>;
  readonly status: (input: Input<"status">) => Result<ChatMoveStatus>;
  readonly cancel: (input: Input<"cancel">) => Result<ChatMoveStatus>;
}
