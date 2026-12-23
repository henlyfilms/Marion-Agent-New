import type { EnvironmentThreadShell } from "@marion-code/client-runtime/state/shell";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ScopedThreadRef,
  resolveEnvironmentMachineKind,
} from "@marion-code/contracts";
import { useRef } from "react";

import type { DraftId, DraftSessionState } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { readChatMoveEnd, requestChatMove } from "~/state/chatMove";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { type NewChatWorktree, startChatElsewhere } from "~/state/startChatElsewhere";
import { readWorktreeBaseBranch } from "~/worktreeRepositoryChoiceStore";
import type { EnvironmentOption, StartElsewhere } from "../BranchToolbar.logic";

/** All computers that this Mac can move a chat between, with `current` also while it is away. */
function useMovableComputers(
  current: EnvironmentId | null,
  projectEnvironments: readonly EnvironmentOption[],
): readonly EnvironmentOption[] {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  if (current === null || readChatMoveEnd(current) === null) return [];
  return environments
    .filter(
      ({ environmentId, connection }) =>
        environmentId === current ||
        (connection.phase === "connected" && readChatMoveEnd(environmentId) !== null),
    )
    .map(({ environmentId, label, pinned, serverConfig }): EnvironmentOption => ({
      environmentId,
      label,
      projectId:
        projectEnvironments.find((option) => option.environmentId === environmentId)?.projectId ??
        null,
      isPrimary: environmentId === primaryEnvironmentId,
      pinned: pinned === true,
      machine: resolveEnvironmentMachineKind(serverConfig),
    }))
    .toSorted(
      (left, right) =>
        Number(right.isPrimary) - Number(left.isPrimary) || left.label.localeCompare(right.label),
    );
}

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
  const movable =
    shell != null &&
    !shell.id.startsWith("desktop-session:") &&
    shell.handoff?.state !== "departed";
  const options = useMovableComputers(movable ? shell.environmentId : null, projectEnvironments);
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

/**
 * The computers that a new chat can start on although they do not have its project yet. Null when
 * there is none, so that the choice between the computers of the project stays as it is.
 */
export function useNewChatComputers(input: {
  readonly draftId: DraftId | null;
  readonly draft: DraftSessionState | null;
  readonly project: {
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly readModelSelection: () => ModelSelection | undefined;
  readonly title: string;
  /** The new worktree that a normal send would make, or null when it makes none. */
  readonly worktree: Omit<NewChatWorktree, "plainBaseBranch"> | null;
  readonly linkPullRequest: (chat: ScopedThreadRef, url: string) => Promise<void>;
  readonly projectEnvironments: readonly EnvironmentOption[];
}): StartElsewhere | null {
  const { draftId, draft, projectEnvironments } = input;
  const open = draftId !== null && draft !== null && !draft.promotedTo;
  const options = useMovableComputers(
    open ? draft.environmentId : null,
    projectEnvironments,
  ).filter(
    ({ environmentId }) =>
      environmentId !== draft?.environmentId &&
      !projectEnvironments.some((option) => option.environmentId === environmentId),
  );
  const starting = useRef(false);
  const start = useStableCallback(async (environmentId: EnvironmentId) => {
    const target = options.find((option) => option.environmentId === environmentId);
    const to = readChatMoveEnd(environmentId);
    const modelSelection = input.readModelSelection();
    const { project, worktree } = input;
    if (!open || target === undefined || to === null) return;
    if (project === null || modelSelection === undefined) return;
    await startChatElsewhere({
      draftId,
      project,
      title: input.title,
      modelSelection,
      worktree:
        worktree === null
          ? null
          : { ...worktree, plainBaseBranch: readWorktreeBaseBranch(project) },
      linkPullRequest: input.linkPullRequest,
      to: to.end,
      toLabel: target.label,
    });
  });
  const choose = useStableCallback((environmentId: EnvironmentId) => {
    if (draftId === null || starting.current) return;
    starting.current = true;
    // Like a send, this waits for the workspace that the project file asks for.
    const ready = readPendingWorkspaceDefault(draftId) ?? Promise.resolve();
    void ready
      .then((outcome) =>
        outcome === false || outcome === "moved" ? undefined : start(environmentId),
      )
      .finally(() => {
        starting.current = false;
      });
  });
  return options.length > 0 ? { options, choose } : null;
}
