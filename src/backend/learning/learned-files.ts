import { createMarionLogger } from "@marion/logging";
import { Effect } from "effect";
import type { LearnedFileItem } from "./learned-block";
import { writeLearnedFiles } from "./living-files";

const logger = createMarionLogger("learned-files");
const RETRY_MS = 2_000;

interface LearnedFilesAgent {
  readonly id: string;
  readonly workspacePath: string;
}

export interface LearnedFilesOptions {
  agents(): readonly LearnedFilesAgent[];
  items(agentId: string): readonly LearnedFileItem[];
}

export class LearnedFiles {
  readonly #options: LearnedFilesOptions;
  readonly #changed = new Set<string>();
  readonly #written = new Map<string, string>();
  #running = false;
  #disposed = false;

  constructor(options: LearnedFilesOptions) {
    this.#options = options;
  }

  refreshAll(): void {
    this.refresh(...this.#options.agents().map((agent) => agent.id));
  }

  refresh(...agentIds: readonly string[]): void {
    if (this.#disposed) return;
    for (const agentId of agentIds) this.#changed.add(agentId);
    if (this.#running || this.#changed.size === 0) return;
    this.#running = true;
    Effect.runFork(
      this.#writeChanged().pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#running = false;
            if (this.#changed.size > 0) this.refresh();
          }),
        ),
      ),
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#changed.clear();
  }

  readonly #writeChanged = Effect.fn("LearnedFiles.writeChanged")(function* (this: LearnedFiles) {
    yield* Effect.yieldNow;
    for (const agentId of [...this.#changed]) {
      this.#changed.delete(agentId);
      const agent = this.#options.agents().find((candidate) => candidate.id === agentId);
      if (agent && !this.#disposed) yield* this.#write(agent);
    }
  }).bind(this);

  #write(agent: LearnedFilesAgent): Effect.Effect<void> {
    const write = Effect.suspend(() => {
      const items = this.#options.items(agent.id);
      const content = JSON.stringify([agent.workspacePath, items]);
      if (this.#written.get(agent.id) === content) return Effect.void;
      return writeLearnedFiles(agent.workspacePath, items).pipe(
        Effect.flatMap((result) =>
          Effect.sync(() => {
            this.#written.set(agent.id, content);
            for (const { file, reason } of result.skipped)
              logger.warn("A living file was left as it is, so it does not show what the agent learned.", {
                agentId: agent.id,
                file,
                reason,
              });
          }),
        ),
      );
    });
    return write.pipe(
      Effect.catch(() => Effect.sleep(RETRY_MS).pipe(Effect.andThen(write))),
      Effect.catchCause((cause) =>
        Effect.sync(() =>
          logger.warn("Could not write what an agent learned to its living files.", {
            agentId: agent.id,
            error: cause,
          }),
        ),
      ),
    );
  }
}
