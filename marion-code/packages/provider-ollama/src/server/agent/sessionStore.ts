import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { OllamaMessage } from "./ollamaChat.ts";

const SESSION_ID = /^ollama-[0-9a-f-]{36}$/;

const StoredSession = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  model: Schema.String,
  messages: Schema.Array(OllamaMessage),
});
export type StoredSession = typeof StoredSession.Type;

const StoredSessionJson = Schema.fromJsonString(StoredSession);
const encodeSession = Schema.encodeEffect(StoredSessionJson);
const decodeSession = Schema.decodeUnknownEffect(StoredSessionJson);

export class SessionStoreError extends Schema.TaggedError<SessionStoreError>()(
  "SessionStoreError",
  { operation: Schema.Literals(["read", "write"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return this.operation === "read"
      ? "The saved history of this Ollama session cannot be read."
      : "The history of this Ollama session cannot be saved. Make sure that the disk is not full.";
  }
}

const sessionPath = Effect.fn("OllamaSessions.sessionPath")(function* (
  directory: string,
  id: string,
) {
  const path = yield* Path.Path;
  return SESSION_ID.test(id) ? path.join(directory, `${id}.json`) : undefined;
});

export const readSession = Effect.fn("OllamaSessions.readSession")(function* (
  directory: string,
  id: string,
): Effect.fn.Return<
  StoredSession | undefined,
  SessionStoreError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* sessionPath(directory, id);
  if (path === undefined) return undefined;
  const text = yield* fileSystem.readFileString(path).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone,
    ),
    Effect.mapError((cause) => new SessionStoreError({ operation: "read", cause })),
  );
  if (Option.isNone(text)) return undefined;
  return yield* decodeSession(text.value).pipe(
    Effect.mapError((cause) => new SessionStoreError({ operation: "read", cause })),
  );
});

export const writeSession = Effect.fn("OllamaSessions.writeSession")(
  function* (directory: string, session: StoredSession) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* sessionPath(directory, session.id);
    if (path === undefined) return;
    const text = yield* encodeSession(session);
    const draft = `${path}.new`;
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fileSystem.writeFileString(draft, text, { mode: 0o600 });
    yield* fileSystem.rename(draft, path);
  },
  Effect.mapError((cause) => new SessionStoreError({ operation: "write", cause })),
);

export const removeSession = Effect.fn("OllamaSessions.removeSession")(function* (
  directory: string,
  id: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* sessionPath(directory, id);
  if (path !== undefined) yield* fileSystem.remove(path, { force: true }).pipe(Effect.ignore);
});
