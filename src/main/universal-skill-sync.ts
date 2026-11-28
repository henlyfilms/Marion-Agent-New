import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Result } from "effect";
import type { SkillMarketplaceService } from "./skill-marketplace-service";

const logger = createOpenBotLogger("universal-skill-sync");

const LOCAL_SKILL_PREFIX = "local-skill-";

export interface UniversalSkillSyncOptions {
  readonly skills: Pick<SkillMarketplaceService, "lockedSkillIds" | "installLocal" | "requireLocalLibrary">;
  readonly agentIds: () => readonly string[];
  readonly universalSkillIds: () => readonly string[];
}

export class UniversalSkillSync {
  readonly #options: UniversalSkillSyncOptions;
  #running = false;
  #again = false;

  constructor(options: UniversalSkillSyncOptions) {
    this.#options = options;
  }

  #agentKey = "";

  agentsChanged(): void {
    const key = [...this.#options.agentIds()].sort().join(",");
    if (key === this.#agentKey) return;
    this.#agentKey = key;
    this.request();
  }

  request(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    Effect.runFork(
      this.#sync().pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#running = false;
            if (!this.#again) return;
            this.#again = false;
            this.request();
          }),
        ),
      ),
    );
  }

  readonly #sync = Effect.fn("UniversalSkillSync.sync")(function* (this: UniversalSkillSync) {
    const skillIds = this.#options.universalSkillIds().filter((id) => id.startsWith(LOCAL_SKILL_PREFIX));
    if (skillIds.length === 0) return;
    const found = yield* Effect.result(Effect.try(() => this.#options.skills.requireLocalLibrary()));
    if (Result.isFailure(found)) return;
    const library = found.success;
    for (const agentId of this.#options.agentIds()) {
      const installed = yield* Effect.result(this.#options.skills.lockedSkillIds(agentId));
      if (Result.isFailure(installed)) continue;
      for (const skillId of skillIds) {
        if (installed.success.includes(skillId)) continue;
        const revision = yield* Effect.result(library.revision(skillId));
        if (Result.isFailure(revision)) {
          logger.warn("A universal skill is not in the local library.", { error: toLogValue(revision.failure.cause) });
          continue;
        }
        const done = yield* Effect.result(
          this.#options.skills.installLocal({ agentId, skillId, revision: revision.success }),
        );
        if (Result.isFailure(done))
          logger.warn("Unable to install a universal skill for an agent.", { error: toLogValue(done.failure.cause) });
      }
    }
  });
}
