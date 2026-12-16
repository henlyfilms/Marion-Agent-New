import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { gitRepositoryState } from "./repository-state";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

it("does not read the old name of a staged rename as a changed file", async () => {
  const repository = mkdtempSync(join(tmpdir(), "marion-repository-state-"));
  folders.push(repository);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, "old-name.txt"), "content\n");
  writeFileSync(join(repository, ".gitignore"), "-name.txt\n");
  git("add", "old-name.txt", ".gitignore");
  git("commit", "-q", "-m", "first");
  git("mv", "old-name.txt", "new-name.txt");
  const past = new Date(Date.now() - 60_000);
  for (const name of ["new-name.txt", ".git/logs/HEAD"]) utimesSync(join(repository, name), past, past);
  writeFileSync(join(repository, "-name.txt"), "unrelated ignored file\n");

  const state = await gitRepositoryState(repository, Date.now() - 30_000);

  expect(state).not.toBeNull();
  expect(state?.changedSince).toBe(false);
});
