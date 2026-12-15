import {
  type ThreadId,
  type VcsMergeWorktreeResult,
  VcsWorktreeLifecycleError,
} from "@marion-code/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";

const SHOWN_FILE_COUNT = 5;

const isLifecycleError = Schema.is(VcsWorktreeLifecycleError);

export function asWorktreeLifecycleError(error: unknown): VcsWorktreeLifecycleError | null {
  return isLifecycleError(error) ? error : null;
}

export function describeWorktreeFiles(
  files: ReadonlyArray<string>,
  fileCount: number,
  resolve: MessageResolver = m,
): string {
  const shown = files.slice(0, SHOWN_FILE_COUNT).join(", ");
  const hidden = Math.max(fileCount, files.length) - Math.min(files.length, SHOWN_FILE_COUNT);
  return hidden > 0 ? resolve(msg`${{ files: shown }} and ${{ count: hidden }} more`) : shown;
}

export function worktreeLifecycleErrorMessage(
  error: VcsWorktreeLifecycleError,
  resolve: MessageResolver = m,
): string {
  const files = describeWorktreeFiles(error.files, error.fileCount, resolve);
  const base = error.baseRefName ?? "";
  switch (error.reason) {
    case "merge_conflict":
      return resolve(
        msg`The merge has conflicts in: ${{ files }}. The merge was stopped and ${{ base }} did not change.`,
      );
    case "base_dirty":
      return resolve(
        msg`${{ base }} has changes that are not committed: ${{ files }}. Commit or discard them, then merge again.`,
      );
    case "base_missing":
      return resolve(msg`The base branch ${{ base }} is not a local branch of this repository.`);
    case "same_branch":
      return resolve(msg("This worktree is on the base branch. There is nothing to merge."));
    case "worktree_dirty":
      return resolve(msg`The worktree has changes that are not committed: ${{ files }}.`);
    case "worktree_detached":
      return resolve(msg("This worktree is not on a branch. Create a branch, then try again."));
    case "not_a_worktree":
      return resolve(msg("This folder is not a worktree of the project."));
  }
}

export function worktreeMergeSuccessMessage(
  result: VcsMergeWorktreeResult,
  resolve: MessageResolver = m,
): string {
  const branch = result.mergedRefName;
  const base = result.baseRefName;
  return result.outcome === "already_merged"
    ? resolve(msg`${{ base }} already contains ${{ branch }}.`)
    : resolve(msg`${{ branch }} is now in ${{ base }}.`);
}

export function resolveWorktreeMergeBlockedReason(
  input: {
    readonly baseRefName: string | null;
    readonly refName: string | null;
    readonly hasWorkingTreeChanges: boolean;
  },
  resolve: MessageResolver = m,
): string | null {
  if (input.refName === null) {
    return resolve(msg("This worktree is not on a branch."));
  }
  if (input.baseRefName === null) {
    return resolve(msg("The base branch is not known yet."));
  }
  if (input.baseRefName === input.refName) {
    return resolve(msg("This worktree is on the base branch."));
  }
  if (input.hasWorkingTreeChanges) {
    return resolve(msg("Commit the changes in this worktree first."));
  }
  return null;
}

interface WorktreeOccupantLineage {
  readonly id: ThreadId;
  readonly lineage: {
    readonly parentThreadId?: ThreadId | null | undefined;
    readonly sideChat?: boolean | undefined;
    readonly relationshipToParent?: string | null | undefined;
  };
}

export function resolveWorktreeDiscardOccupants(input: {
  readonly threadId: ThreadId;
  readonly occupantIds: ReadonlyArray<ThreadId>;
  readonly family: ReadonlyArray<WorktreeOccupantLineage>;
}): { readonly dependentIds: ReadonlyArray<ThreadId>; readonly otherIds: ReadonlyArray<ThreadId> } {
  const owned = new Set<ThreadId>([input.threadId]);
  for (const parentId of owned) {
    for (const { id, lineage } of input.family) {
      if (lineage.parentThreadId !== parentId) continue;
      if (lineage.sideChat === true || lineage.relationshipToParent === "subagent") owned.add(id);
    }
  }
  const occupants = [...new Set(input.occupantIds)].filter((id) => id !== input.threadId);
  return {
    dependentIds: occupants.filter((id) => owned.has(id)),
    otherIds: occupants.filter((id) => !owned.has(id)),
  };
}
