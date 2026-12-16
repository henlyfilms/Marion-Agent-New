import { thrownErrorMessage } from "@marion-code/client-runtime/errors";
import { scopeProjectRef } from "@marion-code/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@marion-code/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@marion-code/contracts";
import type { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, Var } from "gt-react";
import { GitMergeIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { readProject } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { vcsEnvironment } from "~/state/vcs";
import { formatWorktreePathForDisplay } from "~/worktreeCleanup";

import { m } from "../i18n/messages";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "./chat/threadDetailsPanelStyles";
import {
  asWorktreeLifecycleError,
  describeWorktreeFiles,
  resolveWorktreeDiscardOccupants,
  resolveWorktreeMergeBlockedReason,
  worktreeLifecycleErrorMessage,
  worktreeMergeSuccessMessage,
} from "./WorktreeLifecycleActions.logic";

interface WorktreeLifecycleActionsProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly worktreePath: string;
  readonly hasLiveSession: boolean;
  readonly threadWorking: boolean;
  readonly refName: string | null;
  readonly baseRefName: string | null;
  readonly hasWorkingTreeChanges: boolean;
  readonly busy: boolean;
}

type PendingDialog =
  | { readonly kind: "merge"; readonly baseRefName: string; readonly refName: string }
  | { readonly kind: "discard" }
  | { readonly kind: "discard-changes"; readonly files: string };

type CommandFailure = AsyncResult.Failure<unknown, unknown>;

function failureMessage(result: CommandFailure): string {
  const error = squashAtomCommandFailure(result);
  const lifecycleError = asWorktreeLifecycleError(error);
  return lifecycleError
    ? worktreeLifecycleErrorMessage(lifecycleError)
    : (thrownErrorMessage(error, m) ?? m(msg("An error occurred.")));
}

function reportFailure(title: string, result: CommandFailure) {
  if (isAtomCommandInterrupted(result)) return;
  console.error(title, squashAtomCommandFailure(result));
  toastManager.add(
    stackedThreadToast({ type: "error", title, description: failureMessage(result) }),
  );
}

export function WorktreeLifecycleActions(props: WorktreeLifecycleActionsProps) {
  const gt = useGT();
  const { environmentId, threadId } = props.threadRef;
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  const [running, setRunning] = useState<"merge" | "discard" | null>(null);
  const mergeWorktree = useAtomCommand(vcsEnvironment.mergeWorktree, { reportFailure: false });
  const discardWorktree = useAtomCommand(vcsEnvironment.discardWorktree, {
    reportFailure: false,
  });
  const stopThreadSession = useOrchestrationCommand(threadEnvironment.stopSession, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const loadWorktreeThreadIds = useAtomQueryRunner(orchestrationEnvironment.worktreeThreadIds, {
    reportFailure: false,
    refresh: true,
  });
  const loadThreadFamily = useAtomQueryRunner(orchestrationEnvironment.threadFamily, {
    reportFailure: false,
    refresh: true,
  });

  const worktreeName = formatWorktreePathForDisplay(props.worktreePath);
  const mergeBlockedReason = resolveWorktreeMergeBlockedReason(props);
  const idle = running === null && !props.busy && !props.threadWorking;
  const blockedReason = props.threadWorking
    ? gt`Wait until the thread stops working.`
    : mergeBlockedReason;
  const mergeBaseRefName = mergeBlockedReason === null ? props.baseRefName : null;
  const mergeRefName = mergeBlockedReason === null ? props.refName : null;

  const projectCwd = () =>
    readProject(scopeProjectRef(environmentId, props.projectId))?.workspaceRoot ?? null;

  const runMerge = async (baseRefName: string) => {
    const cwd = projectCwd();
    if (cwd === null) return;
    setDialog(null);
    setRunning("merge");
    const result = await mergeWorktree({
      environmentId,
      input: { cwd, path: props.worktreePath, baseRefName },
    });
    setRunning(null);
    if (result._tag === "Failure") {
      reportFailure(m(msg("Could not merge the worktree")), result);
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title:
          result.value.outcome === "already_merged"
            ? m(msg("Nothing to merge"))
            : m(msg("Worktree merged")),
        description: worktreeMergeSuccessMessage(result.value),
      }),
    );
  };

  const findThreadsToMove = async (): Promise<ReadonlyArray<ThreadId> | null> => {
    const title = m(msg("Could not discard the worktree"));
    const occupants = await loadWorktreeThreadIds({
      environmentId,
      input: { worktreePath: props.worktreePath },
    });
    if (occupants._tag === "Failure") {
      reportFailure(title, occupants);
      return null;
    }
    const family = await loadThreadFamily({ environmentId, input: { threadId } });
    if (family._tag === "Failure") {
      reportFailure(title, family);
      return null;
    }
    const { dependentIds, otherIds } = resolveWorktreeDiscardOccupants({
      threadId,
      occupantIds: occupants.value.threadIds,
      family: family.value.threads,
    });
    if (otherIds.length > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: m(
            msg`Other threads use this worktree: ${{ count: otherIds.length }}. Delete them or move them to a different folder, then try again.`,
          ),
        }),
      );
      return null;
    }
    return [threadId, ...dependentIds];
  };

  const runDiscard = async (discardChanges: boolean) => {
    const cwd = projectCwd();
    if (cwd === null) return;
    setDialog(null);
    setRunning("discard");
    const threadIds = await findThreadsToMove();
    if (threadIds === null) {
      setRunning(null);
      return;
    }
    if (props.hasLiveSession) {
      const stopped = await stopThreadSession({ environmentId, input: { threadId } });
      if (stopped._tag === "Failure") {
        setRunning(null);
        reportFailure(m(msg("Could not stop the thread before the discard")), stopped);
        return;
      }
    }
    const result = await discardWorktree({
      environmentId,
      input: { cwd, path: props.worktreePath, ...(discardChanges ? { discardChanges } : {}) },
    });
    if (result._tag === "Failure") {
      setRunning(null);
      const lifecycleError = asWorktreeLifecycleError(squashAtomCommandFailure(result));
      if (lifecycleError?.reason === "worktree_dirty" && !discardChanges) {
        setDialog({
          kind: "discard-changes",
          files: describeWorktreeFiles(lifecycleError.files, lifecycleError.fileCount),
        });
        return;
      }
      reportFailure(m(msg("Could not discard the worktree")), result);
      return;
    }
    for (const movedThreadId of threadIds) {
      const moved = await updateThreadMetadata({
        environmentId,
        input: {
          threadId: movedThreadId,
          branch: null,
          worktreePath: null,
          expectedWorktreePath: props.worktreePath,
        },
      });
      if (moved._tag === "Failure") {
        setRunning(null);
        reportFailure(
          m(msg("The worktree is discarded, but a thread could not move to the project folder")),
          moved,
        );
        return;
      }
    }
    setRunning(null);
    const deletedRefName = result.value.deletedRefName;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: m(msg("Worktree discarded")),
        description:
          deletedRefName === null
            ? m(msg`${{ name: worktreeName }} is removed. The thread is in the project folder.`)
            : m(
                msg`${{ name: worktreeName }} is removed and the branch ${{ branch: deletedRefName }} is deleted. The thread is in the project folder.`,
              ),
      }),
    );
  };

  return (
    <>
      <ThreadDetailsControl
        size="xs"
        variant="ghost"
        part="row"
        panel
        disabled={!canWriteSourceControl || !idle || mergeBaseRefName === null}
        onClick={() => {
          if (mergeBaseRefName === null || mergeRefName === null) return;
          setDialog({ kind: "merge", baseRefName: mergeBaseRefName, refName: mergeRefName });
        }}
      >
        <GitMergeIcon className="size-3.5" aria-hidden />
        <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          {running === "merge" ? (
            <T>Merging...</T>
          ) : props.baseRefName === null ? (
            <T>Merge into base branch</T>
          ) : (
            <T>
              Merge into <Var>{props.baseRefName}</Var>
            </T>
          )}
        </span>
      </ThreadDetailsControl>
      {blockedReason === null ? null : (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{blockedReason}</p>
      )}
      <ThreadDetailsControl
        size="xs"
        variant="ghost"
        part="row"
        panel
        disabled={!canWriteSourceControl || !canOperate || !idle}
        onClick={() => setDialog({ kind: "discard" })}
      >
        <Trash2Icon className="size-3.5" aria-hidden />
        <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          {running === "discard" ? <T>Discarding...</T> : <T>Discard worktree</T>}
        </span>
      </ThreadDetailsControl>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {dialog?.kind === "merge"
                ? gt`Merge ${{ branch: dialog.refName }} into ${{ base: dialog.baseRefName }}?`
                : dialog?.kind === "discard-changes"
                  ? gt`Discard the changes that are not committed?`
                  : gt`Discard this worktree?`}
            </DialogTitle>
            <DialogDescription>
              {dialog?.kind === "merge"
                ? gt`The merge goes into the local base branch. If there is a conflict, the merge stops and the base branch does not change. The worktree and its branch stay.`
                : dialog?.kind === "discard-changes"
                  ? gt`These files have changes that are not committed: ${{ files: dialog.files }}. If you continue, the changes are lost.`
                  : props.refName === null
                    ? gt`This removes the folder ${{ name: worktreeName }}. The thread moves to the project folder. You cannot undo this.`
                    : gt`This removes the folder ${{ name: worktreeName }} and deletes the branch ${{ branch: props.refName }}. Commits that are not merged are lost. The thread moves to the project folder. You cannot undo this.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter variant="bare" className="sm:items-center">
            <Button
              className="w-full sm:mr-auto sm:w-auto"
              variant="outline"
              size="sm"
              onClick={() => setDialog(null)}
            >
              <T>Cancel</T>
            </Button>
            {dialog?.kind === "merge" ? (
              <Button
                className="w-full max-w-full sm:w-auto"
                size="sm-multiline"
                disabled={!canWriteSourceControl}
                onClick={() => void runMerge(dialog.baseRefName)}
              >
                <T>Merge</T>
              </Button>
            ) : (
              <Button
                className="w-full max-w-full sm:w-auto"
                variant="destructive"
                size="sm-multiline"
                disabled={!canWriteSourceControl || !canOperate}
                onClick={() => void runDiscard(dialog?.kind === "discard-changes")}
              >
                {dialog?.kind === "discard-changes" ? (
                  <T>Discard changes and worktree</T>
                ) : (
                  <T>Discard worktree</T>
                )}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
