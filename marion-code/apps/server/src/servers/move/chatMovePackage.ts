import {
  ChatMoveFailureReason,
  ChatMoveId,
  ChatMoveLeft,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@marion-code/contracts";
import * as Schema from "effect/Schema";

export const CHAT_MOVE_FORMAT = 1;

/** The name of one file of a move. It never comes from the chat, so it cannot leave its folder. */
const PartName = Schema.String.check(Schema.isPattern(/^[a-z]+(?:-\d{1,6})?$/u));
/** Git takes a name that starts with a dash as an option, so only a number of a commit passes. */
export const GitObjectId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u));

export const ChatMovePart = Schema.Struct({
  name: PartName,
  bytes: Schema.Number,
  sha256: Schema.String,
});
export type ChatMovePart = typeof ChatMovePart.Type;

/** Marks the event that opens a chat that came from another computer. */
export const MOVED_IN_EVENT_PREFIX = "event:chat-move:";

export const ChatMovePlace = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
});
export type ChatMovePlace = typeof ChatMovePlace.Type;

/** What another computer needs to know to find the same project, or to make it. */
export const ChatMoveProject = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  folderName: Schema.String,
  kind: Schema.Literals(["git", "folder"]),
  /** Holds the folders of chats without a project. */
  scratch: Schema.Boolean,
  repositoryKey: Schema.NullOr(Schema.String),
  rootCommit: Schema.NullOr(Schema.String),
  remoteUrl: Schema.NullOr(Schema.String),
  /** The project on the other computer that this one is known to be the same as. */
  peers: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, projectId: ProjectId })),
});
export type ChatMoveProject = typeof ChatMoveProject.Type;

export const ChatMoveSession = Schema.Struct({
  part: PartName,
  driver: Schema.Literals(["claudeAgent", "codex"]),
  instanceId: Schema.String,
  /** Below the folder of the project for Claude, below `sessions` for Codex. */
  path: Schema.String,
});
export type ChatMoveSession = typeof ChatMoveSession.Type;

export const ChatMoveFolderFile = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  executable: Schema.Boolean,
});
export type ChatMoveFolderFile = typeof ChatMoveFolderFile.Type;

export const ChatMoveWork = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("git"),
    bundle: PartName,
    /** The saved states that a rewind goes back to. */
    states: Schema.NullOr(PartName),
    stateRefs: Schema.Array(Schema.Struct({ ref: Schema.String, commit: GitObjectId })),
    branch: Schema.NullOr(Schema.String),
    tip: GitObjectId,
    tree: GitObjectId,
    snapshot: GitObjectId,
    /** The folder of the chat inside the repository, or empty for the repository itself. */
    prefix: Schema.String.check(
      Schema.isPattern(/^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))/u, { expected: "a folder inside" }),
    ),
    lfs: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
    archive: Schema.NullOr(PartName),
    files: Schema.Array(ChatMoveFolderFile),
  }),
]);
export type ChatMoveWork = typeof ChatMoveWork.Type;

export const ChatMoveManifest = Schema.Struct({
  format: Schema.Literal(CHAT_MOVE_FORMAT),
  moveId: ChatMoveId,
  from: ChatMovePlace,
  threadId: ThreadId,
  title: Schema.String,
  /** The chat first, then everything inside its view. */
  threads: Schema.Array(ThreadId),
  /** Chats this one was branched from. They stay, and lend their older messages. */
  sources: Schema.Array(Schema.Struct({ threadId: ThreadId, rows: PartName })),
  /** Every move of this chat so far, oldest first and this one last. */
  history: Schema.Array(Schema.String),
  shape: Schema.Record(Schema.String, Schema.String),
  /** The folder the chat worked in. */
  root: Schema.String,
  project: ChatMoveProject,
  rows: PartName,
  sessions: Schema.Array(ChatMoveSession),
  attachments: Schema.Array(Schema.Struct({ part: PartName, path: Schema.String })),
  work: ChatMoveWork,
  parts: Schema.Array(ChatMovePart),
  left: Schema.Array(ChatMoveLeft),
});
export type ChatMoveManifest = typeof ChatMoveManifest.Type;

export const ChatMoveArrival = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  root: Schema.String,
  branch: Schema.NullOr(Schema.String),
  /** Files here that differed from the ones that came, kept in this folder. */
  replaced: Schema.Array(Schema.String),
  replacedIn: Schema.NullOr(Schema.String),
  createdProject: Schema.Boolean,
  notes: Schema.Array(ChatMoveLeft),
});
export type ChatMoveArrival = typeof ChatMoveArrival.Type;

export class ChatMoveError extends Schema.TaggedError<ChatMoveError>()("ChatMoveError", {
  reason: ChatMoveFailureReason,
  message: Schema.String,
}) {}
