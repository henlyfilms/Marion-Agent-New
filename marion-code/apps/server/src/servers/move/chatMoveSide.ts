import { ChatMoveLeft, ProjectId, ThreadId } from "@marion-code/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import {
  ChatMoveArrival,
  type ChatMoveError,
  ChatMoveManifest,
  ChatMovePlace,
  ChatMoveProject,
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
  known: Schema.Array(Schema.String),
  project: Schema.NullOr(Schema.Struct({ id: ProjectId, title: Schema.String })),
  providers: Schema.Array(Schema.String),
});
export type ChatMoveDestination = typeof ChatMoveDestination.Type;

export const ChatMoveStatus = Schema.Struct({
  state: Schema.Literals(["none", "receiving", "committed", "cancelled"]),
  arrival: Schema.NullOr(ChatMoveArrival),
});
export type ChatMoveStatus = typeof ChatMoveStatus.Type;

const MoveInput = Schema.Struct({ moveId: Schema.String });

/** The questions one computer asks another, with what goes in and what comes back. */
export const CHAT_MOVE_ACTIONS = {
  check: { input: Schema.Struct({ threadId: ThreadId }), output: ChatMoveCheck },
  prepare: {
    input: Schema.Struct({
      moveId: Schema.String,
      threadId: ThreadId,
      to: ChatMovePlace,
      known: Schema.Array(Schema.String),
    }),
    output: ChatMoveManifest,
  },
  seal: { input: MoveInput, output: Schema.Null },
  finish: {
    input: Schema.Struct({ moveId: Schema.String, arrival: ChatMoveArrival }),
    output: Schema.Null,
  },
  release: { input: MoveInput, output: Schema.Null },
  describe: {
    input: Schema.Struct({
      threadId: ThreadId,
      project: ChatMoveProject,
      projectId: Schema.NullOr(ProjectId),
    }),
    output: ChatMoveDestination,
  },
  begin: { input: Schema.Struct({ manifest: ChatMoveManifest }), output: Schema.Null },
  commit: {
    input: Schema.Struct({ moveId: Schema.String, projectId: Schema.NullOr(ProjectId) }),
    output: ChatMoveArrival,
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
  readonly prepare: (input: Input<"prepare">) => Result<ChatMoveManifest>;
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
  readonly commit: (input: Input<"commit">) => Result<ChatMoveArrival>;
  readonly status: (input: Input<"status">) => Result<ChatMoveStatus>;
  readonly cancel: (input: Input<"cancel">) => Result<ChatMoveStatus>;
}
