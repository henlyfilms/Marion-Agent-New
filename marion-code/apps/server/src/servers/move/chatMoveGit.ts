import type { ChatMoveLeft } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { leftBehindEntries, rawDiffArgs } from "../../vcs/leftBehindEntries.ts";
import { CHECKPOINT_REFS_PREFIX } from "../../vcs/VcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { gitStoreArrives, isAgentSetting, makesGitStore, stayInside } from "./chatMoveGuard.ts";
import { isPrivateFile, isRebuiltFile, PRIVATE_REASON } from "./privateFiles.ts";

/** Room for the whole history of a project, for a computer that has no copy of it yet. */
export const MAX_GIT_BYTES = 1024 * 1024 * 1024;
export const MAX_STATES_BYTES = 200 * 1024 * 1024;
/** A project with a long history can need minutes for one step on a slow disk. */
export const STEP_TIMEOUT_MS = 30 * 60_000;
const MAX_LISTED_BRANCHES = 20;
const MAX_KNOWN_COMMITS = 400;
const STATE_REFS = [CHECKPOINT_REFS_PREFIX, "refs/t3/checkpoints"];
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false"];

const git = Effect.fn("chatMove.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  {
    env,
    ...options
  }: {
    readonly stdin?: string;
    readonly allowNonZeroExit?: boolean;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
) {
  const processes = yield* VcsProcess.VcsProcess;
  return yield* processes.run({
    operation: "chatMove.git",
    command: "git",
    cwd,
    args: [...NO_HOOKS, ...args],
    timeoutMs: STEP_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024 * 1024,
    env: { GIT_LFS_SKIP_SMUDGE: "1", ...env },
    ...options,
  });
});

const line = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args, { allowNonZeroExit: true }).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
  );

/** An address without the name and key that some people keep in it. */
export const withoutCredentials = (url: string) =>
  url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]*)@/iu, (_whole, scheme: string, login: string) =>
    /^https?:/iu.test(scheme) ? scheme : `${scheme}${login.split(":")[0]}@`,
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

const names = (list: string) => list.split("\0").filter((name) => name !== "");

/** Work on other branches that no other copy of the project has, as far as this computer knows. */
const ownBranches = Effect.fn("chatMove.ownBranches")(function* (root: string) {
  const other = (yield* line(root, [
    "for-each-ref",
    "--no-merged=HEAD",
    "--format=%(refname)",
    "refs/heads",
  ]))
    .split("\n")
    .filter((ref) => ref !== "");
  const own = yield* Effect.filter(
    other,
    (ref) =>
      line(root, ["rev-list", "-n", "1", ref, "--not", "HEAD", "--remotes"]).pipe(
        Effect.map((commit) => commit !== ""),
      ),
    { concurrency: 4 },
  );
  return own.map((ref) => ref.replace(/^refs\/heads\//u, ""));
});

/** What a Git project does not send, without the files that a project makes again. */
export const whatStays = Effect.fn("chatMove.whatStays")(function* (root: string) {
  const { topLevel } = yield* describeRepository(root);
  const list = (args: ReadonlyArray<string>) =>
    git(topLevel, args).pipe(Effect.map(({ stdout }) => names(stdout)));
  const others = ["ls-files", "-z", "--others", "--exclude-standard"];
  const changed = ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d"];
  const [untracked, ignored, inWork, staged, large, branches, stashes] = yield* Effect.all([
    list(others),
    list([...others, "--ignored", "--directory"]),
    list([...changed, "HEAD"]),
    list([...changed, "--cached", "HEAD"]),
    list(["ls-files", "-z", "--", ":(attr:filter=lfs)"]),
    ownBranches(topLevel),
    line(topLevel, ["stash", "list", "--format=%gd"]),
  ]);
  const secret = new Set([...untracked, ...inWork, ...staged].filter(isPrivateFile));
  const stashed = stashes === "" ? 0 : stashes.split("\n").length;
  const more = branches.length - MAX_LISTED_BRANCHES;
  const onlyHere = "This work is only in the project on this computer.";
  return [
    ...[...secret].map((what): ChatMoveLeft => ({ what, why: PRIVATE_REASON })),
    ...ignored
      .filter((file) => !isRebuiltFile(file) && !secret.has(file))
      .map((what): ChatMoveLeft => ({
        what,
        why: isPrivateFile(what) ? PRIVATE_REASON : "Git ignores it.",
      })),
    ...branches
      .slice(0, MAX_LISTED_BRANCHES)
      .map((branch): ChatMoveLeft => ({ what: `The branch “${branch}”`, why: onlyHere })),
    ...(more > 0 ? [{ what: `${more} more branches`, why: onlyHere }] : []),
    ...(stashed > 0 ? [{ what: `Changes that were set aside (${stashed})`, why: onlyHere }] : []),
    ...(large.length > 0
      ? [
          {
            what: "Large files kept with Git LFS",
            why: "They are downloaded again on the other computer.",
          },
        ]
      : []),
  ];
});

/** The files that hold uncommitted work after the project was put in place. */
export const uncommittedFiles = (root: string, tip: string, snapshot: string) =>
  git(root, ["diff-tree", "-r", "-z", "--name-only", "--diff-filter=d", tip, snapshot]).pipe(
    Effect.map(({ stdout }) => names(stdout)),
  );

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

const CHECKPOINT_SUBJECT = "t3 checkpoint ";
const readLog = ["-c", "log.showRoot=true", "log", "--no-show-signature"];
const heldState = (moveId: string, index: number) =>
  `refs/t3code/handoff/${moveId}/state-${index + 1}`;

/** A saved state without the keys and passwords that it holds and its commit does not. */
const cleanState = Effect.fn("chatMove.cleanState")(function* (input: {
  readonly root: string;
  readonly commit: string;
  readonly parents: ReadonlyArray<string>;
  readonly changedParents: boolean;
  readonly base: string;
  readonly indexFile: string;
}) {
  const { root, commit } = input;
  const run = (args: ReadonlyArray<string>, stdin?: string) =>
    git(root, args, {
      env: { GIT_INDEX_FILE: input.indexFile },
      ...(stdin === undefined ? {} : { stdin }),
    }).pipe(Effect.map(({ stdout }) => stdout));
  const changes = yield* run(rawDiffArgs(input.base, commit));
  const { files, indexInfo } = leftBehindEntries(changes, isPrivateFile);
  if (files.length === 0 && !input.changedParents) return { commit, files };
  yield* run(["read-tree", commit]);
  if (files.length > 0) yield* run(["update-index", "-z", "--index-info"], indexInfo);
  const tree = (yield* run(["write-tree"])).trim();
  const [author = "", committer = "", ...message] = (yield* run([
    ...readLog,
    "-1",
    "--date=raw",
    "--format=%ad%n%cd%n%B",
    commit,
  ])).split("\n");
  const written = yield* git(
    root,
    ["commit-tree", tree, ...input.parents.flatMap((parent) => ["-p", parent]), "-F", "-"],
    {
      stdin: `${message.join("\n").trimEnd()}\n`,
      env: {
        GIT_AUTHOR_NAME: "Marion Code",
        GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
        GIT_AUTHOR_DATE: author,
        GIT_COMMITTER_NAME: "Marion Code",
        GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
        GIT_COMMITTER_DATE: committer,
      },
    },
  );
  return { commit: written.stdout.trim(), files };
});

/** Commits in this range that bring in a file with keys or passwords; null when nobody can tell. */
const commitsWithSecrets = (root: string, range: string) =>
  git(
    root,
    [
      ...readLog,
      "--format=%x01%H",
      "-z",
      "-c",
      "--name-only",
      "--no-renames",
      "--diff-filter=d",
      "--invert-grep",
      `--grep=^${CHECKPOINT_SUBJECT}`,
      "--stdin",
    ],
    { stdin: range },
  ).pipe(
    Effect.map(
      ({ stdout }) =>
        new Set(
          stdout.split("\u0001").flatMap((entry) => {
            const [commit = "", ...files] = entry.split("\0").map((part) => part.trim());
            return files.some((file) => file !== "" && isPrivateFile(file)) ? [commit] : [];
          }),
        ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("chat-move.history-unread", { cause }).pipe(Effect.as(null)),
    ),
  );

/**
 * The saved states that a rewind of the chat goes back to. Keys and passwords are taken out, and a
 * state that stands on a commit with such a file outside the branch of the chat stays here.
 */
export const packStates = Effect.fn("chatMove.packStates")(function* (input: {
  readonly root: string;
  readonly moveId: string;
  readonly refs: ReadonlySet<string>;
  readonly known: ReadonlyArray<string>;
  readonly bundle: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const { root } = input;
  const nothing = { refs: [], bytes: 0, cleaned: [] as ReadonlyArray<string>, dropped: 0 };
  if (input.refs.size === 0) return nothing;
  const stored = yield* git(root, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...STATE_REFS,
  ]);
  const own = stored.stdout.split("\n").flatMap((entry) => {
    const [commit = "", ref = ""] = entry.split(" ");
    return input.refs.has(ref) ? [{ commit, ref }] : [];
  });
  if (own.length === 0) return nothing;
  const known = yield* Effect.filter(input.known, (commit) => hasCommit(root, commit), {
    concurrency: 4,
  });
  const without = known.map((commit) => `^${commit}\n`).join("");
  const range = `${[...new Set(own.map(({ commit }) => commit))].join("\n")}\n${without}`;
  const travels = (yield* git(
    root,
    [...readLog, "--topo-order", "--reverse", "--format=%H%x09%P%x09%s", "--stdin"],
    { stdin: range },
  )).stdout;
  const secrets = yield* commitsWithSecrets(root, range);
  const noTree = (yield* git(root, ["mktree"], { stdin: "" })).stdout.trim();
  const indexFile = `${input.bundle}.index`;
  const cleaned = new Set<string>();
  const sent = new Map<string, string | null>();
  for (const entry of travels.split("\n")) {
    if (entry === "") continue;
    const [commit = "", parentList = "", ...subject] = entry.split("\t");
    const before = parentList.split(" ").filter((parent) => parent !== "");
    const parents = before.map((parent) => (sent.has(parent) ? sent.get(parent)! : parent));
    if (parents.some((parent) => parent === null)) {
      sent.set(commit, null);
      continue;
    }
    const base = before[0] ?? noTree;
    if (!subject.join("\t").startsWith(CHECKPOINT_SUBJECT)) {
      sent.set(commit, secrets === null || secrets.has(commit) ? null : commit);
      continue;
    }
    const state = yield* cleanState({
      root,
      commit,
      parents,
      changedParents: parents.some((parent, index) => parent !== before[index]),
      base,
      indexFile,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("chat-move.state-stays", { commit, cause }).pipe(Effect.as(null)),
      ),
    );
    sent.set(commit, state?.commit ?? null);
    for (const file of state?.files ?? []) cleaned.add(file);
  }
  yield* fileSystem.remove(indexFile, { force: true });
  const refs = own.flatMap(({ commit, ref }) => {
    const clean = sent.has(commit) ? sent.get(commit)! : commit;
    return clean === null ? [] : [{ ref, commit: clean }];
  });
  const result = { refs, cleaned: [...cleaned], dropped: input.refs.size - refs.length };
  const commits = [...new Set(refs.map(({ commit }) => commit))];
  if (commits.length === 0) return { ...result, bytes: 0 };
  const news = yield* git(root, ["rev-list", "-n", "1", "--stdin"], {
    stdin: `${commits.join("\n")}\n${without}`,
  });
  if (news.stdout.trim() === "") return { ...result, bytes: 0 };
  const held = commits.map((commit, index) => ({ ref: heldState(input.moveId, index), commit }));
  yield* git(root, ["update-ref", "--stdin"], {
    stdin: held.map(({ ref, commit }) => `update ${ref} ${commit}\n`).join(""),
  });
  yield* git(root, ["bundle", "create", input.bundle, "--stdin"], {
    stdin: `${held.map(({ ref }) => `${ref}\n`).join("")}${without}`,
  }).pipe(
    Effect.ensuring(
      git(root, ["update-ref", "--stdin"], {
        stdin: held.map(({ ref }) => `delete ${ref}\n`).join(""),
      }).pipe(Effect.ignore),
    ),
  );
  return { ...result, bytes: Number((yield* fileSystem.stat(input.bundle)).size) };
});

/** True when both states are the same without the keys and passwords that never travel. */
const sameButPrivate = Effect.fnUntraced(function* (root: string, here: string, came: string) {
  const changes = yield* git(root, ["diff-tree", "-r", "-z", "--name-only", here, came]);
  return names(changes.stdout).every(isPrivateFile);
});

export const unpackStates = Effect.fn("chatMove.unpackStates")(function* (input: {
  readonly root: string;
  readonly moveId: string;
  readonly bundle: string | null;
  readonly refs: ReadonlyArray<{ readonly ref: string; readonly commit: string }>;
}) {
  const { root } = input;
  const held = `refs/t3code/handoff/${input.moveId}/state-`;
  if (input.bundle !== null) {
    yield* git(root, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      input.bundle,
      `+${held}*:${held}*`,
    ]);
  }
  const wanted = input.refs.filter(
    ({ ref }) => STATE_REFS.some((prefix) => ref.startsWith(`${prefix}/`)) && !/\s/u.test(ref),
  );
  const stored = yield* git(root, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...STATE_REFS,
  ]);
  const here = new Map(
    stored.stdout.split("\n").map((entry) => {
      const [commit = "", ref = ""] = entry.split(" ");
      return [ref, commit] as const;
    }),
  );
  const changes = yield* Effect.filter(
    wanted,
    ({ ref, commit }) => {
      const old = here.get(ref);
      if (old === undefined) return Effect.succeed(true);
      return old === commit
        ? Effect.succeed(false)
        : sameButPrivate(root, old, commit).pipe(Effect.map((same) => !same));
    },
    { concurrency: 4 },
  );
  if (changes.length > 0) {
    yield* git(root, ["update-ref", "--stdin"], {
      stdin: changes.map(({ ref, commit }) => `update ${ref} ${commit}\n`).join(""),
    });
  }
  const left = yield* line(root, ["for-each-ref", "--format=%(refname)", `${held}*`]);
  if (left === "") return;
  yield* git(root, ["update-ref", "--stdin"], {
    stdin: left
      .split("\n")
      .map((ref) => `delete ${ref}\n`)
      .join(""),
  });
});

/** An address on another computer. Git can also take one that names a program to run. */
const isRemoteAddress = (url: string) =>
  /^(?:https?|ssh|git):\/\/[^\s-]/iu.test(url) || /^[^\s/:-][^\s/:]*:[^\s:]/u.test(url);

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
  if (input.remoteUrl !== null && isRemoteAddress(input.remoteUrl)) {
    yield* git(input.folder, ["remote", "add", "--", "origin", input.remoteUrl]);
  }
  const held = `refs/t3code/handoff/${input.moveId}/snapshot`;
  yield* git(input.folder, ["fetch", "--quiet", "--no-tags", input.bundle, `+${held}:${held}`]);
  yield* git(input.folder, ["update-ref", `refs/heads/${branch}`, input.tip]);
  yield* git(input.folder, ["update-ref", "-d", held]);
  yield* git(input.folder, ["read-tree", "-m", "-u", "HEAD"]);
  return { tip: input.tip, tree: yield* line(input.folder, ["rev-parse", "HEAD^{tree}"]) };
});

/** The files of the last commit of a project, or null when it has none. */
export const treeOf = (root: string) =>
  line(root, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]).pipe(
    Effect.map((tree) => (tree === "" ? null : tree)),
  );

/**
 * Settings of AI tools that differ from `base`, which this computer knows, go to `folder`. The
 * version of `base` comes back in their place, so nothing that arrived can run by itself. Refuses
 * a new or changed Git store among the files, because Git runs programs that its settings name.
 */
export const holdSettings = Effect.fn("chatMove.holdSettings")(function* (input: {
  readonly root: string;
  readonly base: string | null;
  readonly came: string;
  readonly folder: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { root } = input;
  const base =
    input.base !== null &&
    (yield* git(root, ["cat-file", "-e", `${input.base}^{tree}`], { allowNonZeroExit: true }))
      .exitCode === 0
      ? input.base
      : (yield* git(root, ["mktree"], { stdin: "" })).stdout.trim();
  const listed = yield* git(root, [
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-only",
    base,
    input.came,
  ]);
  const arrived = names(listed.stdout);
  if (yield* makesGitStore(root, arrived)) return yield* gitStoreArrives();
  const held = arrived.filter(isAgentSetting);
  const came: Array<string> = [];
  const literal = (files: ReadonlyArray<string>) => files.map((file) => `:(top,literal)${file}`);
  for (const file of held) {
    const target = path.join(root, file);
    const isThere = yield* fileSystem.readLink(target).pipe(
      Effect.as(true),
      Effect.catch(() => fileSystem.exists(target)),
    );
    if (!isThere) continue;
    yield* stayInside(root, path.dirname(target));
    const kept = path.join(input.folder, file);
    yield* fileSystem.makeDirectory(path.dirname(kept), { recursive: true });
    yield* fileSystem
      .rename(target, kept)
      .pipe(
        Effect.catch(() =>
          fileSystem.copyFile(target, kept).pipe(Effect.andThen(fileSystem.remove(target))),
        ),
      );
    came.push(file);
  }
  const giveBack = Effect.forEach(
    held,
    (file) => {
      const target = path.join(root, file);
      return fileSystem
        .remove(target, { force: true })
        .pipe(
          Effect.andThen(
            came.includes(file)
              ? fileSystem
                  .makeDirectory(path.dirname(target), { recursive: true })
                  .pipe(Effect.andThen(fileSystem.copyFile(path.join(input.folder, file), target)))
              : Effect.void,
          ),
          Effect.ignore,
        );
    },
    { discard: true },
  );
  yield* Effect.gen(function* () {
    if (held.length === 0) return;
    const mine = names(
      (yield* git(root, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", base])).stdout,
    );
    const known = new Set(mine);
    const back = held.filter((file) => known.has(file));
    if (back.length === 0) return;
    yield* git(root, ["restore", `--source=${base}`, "--worktree", "--", ...literal(back)]);
  }).pipe(Effect.onError(() => giveBack));
  return { held, giveBack };
});

export const removeWorktree = (repository: string, worktree: string) =>
  git(repository, ["worktree", "remove", "--force", worktree], { allowNonZeroExit: true }).pipe(
    Effect.ignore,
  );
