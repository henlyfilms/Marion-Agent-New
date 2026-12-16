import {
  GitCommandError,
  type VcsDiscardWorktreeInput,
  type VcsDiscardWorktreeResult,
  type VcsMergeWorktreeInput,
  type VcsMergeWorktreeResult,
  VcsWorktreeLifecycleError,
  type VcsWorktreeLifecycleFailureReason,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";

const MERGE_OPERATION = "WorktreeLifecycle.mergeWorktree";
const DISCARD_OPERATION = "WorktreeLifecycle.discardWorktree";
const READ_TIMEOUT_MS = 30_000;
const MERGE_TIMEOUT_MS = 120_000;
const MAX_REPORTED_FILES = 50;
const MAX_GIT_OUTPUT_LENGTH = 300;
const LOCAL_BRANCH_PREFIX = "refs/heads/";
const FALLBACK_DEFAULT_BRANCHES = ["main", "master"];

interface RegisteredWorktree {
  readonly path: string;
  readonly headSha: string | null;
  readonly branch: string | null;
  readonly isMain: boolean;
}

interface WorktreeDiscardPlan {
  readonly worktreePath: string;
  readonly refName: string | null;
  readonly deleteBranch: boolean;
}

export interface MergeWorktreeOptions {
  readonly beforeCheckoutMerge?: (checkoutPath: string) => Effect.Effect<void, GitCommandError>;
}

export interface DiscardWorktreeOptions {
  readonly beforeRemove?: (worktreePath: string) => Effect.Effect<void, GitCommandError>;
  readonly remove?: (worktreePath: string) => Effect.Effect<void, GitCommandError>;
}

function parseWorktreeList(stdout: string): ReadonlyArray<RegisteredWorktree> {
  const worktrees: Array<RegisteredWorktree> = [];
  let firstBlock = true;
  for (const block of stdout.split(/\r?\n\r?\n/)) {
    let worktreePath: string | null = null;
    let headSha: string | null = null;
    let branch: string | null = null;
    let bare = false;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) worktreePath = line.slice("worktree ".length);
      else if (line.startsWith("HEAD ")) headSha = line.slice("HEAD ".length).trim();
      else if (line.startsWith(`branch ${LOCAL_BRANCH_PREFIX}`)) {
        branch = line.slice(`branch ${LOCAL_BRANCH_PREFIX}`.length).trim();
      } else if (line === "bare") bare = true;
    }
    if (worktreePath === null) continue;
    const isMain = firstBlock;
    firstBlock = false;
    if (bare) continue;
    worktrees.push({ path: worktreePath, headSha, branch, isMain });
  }
  return worktrees;
}

function splitLines(stdout: string): ReadonlyArray<string> {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function splitNulRecords(stdout: string): ReadonlyArray<string> {
  return stdout.split("\0").filter((record) => record.length > 0);
}

function statusPaths(stdout: string): ReadonlyArray<string> {
  const records = splitNulRecords(stdout);
  const paths: Array<string> = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined || record.length < 4) continue;
    paths.push(record.slice(3));
    if (/[RC]/.test(record.slice(0, 2))) index += 1;
  }
  return paths;
}

function withGitOutput(detail: string, result: GitVcsDriver.ExecuteGitResult): string {
  const output = splitLines(result.stderr).join(" ").slice(0, MAX_GIT_OUTPUT_LENGTH);
  return output.length > 0 ? `${detail} Git said: ${output}` : detail;
}

function describeFiles(files: ReadonlyArray<string>): string {
  const shown = files.slice(0, 5).join(", ");
  return files.length > 5 ? `${shown} and ${files.length - 5} more` : shown;
}

const lifecycleFailure = (input: {
  readonly operation: string;
  readonly reason: VcsWorktreeLifecycleFailureReason;
  readonly cwd: string;
  readonly detail: string;
  readonly refName?: string | null;
  readonly baseRefName?: string | null;
  readonly files?: ReadonlyArray<string>;
}) =>
  Effect.logWarning("Worktree operation refused", {
    operation: input.operation,
    reason: input.reason,
    cwd: input.cwd,
    refName: input.refName ?? null,
    baseRefName: input.baseRefName ?? null,
    fileCount: input.files?.length ?? 0,
  }).pipe(
    Effect.andThen(
      Effect.fail(
        new VcsWorktreeLifecycleError({
          operation: input.operation,
          reason: input.reason,
          cwd: input.cwd,
          ...(input.refName == null ? {} : { refName: input.refName }),
          ...(input.baseRefName == null ? {} : { baseRefName: input.baseRefName }),
          files: (input.files ?? []).slice(0, MAX_REPORTED_FILES),
          fileCount: input.files?.length ?? 0,
          detail: input.detail,
        }),
      ),
    ),
  );

const makeGit = Effect.gen(function* () {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const run = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    timeoutMs = READ_TIMEOUT_MS,
  ) =>
    driver.execute({
      operation,
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs,
      env: { LANGUAGE: "C", GIT_MERGE_AUTOEDIT: "no" },
    });
  const failed = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    result: GitVcsDriver.ExecuteGitResult,
    detail: string,
  ) =>
    new GitCommandError({
      operation,
      command: `git ${args[0] ?? ""}`.trim(),
      cwd,
      argumentCount: args.length,
      ...(result.exitCode === null ? {} : { exitCode: Number(result.exitCode) }),
      stdoutLength: result.stdout.length,
      stderrLength: result.stderr.length,
      detail,
    });
  const read = Effect.fn("WorktreeLifecycle.read")(function* (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    detail: string,
  ) {
    const result = yield* run(operation, cwd, args);
    if (result.exitCode !== 0) {
      return yield* failed(operation, cwd, args, result, detail);
    }
    return result.stdout;
  });
  return { driver, run, read, failed };
});

type Git = Effect.Success<typeof makeGit>;

const realPathOrSelf = Effect.fn("WorktreeLifecycle.realPathOrSelf")(function* (value: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(value).pipe(Effect.orElseSucceed(() => value));
});

const samePath = Effect.fn("WorktreeLifecycle.samePath")(function* (left: string, right: string) {
  return (yield* realPathOrSelf(left)) === (yield* realPathOrSelf(right));
});

const findWorktree = Effect.fn("WorktreeLifecycle.findWorktree")(function* (
  git: Git,
  operation: string,
  cwd: string,
  worktreePath: string,
) {
  const path = yield* Path.Path;
  const target = path.resolve(cwd, worktreePath);
  const worktrees = parseWorktreeList(
    yield* git.read(
      operation,
      cwd,
      ["worktree", "list", "--porcelain"],
      "Could not read the worktrees of this repository.",
    ),
  );
  for (const worktree of worktrees) {
    if (yield* samePath(worktree.path, target)) {
      return { worktrees, worktree };
    }
  }
  return yield* lifecycleFailure({
    operation,
    reason: "not_a_worktree",
    cwd,
    detail: `${target} is not a worktree of this repository.`,
  });
});

export const isLinkedWorktreeOf = Effect.fn("WorktreeLifecycle.isLinkedWorktreeOf")(function* (
  repository: string,
  folder: string,
): Effect.fn.Return<
  boolean,
  GitCommandError,
  GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
> {
  const git = yield* makeGit;
  const path = yield* Path.Path;
  const target = path.resolve(repository, folder);
  const worktrees = parseWorktreeList(
    yield* git.read(
      "WorktreeLifecycle.isLinkedWorktreeOf",
      repository,
      ["worktree", "list", "--porcelain"],
      "Could not read the worktrees of this repository.",
    ),
  );
  for (const worktree of worktrees) {
    if (!worktree.isMain && (yield* samePath(worktree.path, target))) return true;
  }
  return false;
});

const localBranchExists = (git: Git, operation: string, cwd: string, refName: string) =>
  git
    .run(operation, cwd, ["show-ref", "--verify", "--quiet", `${LOCAL_BRANCH_PREFIX}${refName}`])
    .pipe(Effect.map((result) => result.exitCode === 0));

const resolveLocalBaseBranch = Effect.fn("WorktreeLifecycle.resolveLocalBaseBranch")(function* (
  git: Git,
  cwd: string,
  baseRefName: string,
) {
  const requested = baseRefName.startsWith(LOCAL_BRANCH_PREFIX)
    ? baseRefName.slice(LOCAL_BRANCH_PREFIX.length)
    : baseRefName;
  if (yield* localBranchExists(git, MERGE_OPERATION, cwd, requested)) return requested;
  const remotes = splitLines(
    yield* git.read(MERGE_OPERATION, cwd, ["remote"], "Could not read the remotes."),
  );
  for (const remote of remotes) {
    const prefix = `${remote}/`;
    if (!requested.startsWith(prefix)) continue;
    const local = requested.slice(prefix.length);
    if (local.length > 0 && (yield* localBranchExists(git, MERGE_OPERATION, cwd, local))) {
      return local;
    }
  }
  return yield* lifecycleFailure({
    operation: MERGE_OPERATION,
    reason: "base_missing",
    cwd,
    baseRefName,
    detail: `The base branch ${baseRefName} does not exist in this repository as a local branch.`,
  });
});

const readChangedFiles = Effect.fn("WorktreeLifecycle.readChangedFiles")(function* (
  git: Git,
  operation: string,
  cwd: string,
  includeUntracked: boolean,
) {
  return statusPaths(
    yield* git.read(
      operation,
      cwd,
      [
        "status",
        "--porcelain",
        "-z",
        includeUntracked ? "--untracked-files=all" : "--untracked-files=no",
      ],
      "Could not read the changed files.",
    ),
  );
});

const revParse = (git: Git, operation: string, cwd: string, ref: string) =>
  git
    .read(operation, cwd, ["rev-parse", "--verify", `${ref}^{commit}`], `Could not resolve ${ref}.`)
    .pipe(Effect.map((stdout) => stdout.trim()));

const isAncestor = (git: Git, cwd: string, ancestor: string, descendant: string) =>
  git
    .run(MERGE_OPERATION, cwd, ["merge-base", "--is-ancestor", ancestor, descendant])
    .pipe(Effect.map((result) => result.exitCode === 0));

const mergeInCheckout = Effect.fn("WorktreeLifecycle.mergeInCheckout")(function* (
  git: Git,
  input: {
    readonly cwd: string;
    readonly checkoutPath: string;
    readonly baseRefName: string;
    readonly refName: string;
    readonly fastForward: boolean;
  },
) {
  const dirty = yield* readChangedFiles(git, MERGE_OPERATION, input.checkoutPath, false);
  if (dirty.length > 0) {
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "base_dirty",
      cwd: input.checkoutPath,
      refName: input.refName,
      baseRefName: input.baseRefName,
      files: dirty,
      detail: `The base branch ${input.baseRefName} has uncommitted changes in ${input.checkoutPath}: ${describeFiles(dirty)}. Commit or discard them, then merge again.`,
    });
  }
  const args = ["merge", "--no-edit", input.refName];
  const merge = yield* git.run(MERGE_OPERATION, input.checkoutPath, args, MERGE_TIMEOUT_MS);
  if (merge.exitCode === 0) {
    return input.fastForward ? ("fast_forward" as const) : ("merged" as const);
  }
  const conflicts = splitNulRecords(
    (yield* git.run(MERGE_OPERATION, input.checkoutPath, [
      "diff",
      "--name-only",
      "--diff-filter=U",
      "-z",
    ])).stdout,
  );
  const mergeInProgress =
    (yield* git.run(MERGE_OPERATION, input.checkoutPath, [
      "rev-parse",
      "--quiet",
      "--verify",
      "MERGE_HEAD",
    ])).exitCode === 0;
  if (mergeInProgress) {
    const abortArgs = ["merge", "--abort"];
    const abort = yield* git.run(MERGE_OPERATION, input.checkoutPath, abortArgs, MERGE_TIMEOUT_MS);
    if (abort.exitCode !== 0) {
      return yield* git.failed(
        MERGE_OPERATION,
        input.checkoutPath,
        abortArgs,
        abort,
        `The merge of ${input.refName} into ${input.baseRefName} failed and Git could not abort it. Run \`git merge --abort\` in ${input.checkoutPath}.`,
      );
    }
  }
  if (conflicts.length > 0) {
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "merge_conflict",
      cwd: input.checkoutPath,
      refName: input.refName,
      baseRefName: input.baseRefName,
      files: conflicts,
      detail: `The merge of ${input.refName} into ${input.baseRefName} has conflicts in: ${describeFiles(conflicts)}. The merge was aborted and ${input.baseRefName} is unchanged.`,
    });
  }
  return yield* git.failed(
    MERGE_OPERATION,
    input.checkoutPath,
    args,
    merge,
    withGitOutput(
      `Git could not merge ${input.refName} into ${input.baseRefName}. ${input.baseRefName} is unchanged.`,
      merge,
    ),
  );
});

function parseMergeTreeConflicts(stdout: string): ReadonlyArray<string> {
  const [, ...rest] = stdout.split("\0");
  const files: Array<string> = [];
  for (const record of rest) {
    if (record.length === 0) break;
    files.push(record);
  }
  return [...new Set(files)];
}

const mergeWithoutCheckout = Effect.fn("WorktreeLifecycle.mergeWithoutCheckout")(function* (
  git: Git,
  input: {
    readonly cwd: string;
    readonly baseRefName: string;
    readonly baseSha: string;
    readonly refName: string;
    readonly refSha: string;
    readonly fastForward: boolean;
  },
) {
  const baseRef = `${LOCAL_BRANCH_PREFIX}${input.baseRefName}`;
  const updateBase = Effect.fn("WorktreeLifecycle.updateBase")(function* (
    newSha: string,
    reflog: string,
  ) {
    const args = ["update-ref", "-m", reflog, baseRef, newSha, input.baseSha];
    const result = yield* git.run(MERGE_OPERATION, input.cwd, args);
    if (result.exitCode !== 0) {
      return yield* git.failed(
        MERGE_OPERATION,
        input.cwd,
        args,
        result,
        `Git could not move ${input.baseRefName}. It changed while the merge ran. Try again.`,
      );
    }
  });
  if (input.fastForward) {
    yield* updateBase(input.refSha, `merge ${input.refName}: Fast-forward`);
    return "fast_forward" as const;
  }
  const treeArgs = ["merge-tree", "--write-tree", "--name-only", "-z", input.baseSha, input.refSha];
  const tree = yield* git.run(MERGE_OPERATION, input.cwd, treeArgs, MERGE_TIMEOUT_MS);
  if (tree.exitCode === 1) {
    const conflicts = parseMergeTreeConflicts(tree.stdout);
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "merge_conflict",
      cwd: input.cwd,
      refName: input.refName,
      baseRefName: input.baseRefName,
      files: conflicts,
      detail: `The merge of ${input.refName} into ${input.baseRefName} has conflicts in: ${describeFiles(conflicts)}. ${input.baseRefName} is unchanged.`,
    });
  }
  const treeSha = tree.stdout.split("\0")[0]?.trim() ?? "";
  if (tree.exitCode !== 0 || treeSha.length === 0) {
    return yield* git.failed(
      MERGE_OPERATION,
      input.cwd,
      treeArgs,
      tree,
      `Git could not merge ${input.refName} into ${input.baseRefName} because ${input.baseRefName} is not checked out. Check out ${input.baseRefName} in the project folder, then merge again.`,
    );
  }
  const message = `Merge branch '${input.refName}' into ${input.baseRefName}`;
  const commitArgs = [
    "commit-tree",
    treeSha,
    "-p",
    input.baseSha,
    "-p",
    input.refSha,
    "-m",
    message,
  ];
  const commit = yield* git.run(MERGE_OPERATION, input.cwd, commitArgs);
  const commitSha = commit.stdout.trim();
  if (commit.exitCode !== 0 || commitSha.length === 0) {
    return yield* git.failed(
      MERGE_OPERATION,
      input.cwd,
      commitArgs,
      commit,
      withGitOutput(
        `Git could not create the merge commit for ${input.refName}. ${input.baseRefName} is unchanged.`,
        commit,
      ),
    );
  }
  yield* updateBase(commitSha, `merge ${input.refName}: Merge made without a checkout`);
  return "merged" as const;
});

export const mergeWorktree = Effect.fn("WorktreeLifecycle.mergeWorktree")(function* (
  input: VcsMergeWorktreeInput,
  options: MergeWorktreeOptions = {},
): Effect.fn.Return<
  VcsMergeWorktreeResult,
  GitCommandError | VcsWorktreeLifecycleError,
  GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
> {
  const git = yield* makeGit;
  const { worktrees, worktree } = yield* findWorktree(git, MERGE_OPERATION, input.cwd, input.path);
  const refName = worktree.branch;
  if (refName === null) {
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "worktree_detached",
      cwd: worktree.path,
      baseRefName: input.baseRefName,
      detail:
        "This worktree is not on a branch. Create a branch in the worktree, then merge again.",
    });
  }
  const baseRefName = yield* resolveLocalBaseBranch(git, input.cwd, input.baseRefName);
  if (baseRefName === refName) {
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "same_branch",
      cwd: worktree.path,
      refName,
      baseRefName,
      detail: `The worktree is on ${baseRefName}, the base branch. There is nothing to merge.`,
    });
  }
  const uncommitted = yield* readChangedFiles(git, MERGE_OPERATION, worktree.path, true);
  if (uncommitted.length > 0) {
    return yield* lifecycleFailure({
      operation: MERGE_OPERATION,
      reason: "worktree_dirty",
      cwd: worktree.path,
      refName,
      baseRefName,
      files: uncommitted,
      detail: `The worktree has uncommitted changes: ${describeFiles(uncommitted)}. Commit them, then merge again.`,
    });
  }
  const baseSha = yield* revParse(
    git,
    MERGE_OPERATION,
    input.cwd,
    `${LOCAL_BRANCH_PREFIX}${baseRefName}`,
  );
  const refSha = yield* revParse(
    git,
    MERGE_OPERATION,
    input.cwd,
    `${LOCAL_BRANCH_PREFIX}${refName}`,
  );
  if (yield* isAncestor(git, input.cwd, refSha, baseSha)) {
    return { baseRefName, mergedRefName: refName, commitSha: baseSha, outcome: "already_merged" };
  }
  const fastForward = yield* isAncestor(git, input.cwd, baseSha, refSha);
  const baseCheckout = worktrees.find((candidate) => candidate.branch === baseRefName);
  const outcome =
    baseCheckout === undefined
      ? yield* mergeWithoutCheckout(git, {
          cwd: input.cwd,
          baseRefName,
          baseSha,
          refName,
          refSha,
          fastForward,
        })
      : yield* (options.beforeCheckoutMerge?.(baseCheckout.path) ?? Effect.void).pipe(
          Effect.andThen(
            withGitCheckoutLease(
              yield* realPathOrSelf(baseCheckout.path),
              mergeInCheckout(git, {
                cwd: input.cwd,
                checkoutPath: baseCheckout.path,
                baseRefName,
                refName,
                fastForward,
              }),
            ),
          ),
        );
  const commitSha = yield* revParse(
    git,
    MERGE_OPERATION,
    input.cwd,
    `${LOCAL_BRANCH_PREFIX}${baseRefName}`,
  );
  yield* Effect.logInfo("Worktree branch merged", {
    cwd: input.cwd,
    refName,
    baseRefName,
    outcome,
  });
  return { baseRefName, mergedRefName: refName, commitSha, outcome };
});

const readDefaultBranch = Effect.fn("WorktreeLifecycle.readDefaultBranch")(function* (
  git: Git,
  cwd: string,
) {
  const remote = yield* git.driver
    .resolvePrimaryRemoteName(cwd)
    .pipe(Effect.orElseSucceed(() => null));
  if (remote === null) return null;
  return yield* git.driver
    .resolveDefaultBranchName(cwd, remote)
    .pipe(Effect.orElseSucceed(() => null));
});

const planWorktreeDiscard = Effect.fn("WorktreeLifecycle.planWorktreeDiscard")(function* (
  input: VcsDiscardWorktreeInput,
): Effect.fn.Return<
  WorktreeDiscardPlan,
  GitCommandError | VcsWorktreeLifecycleError,
  GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
> {
  const git = yield* makeGit;
  const fileSystem = yield* FileSystem.FileSystem;
  const { worktree } = yield* findWorktree(git, DISCARD_OPERATION, input.cwd, input.path);
  if (worktree.isMain) {
    return yield* lifecycleFailure({
      operation: DISCARD_OPERATION,
      reason: "not_a_worktree",
      cwd: worktree.path,
      refName: worktree.branch,
      detail: `${worktree.path} is the main folder of this repository. Only a worktree can be discarded.`,
    });
  }
  const present = yield* fileSystem.exists(worktree.path).pipe(Effect.orElseSucceed(() => false));
  if (present && input.discardChanges !== true) {
    const uncommitted = yield* readChangedFiles(git, DISCARD_OPERATION, worktree.path, true);
    if (uncommitted.length > 0) {
      return yield* lifecycleFailure({
        operation: DISCARD_OPERATION,
        reason: "worktree_dirty",
        cwd: worktree.path,
        refName: worktree.branch,
        files: uncommitted,
        detail: `The worktree has uncommitted changes: ${describeFiles(uncommitted)}. Confirm that you want to discard them.`,
      });
    }
  }
  const defaultBranch = yield* readDefaultBranch(git, input.cwd);
  const isDefaultBranch =
    worktree.branch !== null &&
    (worktree.branch === defaultBranch ||
      (defaultBranch === null && FALLBACK_DEFAULT_BRANCHES.includes(worktree.branch)));
  return {
    worktreePath: worktree.path,
    refName: worktree.branch,
    deleteBranch: worktree.branch !== null && !isDefaultBranch,
  };
});

export const discardWorktree = Effect.fn("WorktreeLifecycle.discardWorktree")(function* (
  input: VcsDiscardWorktreeInput,
  options: DiscardWorktreeOptions = {},
): Effect.fn.Return<
  VcsDiscardWorktreeResult,
  GitCommandError | VcsWorktreeLifecycleError,
  GitVcsDriver.GitVcsDriver | FileSystem.FileSystem | Path.Path
> {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const plan = yield* planWorktreeDiscard(input);
  yield* options.beforeRemove?.(plan.worktreePath) ?? Effect.void;
  yield* (
    options.remove?.(plan.worktreePath) ??
    driver.removeWorktree({ cwd: input.cwd, path: plan.worktreePath, force: true })
  );
  if (!plan.deleteBranch || plan.refName === null) {
    yield* Effect.logInfo("Worktree discarded", { cwd: input.cwd, path: plan.worktreePath });
    return { deletedRefName: null };
  }
  yield* driver.deleteLocalBranch({ cwd: input.cwd, refName: plan.refName, force: true });
  yield* Effect.logInfo("Worktree discarded", {
    cwd: input.cwd,
    path: plan.worktreePath,
    deletedRefName: plan.refName,
  });
  return { deletedRefName: plan.refName };
});
