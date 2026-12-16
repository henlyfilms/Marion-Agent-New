import { ThreadId, VcsWorktreeLifecycleError } from "@marion-code/contracts";
import { assert, describe, it } from "vite-plus/test";

import {
  asWorktreeLifecycleError,
  describeWorktreeFiles,
  resolveWorktreeDiscardOccupants,
  resolveWorktreeMergeBlockedReason,
  worktreeLifecycleErrorMessage,
  worktreeMergeSuccessMessage,
} from "./WorktreeLifecycleActions.logic";

function lifecycleError(
  overrides: Partial<ConstructorParameters<typeof VcsWorktreeLifecycleError>[0]> = {},
) {
  return new VcsWorktreeLifecycleError({
    operation: "WorktreeLifecycle.mergeWorktree",
    reason: "merge_conflict",
    cwd: "/repo",
    refName: "feature",
    baseRefName: "main",
    files: ["src/a.ts", "src/b.ts"],
    fileCount: 2,
    detail: "server detail",
    ...overrides,
  });
}

const threadId = (value: string) => ThreadId.make(value);

describe("worktree lifecycle errors", () => {
  it("recognizes only worktree lifecycle errors", () => {
    const error = lifecycleError();
    assert.strictEqual(asWorktreeLifecycleError(error), error);
    assert.isNull(asWorktreeLifecycleError(new Error("other")));
    assert.isNull(asWorktreeLifecycleError(null));
  });

  it("names the conflicting files and says that the base did not change", () => {
    assert.strictEqual(
      worktreeLifecycleErrorMessage(lifecycleError()),
      "The merge has conflicts in: src/a.ts, src/b.ts. The merge was stopped and main did not change.",
    );
  });

  it("names the uncommitted files of the base branch and of the worktree", () => {
    assert.strictEqual(
      worktreeLifecycleErrorMessage(
        lifecycleError({ reason: "base_dirty", files: ["notes.md"], fileCount: 1 }),
      ),
      "main has changes that are not committed: notes.md. Commit or discard them, then merge again.",
    );
    assert.strictEqual(
      worktreeLifecycleErrorMessage(
        lifecycleError({ reason: "worktree_dirty", files: ["notes.md"], fileCount: 1 }),
      ),
      "The worktree has changes that are not committed: notes.md.",
    );
  });

  it("gives a message for each other reason", () => {
    assert.strictEqual(
      worktreeLifecycleErrorMessage(lifecycleError({ reason: "base_missing", files: [] })),
      "The base branch main is not a local branch of this repository.",
    );
    assert.strictEqual(
      worktreeLifecycleErrorMessage(lifecycleError({ reason: "same_branch", files: [] })),
      "This worktree is on the base branch. There is nothing to merge.",
    );
    assert.strictEqual(
      worktreeLifecycleErrorMessage(lifecycleError({ reason: "worktree_detached", files: [] })),
      "This worktree is not on a branch. Create a branch, then try again.",
    );
    assert.strictEqual(
      worktreeLifecycleErrorMessage(lifecycleError({ reason: "not_a_worktree", files: [] })),
      "This folder is not a worktree of the project.",
    );
  });

  it("shortens a long file list and counts the rest", () => {
    const files = ["a", "b", "c", "d", "e", "f", "g"];
    assert.strictEqual(describeWorktreeFiles(files, 60), "a, b, c, d, e and 55 more");
    assert.strictEqual(describeWorktreeFiles(["a", "b"], 2), "a, b");
  });
});

describe("worktree merge", () => {
  it("describes a merge and a branch that is already merged", () => {
    const result = { baseRefName: "main", mergedRefName: "feature", commitSha: "abc" };
    assert.strictEqual(
      worktreeMergeSuccessMessage({ ...result, outcome: "merged" }),
      "feature is now in main.",
    );
    assert.strictEqual(
      worktreeMergeSuccessMessage({ ...result, outcome: "fast_forward" }),
      "feature is now in main.",
    );
    assert.strictEqual(
      worktreeMergeSuccessMessage({ ...result, outcome: "already_merged" }),
      "main already contains feature.",
    );
  });

  it("blocks a merge that cannot start", () => {
    const ready = { baseRefName: "main", refName: "feature", hasWorkingTreeChanges: false };
    assert.isNull(resolveWorktreeMergeBlockedReason(ready));
    assert.strictEqual(
      resolveWorktreeMergeBlockedReason({ ...ready, refName: null }),
      "This worktree is not on a branch.",
    );
    assert.strictEqual(
      resolveWorktreeMergeBlockedReason({ ...ready, baseRefName: null }),
      "The base branch is not known yet.",
    );
    assert.strictEqual(
      resolveWorktreeMergeBlockedReason({ ...ready, baseRefName: "feature" }),
      "This worktree is on the base branch.",
    );
    assert.strictEqual(
      resolveWorktreeMergeBlockedReason({ ...ready, hasWorkingTreeChanges: true }),
      "Commit the changes in this worktree first.",
    );
  });
});

describe("worktree discard occupants", () => {
  const owner = threadId("thread-owner");
  const subagent = threadId("thread-subagent");
  const nestedSideChat = threadId("thread-side-chat");
  const fork = threadId("thread-fork");
  const stranger = threadId("thread-stranger");
  const family = [
    { id: owner, lineage: { parentThreadId: null } },
    { id: subagent, lineage: { parentThreadId: owner, relationshipToParent: "subagent" } },
    { id: nestedSideChat, lineage: { parentThreadId: subagent, sideChat: true } },
    { id: fork, lineage: { parentThreadId: owner, relationshipToParent: "fork" } },
  ];

  it("moves the thread's subagents and side chats with it", () => {
    assert.deepStrictEqual(
      resolveWorktreeDiscardOccupants({
        threadId: owner,
        occupantIds: [owner, subagent, nestedSideChat, subagent],
        family,
      }),
      { dependentIds: [subagent, nestedSideChat], otherIds: [] },
    );
  });

  it("reports threads that do not belong to the thread", () => {
    assert.deepStrictEqual(
      resolveWorktreeDiscardOccupants({
        threadId: owner,
        occupantIds: [owner, subagent, fork, stranger],
        family,
      }),
      { dependentIds: [subagent], otherIds: [fork, stranger] },
    );
  });

  it("finds no other thread when the thread is alone", () => {
    assert.deepStrictEqual(
      resolveWorktreeDiscardOccupants({ threadId: owner, occupantIds: [owner], family: [] }),
      { dependentIds: [], otherIds: [] },
    );
  });
});
