import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createMarionLogger, toLogValue } from "@marion/logging";

const logger = createMarionLogger("repository-state");

const GIT_DEADLINE_MS = 3_000;
const GIT_OUTPUT_LIMIT = 4 * 1024 * 1024;
const STATUS_ENTRY_LIMIT = 500;

export interface RepositoryReading {
  readonly digest: string;
  readonly changedSince: boolean;
}

export type RepositoryState = (repository: string, sinceMs: number | null) => Promise<RepositoryReading | null>;

function git(repository: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", repository, ...args],
      { timeout: GIT_DEADLINE_MS, maxBuffer: GIT_OUTPUT_LIMIT, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          logger.debug("A git state check did not finish.", toLogValue(error));
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function statusPaths(status: string): string[] {
  const entries = status.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < entries.length && paths.length < STATUS_ENTRY_LIMIT; index += 1) {
    const entry = entries[index] ?? "";
    if (entry.length <= 3) continue;
    paths.push(entry.slice(3));
    if (/[RC]/u.test(entry.slice(0, 2))) index += 1;
  }
  return paths;
}

interface FileMark {
  readonly text: string;
  readonly mtimeMs: number | null;
}

async function fileMark(path: string): Promise<FileMark> {
  try {
    const info = await stat(path);
    return { text: `${path}\0${info.size}\0${info.mtimeMs}`, mtimeMs: info.mtimeMs };
  } catch (error) {
    logger.debug("A changed path has no file.", toLogValue(error));
    return { text: `${path}\0gone`, mtimeMs: null };
  }
}

export const gitRepositoryState: RepositoryState = async (repository, sinceMs) => {
  const [head, status, headLog] = await Promise.all([
    git(repository, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    git(repository, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
    sinceMs === null ? Promise.resolve(null) : git(repository, ["rev-parse", "--absolute-git-dir"]),
  ]);
  if (status === null) return null;
  const marks = await Promise.all(statusPaths(status).map((path) => fileMark(join(repository, path))));
  const headMoved = headLog === null || sinceMs === null ? null : await fileMark(join(headLog.trim(), "logs", "HEAD"));
  const digest = createHash("sha256")
    .update(head?.trim() ?? "")
    .update("\n")
    .update(status)
    .update("\n")
    .update(marks.map((mark) => mark.text).join("\n"))
    .digest("hex");
  const changedSince =
    sinceMs !== null &&
    [...marks, ...(headMoved === null ? [] : [headMoved])].some(
      (mark) => mark.mtimeMs !== null && mark.mtimeMs >= sinceMs,
    );
  return { digest, changedSince };
};
