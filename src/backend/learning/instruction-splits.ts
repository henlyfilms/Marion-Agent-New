import {
  LEARNING_INSTRUCTION_SPLIT_LIMIT,
  type LearningInstructionSplit,
  type LearningResult,
} from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Effect, Option } from "effect";
import type { LearningInstructionSplits } from "./learning-service";
import { readInstructionSplit, restoreInstructionsFile } from "./living-files";

const logger = createMarionLogger("instruction-splits");

interface SplitAgent {
  readonly id: string;
  readonly workspacePath: string;
}

export function instructionSplits(
  agents: () => readonly SplitAgent[],
  now: () => Date = () => new Date(),
): LearningInstructionSplits {
  return {
    list: () =>
      Effect.gen(function* () {
        const splits: LearningInstructionSplit[] = [];
        for (const agent of agents()) {
          const record = yield* readInstructionSplit(agent.workspacePath).pipe(
            Effect.catch((failure) =>
              Effect.sync(() => {
                logger.warn("Could not read the instruction file split of an agent.", {
                  agentId: agent.id,
                  error: failure.cause,
                });
                return Option.none();
              }),
            ),
          );
          if (Option.isNone(record)) continue;
          splits.push({
            agentId: agent.id,
            splitAt: record.value.splitAt,
            files: [...record.value.files],
            restoredAt: record.value.restoredAt,
            keptEdited: [...record.value.keptEdited],
            editedCopy: record.value.editedCopy,
          });
        }
        return splits.sort((a, b) => b.splitAt.localeCompare(a.splitAt)).slice(0, LEARNING_INSTRUCTION_SPLIT_LIMIT);
      }),
    undo: (agentId) =>
      Effect.gen(function* () {
        const agent = agents().find((candidate) => candidate.id === agentId);
        if (!agent) return { ok: false, reason: "missing" } satisfies LearningResult;
        return yield* restoreInstructionsFile(agent.workspacePath, now()).pipe(
          Effect.map((result): LearningResult => {
            if (result.status === "restored") return { ok: true };
            return { ok: false, reason: result.status === "not-split" ? "missing" : "decided" };
          }),
          Effect.catch((failure) =>
            Effect.sync((): LearningResult => {
              logger.warn("Could not undo the instruction file split of an agent.", {
                agentId,
                operation: failure.operation,
                error: failure.cause,
              });
              return { ok: false, reason: "failed" };
            }),
          ),
        );
      }),
  };
}
