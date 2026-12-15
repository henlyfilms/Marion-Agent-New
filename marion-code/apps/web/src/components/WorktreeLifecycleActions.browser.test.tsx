import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  VcsWorktreeLifecycleError,
  type ScopedThreadRef,
} from "@marion-code/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const WORKSPACE_ROOT = "/work/repo";
const WORKTREE_PATH = "/work/repo-worktrees/feature";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ readonly name: string; readonly input: unknown }>,
  results: new Map<string, unknown[]>(),
}));

const settle = (name: string, target: { readonly input: unknown }) => {
  state.calls.push({ name, input: target.input });
  const queued = state.results.get(name)?.shift();
  if (queued === undefined) throw new Error(`No result is queued for ${name}`);
  return Promise.resolve(queued);
};

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => (target: { input: unknown }) =>
    settle(command.label, target)) as never,
}));
vi.mock(import("~/state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: ((command: { readonly label: string }) => (target: { input: unknown }) =>
    settle(command.label, target)) as never,
}));
vi.mock(import("~/state/use-atom-query-runner"), async () => {
  const { orchestrationEnvironment } = await import("~/state/orchestration");
  return {
    useAtomQueryRunner: ((family: unknown) => (target: { input: unknown }) =>
      settle(
        family === orchestrationEnvironment.worktreeThreadIds ? "worktree-thread-ids" : "family",
        target,
      )) as never,
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  readProject: (() => ({ workspaceRoot: WORKSPACE_ROOT })) as never,
}));

import { act, render } from "../../test/render";
import { WorktreeLifecycleActions } from "./WorktreeLifecycleActions";

const MERGE = "environment-data:vcs:merge-worktree";
const DISCARD = "environment-data:vcs:discard-worktree";
const UPDATE_METADATA = "environment-data:commands:thread:update-metadata";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const subagentId = ThreadId.make("subagent");

const failure = (error: unknown) => AsyncResult.failure(Cause.fail(error));

const lifecycleError = (
  reason: VcsWorktreeLifecycleError["reason"],
  files: ReadonlyArray<string>,
) =>
  new VcsWorktreeLifecycleError({
    operation: "WorktreeLifecycle.test",
    reason,
    cwd: WORKTREE_PATH,
    refName: "feature",
    baseRefName: "main",
    files: [...files],
    fileCount: files.length,
    detail: "server detail",
  });

const clickDialogButton = async (label: string) =>
  await act(async () => {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog === null) throw new Error("No dialog is open");
    const button = [...dialog.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (button === undefined) throw new Error(`The dialog has no ${label} button`);
    button.click();
  });

const callsNamed = (name: string) =>
  state.calls.filter((call) => call.name === name).map((call) => call.input);

function Actions(props: { hasWorkingTreeChanges?: boolean; threadWorking?: boolean }) {
  return (
    <WorktreeLifecycleActions
      threadRef={threadRef}
      projectId={ProjectId.make("project")}
      worktreePath={WORKTREE_PATH}
      hasLiveSession={false}
      threadWorking={props.threadWorking ?? false}
      refName="feature"
      baseRefName="main"
      hasWorkingTreeChanges={props.hasWorkingTreeChanges ?? false}
      busy={false}
    />
  );
}

beforeEach(() => {
  state.calls.length = 0;
  state.results.clear();
});

it("merges the worktree branch into the base branch after a confirmation", async () => {
  state.results.set(MERGE, [
    AsyncResult.success({
      baseRefName: "main",
      mergedRefName: "feature",
      commitSha: "abc",
      outcome: "merged",
    }),
  ]);
  await using _screen = await render(<Actions />);

  await page.getByRole("button", { name: "Merge into main" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Merge feature into main?" }))
    .toBeVisible();
  expect(callsNamed(MERGE)).toEqual([]);
  await clickDialogButton("Merge");

  await expect
    .poll(() => callsNamed(MERGE))
    .toEqual([{ cwd: WORKSPACE_ROOT, path: WORKTREE_PATH, baseRefName: "main" }]);
});

it("does not merge or discard while the worktree is not ready", async () => {
  await using _screen = await render(<Actions hasWorkingTreeChanges />);

  await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeDisabled();
  await expect.element(page.getByText("Commit the changes in this worktree first.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Discard worktree" })).toBeEnabled();
});

it("does not offer the actions while the thread works", async () => {
  await using _screen = await render(<Actions threadWorking />);

  await expect.element(page.getByRole("button", { name: "Merge into main" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Discard worktree" })).toBeDisabled();
  await expect.element(page.getByText("Wait until the thread stops working.")).toBeVisible();
});

it("asks again before it discards changes that are not committed", async () => {
  state.results.set("worktree-thread-ids", [
    AsyncResult.success({ threadIds: [threadRef.threadId, subagentId] }),
    AsyncResult.success({ threadIds: [threadRef.threadId, subagentId] }),
  ]);
  const family = AsyncResult.success({
    threads: [
      { id: threadRef.threadId, lineage: { parentThreadId: null } },
      {
        id: subagentId,
        lineage: { parentThreadId: threadRef.threadId, relationshipToParent: "subagent" },
      },
    ],
  });
  state.results.set("family", [family, family]);
  state.results.set(DISCARD, [
    failure(lifecycleError("worktree_dirty", ["notes.md"])),
    AsyncResult.success({ deletedRefName: "feature" }),
  ]);
  state.results.set(UPDATE_METADATA, [AsyncResult.success(null), AsyncResult.success(null)]);
  await using _screen = await render(<Actions />);

  await page.getByRole("button", { name: "Discard worktree" }).click();
  await expect.element(page.getByRole("heading", { name: "Discard this worktree?" })).toBeVisible();
  expect(callsNamed(DISCARD)).toEqual([]);
  await clickDialogButton("Discard worktree");

  await expect
    .element(page.getByRole("heading", { name: "Discard the changes that are not committed?" }))
    .toBeVisible();
  await expect.element(page.getByText(/notes\.md/)).toBeVisible();
  expect(callsNamed(DISCARD)).toEqual([{ cwd: WORKSPACE_ROOT, path: WORKTREE_PATH }]);
  expect(callsNamed(UPDATE_METADATA)).toEqual([]);

  await clickDialogButton("Discard changes and worktree");

  await expect
    .poll(() => callsNamed(UPDATE_METADATA))
    .toEqual([
      {
        threadId: threadRef.threadId,
        branch: null,
        worktreePath: null,
        expectedWorktreePath: WORKTREE_PATH,
      },
      {
        threadId: subagentId,
        branch: null,
        worktreePath: null,
        expectedWorktreePath: WORKTREE_PATH,
      },
    ]);
  expect(callsNamed(DISCARD).at(-1)).toEqual({
    cwd: WORKSPACE_ROOT,
    path: WORKTREE_PATH,
    discardChanges: true,
  });
});

it("keeps the worktree when a different thread uses it", async () => {
  state.results.set("worktree-thread-ids", [
    AsyncResult.success({ threadIds: [threadRef.threadId, ThreadId.make("other")] }),
  ]);
  state.results.set("family", [
    AsyncResult.success({
      threads: [{ id: threadRef.threadId, lineage: { parentThreadId: null } }],
    }),
  ]);
  await using _screen = await render(<Actions />);

  await page.getByRole("button", { name: "Discard worktree" }).click();
  await clickDialogButton("Discard worktree");

  await expect.poll(() => callsNamed("family").length).toBe(1);
  await expect.element(page.getByRole("button", { name: "Discard worktree" })).toBeEnabled();
  expect(callsNamed(DISCARD)).toEqual([]);
});
