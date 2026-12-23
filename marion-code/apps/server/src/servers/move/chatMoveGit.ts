import type { ChatMoveLeft } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { CHECKPOINT_REFS_PREFIX } from "../../vcs/VcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { isPrivateFile, isRebuiltFile, PRIVATE_REASON } from "./privateFiles.ts";

/** Room for the whole history of a project, for a computer that has no copy of it yet. */
export const MAX_GIT_BYTES = 1024 * 1024 * 1024;
export const MAX_STATES_BYTES = 200 * 1024 * 1024;
const MAX_KNOWN_COMMITS = 400;
const STATE_REFS = [CHECKPOINT_REFS_PREFIX, "refs/t3/checkpoints"];
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false"];

const git = Effect.fn("chatMove.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  options: { readonly stdin?: string; readonly allowNonZeroExit?: boolean } = {},
) {
  const processes = yield* VcsProcess.VcsProcess;
  return yield* processes.run({
    operation: "chatMove.git",
    command: "git",
    cwd,
    args: [...NO_HOOKS, ...args],
    timeoutMs: 600_000,
    maxOutputBytes: 32 * 1024 * 1024,
    env: { GIT_LFS_SKIP_SMUDGE: "1" },
    ...options,
  });
});

const line = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args, { allowNonZeroExit: true }).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
  );

/** An address without the name and key that some people keep in it. */
export const withoutCredentials = (url: string) =>
  url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]*)@/iu, (whole, scheme: string) =>
    /^https?:/iu.test(scheme) ? scheme : whole,
  );

export const describeRepository = Effect.fn("chatMove.describeRepository")(function* (
  root: string,
) {
  const path = yield* Path.Path;
  const [topLevel, prefix, roots, remote] = yield* Effect.all([
    line(root, ["rev-parse", "--show-toplevel"]),
    line(root, ["rev-parse", "--show-prefix"]),
    line(root, ["rev-list", "--max-parents=0", "HEAD"]),
    line(root, ["remote", "get-url", "origin"]),
  ]);
  return {
    topLevel,
    folderName: path.basename(topLevel),
    prefix: prefix.replace(/\/$/u, ""),
    rootCommit: roots.split("\n").at(-1) || null,
    remoteUrl: remote === "" ? null : withoutCredentials(remote),
  };
});

/** Files of a Git project that Git does not carry, without the ones a project makes again. */
export const filesThatStay = Effect.fn("chatMove.filesThatStay")(function* (root: string) {
  const list = (args: ReadonlyArray<string>) =>
    git(root, ["ls-files", "-z", "--others", "--exclude-standard", ...args]).pipe(
      Effect.map(({ stdout }) => stdout.split("\0").filter((file) => file !== "")),
    );
  const [untracked, ignored] = yield* Effect.all([list([]), list(["--ignored", "--directory"])]);
  return [
    ...untracked.filter(isPrivateFile).map((what): ChatMoveLeft => ({ what, why: PRIVATE_REASON })),
    ...ignored
      .filter((file) => !isRebuiltFile(file))
      .map((what): ChatMoveLeft => ({
        what,
        why: isPrivateFile(what) ? PRIVATE_REASON : "Git ignores it.",
      })),
  ];
});

export const hasCommit = (root: string, commit: string) =>
  git(root, ["cat-file", "-e", `${commit}^{commit}`], { allowNonZeroExit: true }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.orElseSucceed(() => false),
  );

/** Commits this copy of a project has, so that another computer sends only the rest. */
export const knownCommits = Effect.fn("chatMove.knownCommits")(function* (root: string) {
  const refs = yield* line(root, [
    "for-each-ref",
    "--sort=-creatordate",
    `--count=${MAX_KNOWN_COMMITS}`,
    "--format=%(objectname) %(objecttype)",
  ]);
  const head = yield* line(root, ["rev-parse", "HEAD"]);
  return [
    ...new Set([
      ...(head === "" ? [] : [head]),
      ...refs.split("\n").flatMap((ref) => (ref.endsWith(" commit") ? [ref.slice(0, -7)] : [])),
    ]),
  ];
});

/** The saved states that a rewind of the chat goes back to. */
export const packStates = Effect.fn("chatMove.packStates")(function* (input: {
  readonly root: string;
  readonly refs: ReadonlySet<string>;
  readonly known: ReadonlyArray<string>;
  readonly bundle: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  if (input.refs.size === 0) return { refs: [], bytes: 0 };
  const stored = yield* line(input.root, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...STATE_REFS,
  ]);
  const known = yield* Effect.filter(input.known, (commit) => hasCommit(input.root, commit), {
    concurrency: 4,
  });
  const there = new Set(known);
  const own = stored.split("\n").flatMap((entry) => {
    const [commit = "", ref = ""] = entry.split(" ");
    return input.refs.has(ref) ? [{ commit, ref }] : [];
  });
  const refs = own.flatMap(({ commit, ref }) => (there.has(commit) ? [] : [ref]));
  if (refs.length === 0) return { refs: own, bytes: 0 };
  yield* git(input.root, ["bundle", "create", input.bundle, "--stdin"], {
    stdin: `${[...refs, ...known.map((commit) => `^${commit}`)].join("\n")}\n`,
  });
  return { refs: own, bytes: Number((yield* fileSystem.stat(input.bundle)).size) };
});

export const unpackStates = Effect.fn("chatMove.unpackStates")(function* (input: {
  readonly root: string;
  readonly bundle: string | null;
  readonly refs: ReadonlyArray<{ readonly ref: string; readonly commit: string }>;
}) {
  if (input.bundle !== null) {
    yield* git(input.root, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      input.bundle,
      ...STATE_REFS.map((prefix) => `+${prefix}/*:${prefix}/*`),
    ]);
  }
  const wanted = input.refs.filter(
    ({ ref, commit }) =>
      STATE_REFS.some((prefix) => ref.startsWith(`${prefix}/`)) &&
      !/\s/u.test(ref) &&
      /^[0-9a-f]{40,64}$/u.test(commit),
  );
  if (wanted.length === 0) return;
  yield* git(input.root, ["update-ref", "--stdin"], {
    stdin: wanted.map(({ ref, commit }) => `update ${ref} ${commit}\n`).join(""),
  });
});

/** Makes the project in an empty folder, at the commit that the chat's work stands on. */
export const createRepository = Effect.fn("chatMove.createRepository")(function* (input: {
  readonly folder: string;
  readonly bundle: string;
  readonly moveId: string;
  readonly branch: string | null;
  readonly tip: string;
  readonly remoteUrl: string | null;
}) {
  const branch = input.branch ?? "main";
  yield* git(input.folder, ["init", "--quiet", `--initial-branch=${branch}`]);
  if (input.remoteUrl !== null) {
    yield* git(input.folder, ["remote", "add", "--", "origin", input.remoteUrl]);
  }
  const held = `refs/t3code/handoff/${input.moveId}/snapshot`;
  yield* git(input.folder, ["fetch", "--quiet", "--no-tags", input.bundle, `+${held}:${held}`]);
  yield* git(input.folder, ["update-ref", `refs/heads/${branch}`, input.tip]);
  yield* git(input.folder, ["update-ref", "-d", held]);
  yield* git(input.folder, ["read-tree", "-m", "-u", "HEAD"]);
  return { tip: input.tip, tree: yield* line(input.folder, ["rev-parse", "HEAD^{tree}"]) };
});

export const removeWorktree = (repository: string, worktree: string) =>
  git(repository, ["worktree", "remove", "--force", worktree], { allowNonZeroExit: true }).pipe(
    Effect.ignore,
  );
