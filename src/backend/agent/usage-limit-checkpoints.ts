import { AGENT_PROVIDERS } from "@marion/contracts/agent-providers";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema, Semaphore } from "effect";
import { writeJsonFileAtomically } from "../atomic-json-file";
import { readVersionedJsonFile } from "../versioned-json-store";

const logger = createMarionLogger("usage-limit-checkpoints");

const UsageLimitCheckpoint = Schema.Struct({
  provider: Schema.Literals(AGENT_PROVIDERS),
  accountId: Schema.NullOr(Schema.String),
  model: Schema.String,
  resetsAt: Schema.NullOr(Schema.Finite),
});

export type UsageLimitCheckpoint = typeof UsageLimitCheckpoint.Type;

const StoredCheckpoints = Schema.Struct({
  version: Schema.Literal(1),
  limits: Schema.Array(UsageLimitCheckpoint),
});

const format = { current: 1, releases: { 1: Schema.decodeUnknownSync(StoredCheckpoints) } };

export class UsageLimitCheckpoints {
  readonly #path: string;
  #writePath: string;
  readonly #writes = Semaphore.makeUnsafe(1);

  constructor(path: string) {
    this.#path = path;
    this.#writePath = path;
  }

  readonly load = Effect.fn("UsageLimitCheckpoints.load")(function* (this: UsageLimitCheckpoints) {
    const loaded = yield* readVersionedJsonFile(this.#path, format);
    this.#writePath = loaded.writePath;
    return loaded.value?.limits ?? [];
  }).bind(this);

  save(limits: () => readonly UsageLimitCheckpoint[]): Effect.Effect<void> {
    return this.#writes.withPermit(
      Effect.suspend(() =>
        writeJsonFileAtomically(this.#writePath, { version: 1, limits: limits() }, { createDirectory: true }),
      ).pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not save provider usage holds.", { error: failure.cause })),
        ),
        Effect.uninterruptible,
      ),
    );
  }
}
