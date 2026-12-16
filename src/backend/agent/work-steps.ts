import type { ConversationMessage } from "@marion/contracts/ipc";

const WORK_STEP_LIMIT = 80;
const WORK_STEP_CHARACTERS = 300;

export interface WorkStep {
  step: string;
  failed?: true;
  error?: string;
}

export function workSteps(messages: readonly ConversationMessage[]): WorkStep[] {
  const all = messages.flatMap((message) =>
    (message.trace?.steps ?? []).flatMap((step): WorkStep[] => {
      const text = (step.command ?? step.text)?.trim();
      if (step.kind !== "tool" || !text) return [];
      return [
        {
          step: text.slice(0, WORK_STEP_CHARACTERS),
          ...(step.failed ? { failed: true as const } : {}),
          ...(step.error ? { error: step.error.slice(0, WORK_STEP_CHARACTERS) } : {}),
        },
      ];
    }),
  );
  if (all.length <= WORK_STEP_LIMIT) return all;
  const kept = new Set<number>();
  all.forEach((step, index) => {
    if (!step.failed || kept.size >= WORK_STEP_LIMIT) return;
    kept.add(index);
    if (index + 1 < all.length && kept.size < WORK_STEP_LIMIT) kept.add(index + 1);
  });
  for (let index = all.length - 1; index >= 0 && kept.size < WORK_STEP_LIMIT; index -= 1) kept.add(index);
  return all.filter((_, index) => kept.has(index));
}
