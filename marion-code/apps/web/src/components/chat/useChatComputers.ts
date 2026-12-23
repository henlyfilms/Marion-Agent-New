import type { EnvironmentThreadShell } from "@marion-code/client-runtime/state/shell";
import { type EnvironmentId, resolveEnvironmentMachineKind } from "@marion-code/contracts";

import { useStableCallback } from "~/hooks/useStableCallback";
import { readChatMoveEnd, requestChatMove } from "~/state/chatMove";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import type { EnvironmentOption } from "../BranchToolbar.logic";

/**
 * The computers that a started chat can continue on, with the one it is on now. Null when there
 * is no other, so that the composer stays as it is for everyone with one computer.
 */
export function useChatComputers(
  shell: Pick<EnvironmentThreadShell, "environmentId" | "id" | "handoff"> | null | undefined,
  projectEnvironments: readonly EnvironmentOption[],
): {
  readonly options: readonly EnvironmentOption[];
  readonly move: (environmentId: EnvironmentId) => void;
  readonly moving: boolean;
} | null {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const options =
    shell == null ||
    shell.id.startsWith("desktop-session:") ||
    shell.handoff?.state === "departed" ||
    readChatMoveEnd(shell.environmentId) === null
      ? []
      : environments
          .filter(
            ({ environmentId, connection }) =>
              environmentId === shell.environmentId ||
              (connection.phase === "connected" && readChatMoveEnd(environmentId) !== null),
          )
          .map(({ environmentId, label, pinned, serverConfig }): EnvironmentOption => ({
            environmentId,
            label,
            projectId:
              projectEnvironments.find((option) => option.environmentId === environmentId)
                ?.projectId ?? null,
            isPrimary: environmentId === primaryEnvironmentId,
            pinned: pinned === true,
            machine: resolveEnvironmentMachineKind(serverConfig),
          }))
          .toSorted(
            (left, right) =>
              Number(right.isPrimary) - Number(left.isPrimary) ||
              left.label.localeCompare(right.label),
          );
  const moving = shell?.handoff?.state === "departing" || shell?.handoff?.state === "pending";
  const move = useStableCallback((environmentId: EnvironmentId) => {
    if (shell == null || environmentId === shell.environmentId) return;
    const from = readChatMoveEnd(shell.environmentId);
    const to = readChatMoveEnd(environmentId);
    const target = options.find((option) => option.environmentId === environmentId);
    if (from === null || to === null || target === undefined) return;
    void requestChatMove({
      threadId: shell.id,
      from: from.end,
      to: to.end,
      toLabel: target.label,
      projectId: target.projectId,
    });
  });
  return options.length > 1 ? { options, move, moving } : null;
}
