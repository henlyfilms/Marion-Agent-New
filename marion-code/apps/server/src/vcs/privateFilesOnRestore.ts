import * as NodeBuffer from "node:buffer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isPrivateFile } from "../servers/move/privateFiles.ts";
import * as VcsProcess from "./VcsProcess.ts";

export interface GitEntry {
  /** Relative to the top of the work tree. */
  readonly name: string;
  /** Leaves this path, and all below it, out of a command that reads pathspecs. */
  readonly excludePathspec: string;
  /** Leaves this path out of `git clean`. */
  readonly ignorePattern: string;
}

const escapePattern = (text: string) => text.replace(/[\\*?[\]! ]/gu, "\\$&");

// A name that is not UTF-8 cannot go back to Git as text, so `?` stands for each of its odd bytes.
const entryOf = (bytes: Buffer): GitEntry => {
  const name = bytes.toString("utf8").replace(/\/$/u, "");
  const isText = NodeBuffer.isUtf8(bytes);
  const pattern = isText
    ? escapePattern(name)
    : escapePattern(bytes.toString("latin1").replace(/\/$/u, "")).replace(/[\x80-\xff]/gu, "?");
  // Where all below a name is private, one pattern serves every place with that name.
  const index = name.split("/").findIndex((part) => isPrivateFile(`${part}/file`));
  return {
    name,
    excludePathspec: isText ? `:(top,exclude,literal)${name}` : `:(top,exclude,glob)${pattern}`,
    ignorePattern: index === -1 ? `/${pattern}` : pattern.split("/")[index]!,
  };
};

/** The NUL-separated paths that a Git command prints, with no limit on how much it prints. */
export const listGitEntries = Effect.fn("GitVcsDriver.listGitEntries")(function* (input: {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly keep: (name: string) => boolean;
}) {
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const entries: Array<GitEntry> = [];
  let partial: Array<Uint8Array> = [];
  yield* vcsProcess.run({
    operation: input.operation,
    command: "git",
    cwd: input.cwd,
    args: input.args,
    maxOutputBytes: 1,
    outputMode: "truncate",
    onStdoutChunk: (chunk) => {
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(0, start);
        partial.push(Buffer.from(chunk.subarray(start, end === -1 ? undefined : end)));
        if (end === -1) return;
        const bytes = Buffer.concat(partial);
        partial = [];
        if (bytes.length > 0 && input.keep(bytes.toString("utf8"))) entries.push(entryOf(bytes));
        start = end + 1;
      }
    },
  });
  return entries;
});

/**
 * The paths that `git restore --source commit` must leave alone, so that no private file in the
 * folder changes or disappears. A private file that is not in the folder can still come back.
 */
export const privatePathsToKeep = Effect.fn("GitVcsDriver.privatePathsToKeep")(function* (input: {
  readonly operation: string;
  readonly cwd: string;
  readonly commit: string;
  readonly scope: ReadonlyArray<string>;
  readonly gitOptions: ReadonlyArray<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const { operation, cwd, commit, scope, gitOptions } = input;
  const list = (args: ReadonlyArray<string>, keep: (name: string) => boolean) =>
    listGitEntries({ operation, cwd, args: [...gitOptions, ...args, "--", ...scope], keep });

  const tracked = yield* list(
    ["ls-files", "--cached", `--with-tree=${commit}`, "--full-name", "-z"],
    isPrivateFile,
  );
  // Files of the checkpoint that are not there now can land on a private file, or on a folder with one.
  const missing = yield* list(
    ["diff-index", "--name-only", "--no-renames", "--diff-filter=D", "-z", commit],
    () => true,
  );
  if (tracked.length === 0 && missing.length === 0) return [];
  const top = (yield* vcsProcess.run({
    operation,
    command: "git",
    cwd,
    args: ["rev-parse", "--show-toplevel"],
  })).stdout.replace(/\r?\n$/u, "");

  const kindOf = Effect.fnUntraced(function* (name: string) {
    const file = path.join(top, name);
    const isLink = yield* fileSystem.readLink(file).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink) return "file" as const;
    return yield* fileSystem.stat(file).pipe(
      Effect.map((info) => (info.type === "Directory" ? ("folder" as const) : ("file" as const))),
      Effect.catch((error) =>
        error.reason._tag === "NotFound" || error.reason._tag === "BadResource"
          ? Effect.succeed(null)
          : Effect.succeed("file" as const),
      ),
    );
  });
  const holdsPrivateFile = (name: string) =>
    fileSystem.readDirectory(path.join(top, name), { recursive: true }).pipe(
      Effect.map((files) => files.some((file) => isPrivateFile(`${name}/${file}`))),
      Effect.orElseSucceed(() => true),
    );

  const kept = new Map<string, GitEntry>();
  for (const entry of [...tracked, ...missing]) {
    if (entry.name.includes("\uFFFD")) {
      if (isPrivateFile(entry.name)) kept.set(entry.excludePathspec, entry);
      continue;
    }
    const segments = entry.name.split("/");
    for (let depth = 1; depth <= segments.length; depth++) {
      const name = segments.slice(0, depth).join("/");
      const whole = depth === segments.length;
      const isPrivate = isPrivateFile(name);
      if (!isPrivate && !whole) continue;
      const kind = yield* kindOf(name);
      if (kind === null) break;
      if (kind === "file" ? isPrivate : whole && (yield* holdsPrivateFile(name))) {
        const found = whole ? entry : entryOf(Buffer.from(name));
        kept.set(found.excludePathspec, found);
        break;
      }
    }
  }
  return [...kept.values()];
});
