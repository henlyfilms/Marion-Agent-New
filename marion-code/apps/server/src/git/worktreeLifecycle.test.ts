import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { GitCommandError, VcsWorktreeLifecycleError } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorktreeLifecycle from "./worktreeLifecycle.ts";

const layer = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "mc-worktree-lifecycle-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const isLifecycleError = Schema.is(VcsWorktreeLifecycleError);
const isGitCommandError = Schema.is(GitCommandError);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "WorktreeLifecycle.test.git",
      cwd,
      args,
      timeoutMs: 20_000,
    });
    return result.stdout.trim();
  });

const write = (cwd: string, relativePath: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(cwd, relativePath), contents);
  });

const read = (cwd: string, relativePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fileSystem.readFileString(path.join(cwd, relativePath));
  });

const commitFile = (cwd: string, relativePath: string, contents: string, message: string) =>
  Effect.gen(function* () {
    yield* write(cwd, relativePath, contents);
    yield* git(cwd, ["add", relativePath]);
    yield* git(cwd, ["commit", "-m", message]);
  });

const makeRepository = Effect.fn("WorktreeLifecycleTest.makeRepository")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-worktree-lifecycle-repo-" }),
  );
  const repo = path.join(root, "repo");
  yield* fileSystem.makeDirectory(repo);
  yield* git(repo, ["init", "--initial-branch=main"]);
  yield* git(repo, ["config", "user.email", "test@test.com"]);
  yield* git(repo, ["config", "user.name", "Test"]);
  yield* commitFile(repo, "shared.txt", "base\n", "Base commit");
  const addWorktree = (name: string) =>
    Effect.gen(function* () {
      const worktreePath = path.join(root, `worktree-${name}`);
      yield* git(repo, ["worktree", "add", "-b", name, worktreePath, "main"]);
      return worktreePath;
    });
  return { root, repo, addWorktree };
});

const branchExists = (cwd: string, refName: string) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "WorktreeLifecycle.test.branchExists",
      cwd,
      args: ["show-ref", "--verify", "--quiet", `refs/heads/${refName}`],
      allowNonZeroExit: true,
      timeoutMs: 20_000,
    });
    return result.exitCode === 0;
  });

it.layer(layer)("worktreeLifecycle", (it) => {
  it.effect("merges a worktree branch into the checked out base branch", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* commitFile(repo, "main.txt", "main\n", "Add main file");

      const result = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      });

      assert.equal(result.outcome, "merged");
      assert.equal(result.baseRefName, "main");
      assert.equal(result.mergedRefName, "feature");
      assert.equal(result.commitSha, yield* git(repo, ["rev-parse", "main"]));
      assert.equal(yield* read(repo, "feature.txt"), "feature\n");
      assert.equal(yield* read(repo, "main.txt"), "main\n");
      assert.equal(yield* git(repo, ["status", "--porcelain"]), "");
      assert.equal(yield* git(repo, ["rev-list", "--count", "--merges", "main"]), "1");
    }),
  );

  it.effect("fast-forwards the base branch and reports a merged branch as already merged", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");

      const first = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "refs/heads/main",
      });
      assert.equal(first.outcome, "fast_forward");
      assert.equal(first.commitSha, yield* git(feature, ["rev-parse", "HEAD"]));
      assert.equal(yield* read(repo, "feature.txt"), "feature\n");

      const second = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      });
      assert.equal(second.outcome, "already_merged");
      assert.equal(second.commitSha, first.commitSha);
    }),
  );

  it.effect("aborts a conflicting merge and leaves the base branch clean", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      const sibling = yield* addWorktree("sibling");
      yield* commitFile(sibling, "sibling.txt", "sibling\n", "Sibling work");
      yield* write(sibling, "draft.txt", "not committed\n");
      yield* commitFile(feature, "shared.txt", "feature\n", "Change shared in feature");
      yield* commitFile(repo, "shared.txt", "main\n", "Change shared in main");
      const baseBefore = yield* git(repo, ["rev-parse", "main"]);
      const siblingBefore = yield* git(sibling, ["rev-parse", "HEAD"]);

      const error = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      }).pipe(Effect.flip);

      assert.isTrue(isLifecycleError(error));
      if (!isLifecycleError(error)) return;
      assert.equal(error.reason, "merge_conflict");
      assert.deepEqual(error.files, ["shared.txt"]);
      assert.equal(error.fileCount, 1);
      assert.include(error.message, "shared.txt");
      assert.include(error.message, "The merge was aborted and main is unchanged.");
      assert.equal(yield* git(repo, ["rev-parse", "main"]), baseBefore);
      assert.equal(yield* git(repo, ["status", "--porcelain"]), "");
      assert.equal(yield* read(repo, "shared.txt"), "main\n");
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      assert.isFalse(yield* fileSystem.exists(path.join(repo, ".git", "MERGE_HEAD")));
      assert.equal(yield* git(sibling, ["rev-parse", "HEAD"]), siblingBefore);
      assert.equal(yield* read(sibling, "draft.txt"), "not committed\n");
      assert.equal(yield* git(feature, ["status", "--porcelain"]), "");
    }),
  );

  it.effect("refuses to merge into a base branch with uncommitted changes", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* write(repo, "shared.txt", "local edit\n");
      const baseBefore = yield* git(repo, ["rev-parse", "main"]);

      const error = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      }).pipe(Effect.flip);

      assert.isTrue(isLifecycleError(error));
      if (!isLifecycleError(error)) return;
      assert.equal(error.reason, "base_dirty");
      assert.deepEqual(error.files, ["shared.txt"]);
      assert.equal(yield* git(repo, ["rev-parse", "main"]), baseBefore);
      assert.equal(yield* read(repo, "shared.txt"), "local edit\n");
    }),
  );

  it.effect("reports why Git refused a merge that has no conflict", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* commitFile(repo, "main.txt", "main\n", "Add main file");
      yield* write(repo, "feature.txt", "untracked in base\n");
      const baseBefore = yield* git(repo, ["rev-parse", "main"]);

      const error = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      }).pipe(Effect.flip);

      assert.isTrue(isGitCommandError(error));
      assert.include(error.message, "Git could not merge feature into main. main is unchanged.");
      assert.include(error.message, "feature.txt");
      assert.equal(yield* git(repo, ["rev-parse", "main"]), baseBefore);
      assert.equal(yield* read(repo, "feature.txt"), "untracked in base\n");
      assert.equal(yield* git(repo, ["status", "--porcelain"]), "?? feature.txt");
    }),
  );

  it.effect("refuses to merge a worktree with uncommitted changes", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* write(feature, "untracked.txt", "new\n");

      const error = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      }).pipe(Effect.flip);

      assert.isTrue(isLifecycleError(error));
      if (!isLifecycleError(error)) return;
      assert.equal(error.reason, "worktree_dirty");
      assert.deepEqual(error.files, ["untracked.txt"]);
    }),
  );

  it.effect("merges into a base branch that no folder has checked out", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* commitFile(repo, "main.txt", "main\n", "Add main file");
      yield* git(repo, ["switch", "-c", "other"]);
      yield* write(repo, "scratch.txt", "kept\n");

      const result = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      });

      assert.equal(result.outcome, "merged");
      assert.equal(result.commitSha, yield* git(repo, ["rev-parse", "main"]));
      assert.equal(yield* git(repo, ["show", "main:feature.txt"]), "feature");
      assert.equal(yield* git(repo, ["show", "main:main.txt"]), "main");
      assert.equal(yield* git(repo, ["branch", "--show-current"]), "other");
      assert.equal(yield* read(repo, "scratch.txt"), "kept\n");
    }),
  );

  it.effect("reports conflicts for a base branch that no folder has checked out", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "shared.txt", "feature\n", "Change shared in feature");
      yield* commitFile(repo, "shared.txt", "main\n", "Change shared in main");
      yield* git(repo, ["switch", "-c", "other"]);
      const baseBefore = yield* git(repo, ["rev-parse", "main"]);

      const error = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "main",
      }).pipe(Effect.flip);

      assert.isTrue(isLifecycleError(error));
      if (!isLifecycleError(error)) return;
      assert.equal(error.reason, "merge_conflict");
      assert.deepEqual(error.files, ["shared.txt"]);
      assert.equal(yield* git(repo, ["rev-parse", "main"]), baseBefore);
    }),
  );

  it.effect("refuses a base branch that does not exist and a folder that is not a worktree", () =>
    Effect.gen(function* () {
      const { root, repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");

      const missingBase = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "release",
      }).pipe(Effect.flip);
      assert.isTrue(isLifecycleError(missingBase) && missingBase.reason === "base_missing");

      const sameBranch = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: feature,
        baseRefName: "feature",
      }).pipe(Effect.flip);
      assert.isTrue(isLifecycleError(sameBranch) && sameBranch.reason === "same_branch");

      const notWorktree = yield* WorktreeLifecycle.mergeWorktree({
        cwd: repo,
        path: root,
        baseRefName: "main",
      }).pipe(Effect.flip);
      assert.isTrue(isLifecycleError(notWorktree) && notWorktree.reason === "not_a_worktree");
    }),
  );

  it.effect("discards a clean worktree and deletes its branch", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const feature = yield* addWorktree("feature");
      const sibling = yield* addWorktree("sibling");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      yield* write(sibling, "draft.txt", "not committed\n");

      const result = yield* WorktreeLifecycle.discardWorktree({ cwd: repo, path: feature });

      assert.deepEqual(result, { deletedRefName: "feature" });
      assert.isFalse(yield* fileSystem.exists(feature));
      assert.isFalse(yield* branchExists(repo, "feature"));
      assert.notInclude(yield* git(repo, ["worktree", "list", "--porcelain"]), feature);
      assert.isTrue(yield* fileSystem.exists(sibling));
      assert.isTrue(yield* branchExists(repo, "sibling"));
      assert.equal(yield* read(sibling, "draft.txt"), "not committed\n");
      assert.equal(yield* git(repo, ["branch", "--show-current"]), "main");
    }),
  );

  it.effect("keeps a worktree with uncommitted changes until the discard is confirmed", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const feature = yield* addWorktree("feature");
      yield* write(feature, "shared.txt", "edited\n");
      yield* write(feature, "untracked.txt", "new\n");

      const error = yield* WorktreeLifecycle.discardWorktree({ cwd: repo, path: feature }).pipe(
        Effect.flip,
      );

      assert.isTrue(isLifecycleError(error));
      if (!isLifecycleError(error)) return;
      assert.equal(error.reason, "worktree_dirty");
      assert.deepEqual([...error.files].toSorted(), ["shared.txt", "untracked.txt"]);
      assert.isTrue(yield* fileSystem.exists(feature));
      assert.isTrue(yield* branchExists(repo, "feature"));
      assert.equal(yield* read(feature, "untracked.txt"), "new\n");

      const result = yield* WorktreeLifecycle.discardWorktree({
        cwd: repo,
        path: feature,
        discardChanges: true,
      });

      assert.deepEqual(result, { deletedRefName: "feature" });
      assert.isFalse(yield* fileSystem.exists(feature));
      assert.isFalse(yield* branchExists(repo, "feature"));
    }),
  );

  it.effect("deletes a branch with commits that are not merged", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const feature = yield* addWorktree("feature");
      yield* commitFile(feature, "feature.txt", "feature\n", "Add feature");
      const baseBefore = yield* git(repo, ["rev-parse", "main"]);

      const result = yield* WorktreeLifecycle.discardWorktree({ cwd: repo, path: feature });

      assert.deepEqual(result, { deletedRefName: "feature" });
      assert.isFalse(yield* branchExists(repo, "feature"));
      assert.equal(yield* git(repo, ["rev-parse", "main"]), baseBefore);
    }),
  );

  it.effect("refuses to discard the main folder and keeps the default branch", () =>
    Effect.gen(function* () {
      const { root, repo, addWorktree } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const feature = yield* addWorktree("feature");

      const mainFolder = yield* WorktreeLifecycle.discardWorktree({ cwd: repo, path: repo }).pipe(
        Effect.flip,
      );
      assert.isTrue(isLifecycleError(mainFolder) && mainFolder.reason === "not_a_worktree");
      assert.isTrue(yield* fileSystem.exists(path.join(repo, "shared.txt")));

      yield* git(repo, ["switch", "--detach"]);
      const defaultWorktree = path.join(root, "worktree-main");
      yield* git(repo, ["worktree", "add", defaultWorktree, "main"]);
      const kept = yield* WorktreeLifecycle.discardWorktree({ cwd: repo, path: defaultWorktree });
      assert.deepEqual(kept, { deletedRefName: null });
      assert.isFalse(yield* fileSystem.exists(defaultWorktree));
      assert.isTrue(yield* branchExists(repo, "main"));
      assert.isTrue(yield* fileSystem.exists(feature));
    }),
  );

  it.effect("discards the first linked worktree of a bare repository", () =>
    Effect.gen(function* () {
      const { root, repo } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const bare = path.join(root, "bare.git");
      yield* git(root, ["clone", "--bare", repo, bare]);
      const first = path.join(root, "bare-first");
      yield* git(root, ["--git-dir", bare, "worktree", "add", "-b", "first", first, "main"]);
      const second = path.join(root, "bare-second");
      yield* git(root, ["--git-dir", bare, "worktree", "add", "-b", "second", second, "main"]);

      assert.isTrue(yield* WorktreeLifecycle.isLinkedWorktreeOf(second, first));
      const result = yield* WorktreeLifecycle.discardWorktree({ cwd: second, path: first });

      assert.deepEqual(result, { deletedRefName: "first" });
      assert.isFalse(yield* fileSystem.exists(first));
      assert.isTrue(yield* fileSystem.exists(second));
    }),
  );

  it.effect("tells a linked worktree from the main folder and from a plain folder", () =>
    Effect.gen(function* () {
      const { root, repo, addWorktree } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const feature = yield* addWorktree("feature");
      const plain = path.join(root, "bot-folder");
      yield* fileSystem.makeDirectory(plain);

      assert.isTrue(yield* WorktreeLifecycle.isLinkedWorktreeOf(repo, feature));
      assert.isFalse(yield* WorktreeLifecycle.isLinkedWorktreeOf(repo, repo));
      assert.isFalse(yield* WorktreeLifecycle.isLinkedWorktreeOf(repo, plain));
      const notARepository = yield* WorktreeLifecycle.isLinkedWorktreeOf(plain, feature).pipe(
        Effect.flip,
      );
      assert.isTrue(isGitCommandError(notARepository));
    }),
  );

  it.effect("stops before removal when the caller's check fails", () =>
    Effect.gen(function* () {
      const { repo, addWorktree } = yield* makeRepository();
      const fileSystem = yield* FileSystem.FileSystem;
      const feature = yield* addWorktree("feature");

      const error = yield* WorktreeLifecycle.discardWorktree(
        { cwd: repo, path: feature },
        {
          beforeRemove: (worktreePath) =>
            Effect.fail(
              new GitCommandError({
                operation: "WorktreeLifecycle.test.beforeRemove",
                command: "git worktree remove",
                cwd: worktreePath,
                detail: "A thread is still working in this worktree.",
              }),
            ),
        },
      ).pipe(Effect.flip);

      assert.isTrue(isGitCommandError(error));
      assert.isTrue(yield* fileSystem.exists(feature));
      assert.isTrue(yield* branchExists(repo, "feature"));
    }),
  );
});
