import { createMarionLogger } from "@marion/logging";
import { Effect, Schema, Semaphore } from "effect";
import { writeJsonFileAtomically } from "../atomic-json-file";
import { readVersionedJsonFile } from "../versioned-json-store";

const logger = createMarionLogger("auto-compaction-ledger");

const AUTO_COMPACTION_LEDGER_LIMIT = 5_000;

const AutoCompactionState = Schema.Literals(["reserved", "completed"]);

type AutoCompactionState = typeof AutoCompactionState.Type;

const StoredLedger = Schema.Struct({
  version: Schema.Literal(1),
  chats: Schema.Array(Schema.Struct({ chat: Schema.String, state: AutoCompactionState })),
});

const format = { current: 1, releases: { 1: Schema.decodeUnknownSync(StoredLedger) } };

export class AutoCompactionLedger {
  readonly #path: string | null;
  #writePath: string | null;
  readonly #chats = new Map<string, AutoCompactionState>();
  readonly #completedBefore = new Set<string>();
  readonly #writes = Semaphore.makeUnsafe(1);

  constructor(path: string | null) {
    this.#path = path;
    this.#writePath = path;
  }

  readonly load = Effect.fn("AutoCompactionLedger.load")(function* (this: AutoCompactionLedger) {
    if (this.#path === null) return 0;
    const loaded = yield* readVersionedJsonFile(this.#path, format);
    this.#writePath = loaded.writePath;
    let cleared = 0;
    for (const { chat, state } of loaded.value?.chats ?? []) {
      if (state === "reserved") cleared += 1;
      else this.#chats.set(chat, state);
    }
    if (cleared > 0) {
      logger.info("Cleared automatic compactions that a stopped app left unfinished.", { cleared });
      this.#persist();
    }
    return cleared;
  }).bind(this);

  inProgress(chat: string): boolean {
    return this.#chats.get(chat) === "reserved";
  }

  completed(chat: string): boolean {
    return this.#chats.get(chat) === "completed" || this.#completedBefore.has(chat);
  }

  reserve(chat: string): boolean {
    const state = this.#chats.get(chat);
    if (state === "reserved") return false;
    if (state === "completed") this.#completedBefore.add(chat);
    this.#chats.delete(chat);
    this.#chats.set(chat, "reserved");
    this.#persist();
    return true;
  }

  complete(chat: string): void {
    this.#completedBefore.delete(chat);
    this.#chats.delete(chat);
    this.#chats.set(chat, "completed");
    while (this.#chats.size > AUTO_COMPACTION_LEDGER_LIMIT) {
      const oldest = this.#chats.keys().next().value;
      if (oldest === undefined) break;
      this.#chats.delete(oldest);
      this.#completedBefore.delete(oldest);
    }
    this.#persist();
  }

  release(chat: string): void {
    if (this.#chats.get(chat) !== "reserved") return;
    this.#chats.delete(chat);
    if (this.#completedBefore.delete(chat)) this.#chats.set(chat, "completed");
    this.#persist();
  }

  flush(): Effect.Effect<void> {
    return this.#writes.withPermit(Effect.void);
  }

  #persist(): void {
    const path = this.#writePath;
    if (path === null) return;
    Effect.runFork(
      this.#writes.withPermit(
        Effect.suspend(() =>
          writeJsonFileAtomically(
            path,
            { version: 1, chats: [...this.#chats].map(([chat, state]) => ({ chat, state })) },
            { createDirectory: true },
          ),
        ).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => logger.warn("Could not save the automatic compaction record.", { error: failure.cause })),
          ),
          Effect.uninterruptible,
        ),
      ),
    );
  }
}
