import type {
  EnvironmentId,
  MacStepAnswer,
  MacStepResult,
  OrchestrationV2Notification,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ServerSettings,
  TurnItemId,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";

/** The setting, on a computer that a Mac installed as a background service. Undefined elsewhere. */
export const macStepsSetting = Effect.fn("macSteps.setting")(function* (
  settings: Pick<ServerSettings, "macSteps">,
) {
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  return environment["MARION_CODE_BACKGROUND_SERVICE"] === "true" && platform !== "darwin"
    ? settings.macSteps
    : undefined;
});

export type MacStepItem = Extract<OrchestrationV2TurnItem, { readonly type: "mac_step" }>;

/**
 * The step that may still run. A chat that was deleted, archived, rolled back past the step or
 * moved has none, and neither has the copy of the chat on the other computer.
 */
export function openMacStep(
  records: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "turnItems">,
  turnItemId: TurnItemId,
  environmentId: EnvironmentId,
): MacStepItem | undefined {
  const { thread } = records;
  const moved = thread.handoff?.state === "departing" || thread.handoff?.state === "departed";
  if (thread.deletedAt !== null || thread.archivedAt !== null || moved) return undefined;
  const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
  if (item?.type !== "mac_step" || item.stepStatus !== "waiting") return undefined;
  const run = records.runs.find((candidate) => candidate.id === item.runId);
  return item.environmentId === environmentId &&
    item.threadId === thread.id &&
    run !== undefined &&
    run.status !== "rolled_back"
    ? item
    : undefined;
}

const howItEnded = ({ outcome, exitCode }: MacStepResult): string => {
  switch (outcome) {
    case "finished":
      return exitCode === null ? "was ended by a signal" : `ended with exit code ${exitCode}`;
    case "timed_out":
      return "was stopped at the 10 minute limit";
    case "stopped":
      return "was stopped by the user";
    case "not_started":
      return "did not start";
    case "unknown":
      return "has an unknown result: Marion closed while it ran. It may have done all, part or nothing. Check the state before you ask again";
  }
};

/** What the agent hears when its card closes. */
export function macStepNotice(
  command: string,
  answer: MacStepAnswer,
): { readonly text: string; readonly notification: OrchestrationV2Notification } {
  const source = { kind: "background_task" } as const;
  if (answer.type === "declined") {
    return {
      text: `The user did not allow this step on the Mac. Do not ask for it again unless the user says so.\n\nCommand:\n${command}`,
      notification: { source, outcome: "cancelled", summary: "Mac step not allowed" },
    };
  }
  const { result } = answer;
  const succeeded = result.outcome === "finished" && result.exitCode === 0;
  const stopped = result.outcome === "stopped";
  const output =
    result.output === ""
      ? result.outputCut
        ? "The output is no longer available."
        : "No output."
      : `Output${result.outputCut ? " (only the end)" : ""}:\n${result.output}`;
  return {
    text: `The step on the Mac ${howItEnded(result)}.\n\nCommand:\n${command}\n\n${output}`,
    notification: {
      source,
      outcome: succeeded ? "completed" : stopped ? "cancelled" : "failed",
      summary: succeeded
        ? "Mac step done"
        : stopped
          ? "Mac step stopped"
          : result.outcome === "unknown"
            ? "Mac step interrupted"
            : "Mac step failed",
    },
  };
}
