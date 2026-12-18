import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanBuilderWorktree } from "./builder-worktree-cleanup";

const BRANCH = "marion/builder-0123456789abcdef";
let root = "";
let folder = "";
let copy = "";
let baseCommit = "";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@invalid", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" },
  ).trim();
}

function clean() {
  return Effect.runPromise(
    cleanBuilderWorktree(
      {
        runner: "codex",
        runIds: [],
        folder,
        branch: BRANCH,
        baseRef: "main",
        baseCommit,
        usedAt: Date.now(),
        cleaned: false,
      },
      Date.now(),
    ),
  );
}

describe("cleanBuilderWorktree", () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "marion-worktree-cleanup-")));
    folder = join(root, "project");
    copy = join(root, "copy");
    mkdirSync(folder);
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(join(folder, ".gitignore"), "node_modules/\ndata/\n.env\n*.log\n");
    git(folder, "add", ".");
    git(folder, "commit", "-q", "-m", "Start");
    baseCommit = git(folder, "rev-parse", "HEAD");
    git(folder, "worktree", "add", "-q", copy, "-b", BRANCH);
    writeFileSync(join(copy, "work.txt"), "done\n");
    git(copy, "add", "work.txt");
    git(copy, "commit", "-q", "-m", "Work");
    git(folder, "merge", "-q", "--no-ff", BRANCH, "-m", "Merge the work");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("removes a merged copy with only files that a build makes again", async () => {
    mkdirSync(join(copy, "node_modules", "tool"), { recursive: true });
    writeFileSync(join(copy, "node_modules", "tool", "index.js"), "1\n");
    writeFileSync(join(copy, "run.log"), "log\n");
    writeFileSync(join(folder, ".git", "info", "exclude"), "build-output/\n");
    mkdirSync(join(copy, "build-output"));
    writeFileSync(join(copy, "build-output", "cache.txt"), "made again\n");
    writeFileSync(join(folder, ".env"), "NAME=same\n");
    writeFileSync(join(copy, ".env"), "NAME=same\n");
    expect(await clean()).toEqual({ kind: "removed", worktreePath: copy });
    expect(existsSync(copy)).toBe(false);
  });

  it("keeps a merged copy with its own ignored file", async () => {
    writeFileSync(join(folder, ".env"), "NAME=main\n");
    writeFileSync(join(copy, ".env"), "NAME=changed\n");
    expect(await clean()).toEqual({ kind: "kept", reason: "ignored-files" });
    expect(existsSync(join(copy, ".env"))).toBe(true);
  });

  it("keeps a merged copy with an ignored data folder", async () => {
    mkdirSync(join(copy, "data"));
    writeFileSync(join(copy, "data", "local.db"), "rows\n");
    expect(await clean()).toEqual({ kind: "kept", reason: "ignored-files" });
    expect(existsSync(join(copy, "data", "local.db"))).toBe(true);
  });
});
