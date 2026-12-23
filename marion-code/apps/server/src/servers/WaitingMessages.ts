import { type MessageId, StoredWaitingMessage, type WaitingMessage } from "@marion-code/contracts";
import { writeFileStringAtomically } from "@marion-code/shared/atomicWrite";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export class WaitingMessagesError extends Schema.TaggedError<WaitingMessagesError>()(
  "WaitingMessagesError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Marion could not save the waiting messages on this Mac.";
  }
}

/**
 * The replies that wait on this Mac for a computer that does not answer. Each one is a file of its
 * own, so that they outlive a restart, a new port of this server and a cleared browser store.
 */
export class WaitingMessages extends Context.Service<
  WaitingMessages,
  {
    /** In the order in which the owner sent them. */
    readonly list: Effect.Effect<ReadonlyArray<WaitingMessage>, WaitingMessagesError>;
    /** Adds the message at the end, or replaces it where it stands. */
    readonly save: (message: WaitingMessage) => Effect.Effect<void, WaitingMessagesError>;
    readonly remove: (messageId: MessageId) => Effect.Effect<void, WaitingMessagesError>;
  }
>()("marion-code/servers/WaitingMessages") {}

const Stored = Schema.fromJsonString(StoredWaitingMessage);
const decodeStored = Schema.decodeUnknownEffect(Stored);
const encodeStored = Schema.encodeEffect(Stored);
const toError = (cause: unknown) => new WaitingMessagesError({ cause });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const context = Context.make(FileSystem.FileSystem, fileSystem).pipe(
    Context.add(Path.Path, path),
    Context.add(HostProcess.Platform, yield* HostProcess.Platform),
  );
  const lock = Semaphore.makeUnsafe(1);
  const folder = path.join(config.stateDir, "waiting-messages");
  const fileOf = (messageId: MessageId) => path.join(folder, `${messageId}.json`);

  const readAll = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(folder))) return [];
    const names = (yield* fileSystem.readDirectory(folder)).filter((name) =>
      name.endsWith(".json"),
    );
    const read = yield* Effect.forEach(names, (name) =>
      fileSystem.readFileString(path.join(folder, name)).pipe(
        Effect.flatMap(decodeStored),
        Effect.tapError((cause) =>
          Effect.logWarning("waiting-messages.unreadable", { name, cause: String(cause) }),
        ),
        Effect.option,
      ),
    );
    return read.flatMap(Option.toArray).toSorted((left, right) => left.order - right.order);
  });

  return WaitingMessages.of({
    list: readAll.pipe(
      Effect.map((stored) => stored.map(({ message }) => message)),
      lock.withPermit,
      Effect.mapError(toError),
    ),
    save: Effect.fn("WaitingMessages.save")(
      function* (message) {
        const stored = yield* readAll;
        const known = stored.find((entry) => entry.message.messageId === message.messageId);
        const order = known?.order ?? (stored.at(-1)?.order ?? 0) + 1;
        yield* writeFileStringAtomically({
          filePath: fileOf(message.messageId),
          contents: yield* encodeStored({ order, message }),
        });
      },
      Effect.provideContext(context),
      lock.withPermit,
      Effect.mapError(toError),
    ),
    remove: Effect.fn("WaitingMessages.remove")(
      function* (messageId) {
        yield* fileSystem.remove(fileOf(messageId), { force: true });
      },
      lock.withPermit,
      Effect.mapError(toError),
    ),
  });
});

export const layer = Layer.effect(WaitingMessages, make);
