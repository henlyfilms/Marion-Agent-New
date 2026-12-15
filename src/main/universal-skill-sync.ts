import type { InstalledSkill } from "@marion/contracts/ipc";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import type { SkillMarketplaceService } from "./skill-marketplace-service";

const logger = createMarionLogger("universal-skill-sync");

const LOCAL_SKILL_PREFIX = "local-skill-";

export interface UniversalSkillSyncOptions {
  readonly skills: Pick<SkillMarketplaceService, "listInstalled" | "installLocal" | "requireLocalLibrary">;
  readonly agentIds: () => readonly string[];
  readonly universalSkillIds: () => readonly string[];
}

export type UniversalSkillStep = "install" | "upgrade" | "current" | "keepOwnerEdit";

export function universalSkillStep(installed: InstalledSkill | undefined, revision: number): UniversalSkillStep {
  if (!installed) return "install";
  if (installed.installedVersion >= revision) return "current";
  if (installed.state === "modified") return "keepOwnerEdit";
  return "upgrade";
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
    if (Result.isFailure(found)) {
      logger.error("The local skill library is not available, so universal skills were not synced.", {
        error: toLogValue(found.failure),
      });
      return;
    }
    const library = found.success;
    const revisions = new Map<string, number>();
    for (const skillId of skillIds) {
      const revision = yield* Effect.result(library.revision(skillId));
      if (Result.isFailure(revision)) {
        logger.warn("A universal skill is not in the local library.", {
          skillId,
          error: toLogValue(revision.failure.cause),
        });
        continue;
      }
      revisions.set(skillId, revision.success);
    }
    for (const agentId of this.#options.agentIds()) {
      const listed = yield* Effect.result(this.#options.skills.listInstalled(agentId));
      if (Result.isFailure(listed)) {
        logger.warn("Unable to read the installed skills of an agent.", {
          agentId,
          error: toLogValue(listed.failure.cause),
        });
        continue;
      }
      const installed = new Map(listed.success.map((skill) => [skill.skillId, skill]));
      for (const [skillId, revision] of revisions) {
        const step = universalSkillStep(installed.get(skillId), revision);
        if (step === "current") continue;
        if (step === "keepOwnerEdit") {
          logger.info("Kept an edited copy of a universal skill; the newer revision was not installed.", {
            agentId,
            skillId,
            revision,
          });
          continue;
        }
        const done = yield* Effect.result(this.#options.skills.installLocal({ agentId, skillId, revision }));
        if (Result.isFailure(done))
          logger.warn(
            step === "install"
              ? "Unable to install a universal skill for an agent."
              : "Unable to upgrade a universal skill for an agent.",
            { agentId, skillId, revision, error: toLogValue(done.failure.cause) },
          );
      }
    }
  });
}
