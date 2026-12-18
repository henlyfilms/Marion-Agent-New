import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { type BuilderWorktree, isBuilderWorktreeBranch } from "./builder-thread-index";

const GIT_TIMEOUT_MS = 30_000;
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;
const EMPTY_BRANCH_WAIT_MS = 24 * 60 * 60_000;
const HIDDEN_FILE_FLAG = /^[a-zS] /mu;
const REBUILT_FOLDERS: ReadonlySet<string> = new Set([
  ".cache",
  ".gradle",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".output",
  ".parcel-cache",
  ".pytest_cache",
  ".ruff_cache",
  ".svelte-kit",
  ".turbo",
  ".venv",
  ".vite",
  "DerivedData",
  "__pycache__",
  "node_modules",
  "target",
  "venv",
]);
const REBUILT_FILE = /(?:^|\/)(?:\.DS_Store|\.eslintcache|[^/]+\.(?:log|pyc|tsbuildinfo))$/u;
const REBUILT_WORDS: ReadonlySet<string> = new Set([
  "build",
  "cache",
  "coverage",
  "dist",
  "generated",
  "log",
  "logs",
  "out",
  "output",
  "temp",
  "tmp",
]);

function rebuiltFolder(name: string): boolean {
  return REBUILT_FOLDERS.has(name) || name.split(/[-_.]/u).some((word) => REBUILT_WORDS.has(word.toLowerCase()));
}

const logger = createMarionLogger("builder-worktree-cleanup");

export type WorktreeCleanup =
  | { kind: "removed"; worktreePath: string | null }
  | { kind: "gone" }
  | { kind: "kept"; reason: "not-builder" | "unmerged" | "uncommitted" | "ignored-files" | "in-use" | "waits" | "git" };

function git(folder: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", folder, ...args],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_LIMIT, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

async function commitOf(folder: string, ref: string): Promise<string | null> {
  return (await git(folder, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))?.trim() || null;
}

async function branchCheckout(folder: string, branch: string): Promise<{ path: string | null; main: boolean } | null> {
  const list = await git(folder, ["worktree", "list", "--porcelain"]);
  if (list === null) return null;
  const blocks = list.split(/\n\n/u);
  const index = blocks.findIndex((block) => block.split("\n").includes(`branch refs/heads/${branch}`));
  const path = blocks[index]
    ?.split("\n")
    .find((line) => line.startsWith("worktree "))
    ?.slice("worktree ".length);
  return { path: path ?? null, main: index === 0 };
}

async function mergedInto(folder: string, tip: string, targets: readonly string[]): Promise<boolean> {
  for (const target of targets) {
    if ((await commitOf(folder, target)) === null) continue;
    if ((await git(folder, ["merge-base", "--is-ancestor", tip, target])) !== null) return true;
  }
  return false;
}

async function hasLocalWork(worktreePath: string): Promise<boolean> {
  const status = await git(worktreePath, ["status", "--porcelain", "--untracked-files=all"]);
  if (status === null || status.trim() !== "") return true;
  const files = await git(worktreePath, ["ls-files", "-v"]);
  return files === null || HIDDEN_FILE_FLAG.test(files);
}

async function sameFile(left: string, right: string): Promise<boolean> {
  const contents = await Promise.all([left, right].map((path) => readFile(path).catch(() => null)));
  const [first, second] = contents;
  return Boolean(first && second && first.equals(second));
}

async function hasOwnIgnoredFiles(worktreePath: string, folder: string): Promise<boolean> {
  const list = await git(worktreePath, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--no-empty-directory",
  ]);
  if (list === null) return true;
  for (const path of list.split("\0")) {
    if (path === "" || REBUILT_FILE.test(path)) continue;
    const folders = path.split("/").slice(0, -1);
    if (folders.some(rebuiltFolder)) continue;
    if (path.endsWith("/") || !(await sameFile(join(worktreePath, path), join(folder, path)))) return true;
  }
  return false;
}

async function clean(worktree: BuilderWorktree, now: number): Promise<WorktreeCleanup> {
  const { folder, branch } = worktree;
  if (branch === null || !isBuilderWorktreeBranch(branch)) return { kind: "kept", reason: "not-builder" };
  const ref = `refs/heads/${branch}`;
  if (!existsSync(folder) || (await git(folder, ["rev-parse", "--git-dir"])) === null)
    return { kind: "kept", reason: "git" };
  const tip = await commitOf(folder, ref);
  const checkout = await branchCheckout(folder, branch);
  if (checkout === null) return { kind: "kept", reason: "git" };
  if (tip === null) return checkout.path === null ? { kind: "gone" } : { kind: "kept", reason: "git" };
  if (checkout.main) return { kind: "kept", reason: "in-use" };
  const { baseRef, baseCommit } = worktree;
  const openBranch = (await git(folder, ["symbolic-ref", "--quiet", "HEAD"]))?.trim();
  const targets = [...(baseRef === null ? [] : [`refs/heads/${baseRef}`]), ...(openBranch ? [openBranch] : [])];
  if (!(await mergedInto(folder, tip, targets))) return { kind: "kept", reason: "unmerged" };
  const empty = baseCommit === null || tip === baseCommit;
  if (empty && now - worktree.usedAt < EMPTY_BRANCH_WAIT_MS) return { kind: "kept", reason: "waits" };
  if (checkout.path !== null) {
    if (existsSync(checkout.path) && (await hasLocalWork(checkout.path)))
      return { kind: "kept", reason: "uncommitted" };
    if (existsSync(checkout.path) && (await hasOwnIgnoredFiles(checkout.path, folder)))
      return { kind: "kept", reason: "ignored-files" };
    if ((await commitOf(folder, ref)) !== tip) return { kind: "kept", reason: "in-use" };
    if ((await git(folder, ["worktree", "remove", checkout.path])) === null) return { kind: "kept", reason: "git" };
  }
  if ((await git(folder, ["update-ref", "-d", ref, tip])) === null) return { kind: "kept", reason: "git" };
  await git(folder, ["config", "--local", "--remove-section", `branch.${branch}`]);
  return { kind: "removed", worktreePath: checkout.path };
}

export function cleanBuilderWorktree(worktree: BuilderWorktree, now: number): Effect.Effect<WorktreeCleanup> {
  return Effect.promise(() =>
    clean(worktree, now).catch((error: unknown): WorktreeCleanup => {
      logger.warn("Could not check a Builder worktree.", { branch: worktree.branch, error: toLogValue(error) });
      return { kind: "kept", reason: "git" };
    }),
  ).pipe(
    Effect.tap((cleanup) =>
      Effect.sync(() => {
        if (cleanup.kind === "removed")
          logger.info("Removed a merged Builder worktree.", { branch: worktree.branch, path: cleanup.worktreePath });
      }),
    ),
  );
}
