import type { MacStep } from "@marion/contracts/ipc";

export function macStepsKey(steps: readonly MacStep[]): string {
  return JSON.stringify(
    steps.map(({ computerId, id, command, folder, state }) => [computerId, id, command, folder, state]),
  );
}
