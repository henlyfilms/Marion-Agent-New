import type { TaskTeachParameter, TaskTeachStep } from "@marion/contracts/ipc";
import type { AppTranslate } from "@marion/i18n";
import { taskTeachStepsText } from "@marion/ui/features/task-teach/task-teach-words";

const TEACH_FILE_NAME = "recorded-task.txt";

export function browserTeachFile(
  t: AppTranslate,
  steps: readonly TaskTeachStep[],
  parameters: readonly TaskTeachParameter[],
): File {
  return new File([taskTeachStepsText(t, steps, parameters)], TEACH_FILE_NAME, { type: "text/plain" });
}
