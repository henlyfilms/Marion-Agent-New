import type { ChatMoveLeft } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { isAgentSetting, isInGitStore, makesGitStore } from "./chatMoveGuard.ts";
import { ChatMoveError, type ChatMoveFolderFile } from "./chatMovePackage.ts";
import { hashFile } from "./fileHash.ts";
import type { FileJournal } from "./fileJournal.ts";
import { isPrivateFile, PRIVATE_REASON } from "./privateFiles.ts";

export const MAX_FOLDER_BYTES = 500 * 1024 * 1024;
export const MAX_FOLDER_FILES = 20_000;

const REBUILT_FOLDERS = new Set([
  ".cache",
  ".turbo",
  ".venv",
  "__pycache__",
  "node_modules",
  "venv",
]);
const SYSTEM_FILES = new Set([".DS_Store", "Thumbs.db"]);

const megabytes = (bytes: number) => Math.ceil(bytes / 1024 / 1024);

/** What a folder without Git sends, and what it keeps with the reason. */
export const scanFolder = Effect.fn("chatMove.scanFolder")(function* (root: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<{ readonly path: string; readonly executable: boolean }> = [];
  const left: Array<ChatMoveLeft> = [];
  let bytes = 0;
  const pending = [""];
  for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
    const names = (yield* fileSystem.readDirectory(path.join(root, folder))).toSorted();
    const isStore = ["HEAD", "objects", "refs"].every((name) => names.includes(name));
    if (folder !== "" && (isStore || names.includes(".git"))) {
      left.push({ what: folder, why: "It is a Git project of its own." });
      continue;
    }
    for (const name of names) {
      const relative = folder === "" ? name : `${folder}/${name}`;
      const full = path.join(root, relative);
      if (SYSTEM_FILES.has(name) || isInGitStore(name)) continue;
      if (isPrivateFile(relative)) {
        left.push({ what: relative, why: PRIVATE_REASON });
        continue;
      }
      const isLink = yield* fileSystem.readLink(full).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (isLink) {
        left.push({ what: relative, why: "It is a link to another place." });
        continue;
      }
      const info = yield* fileSystem.stat(full);
      if (info.type === "Directory") {
        if (REBUILT_FOLDERS.has(name)) {
          left.push({ what: relative, why: "It can be installed or built again there." });
        } else {
          pending.push(relative);
        }
        continue;
      }
      if (info.type !== "File") continue;
      bytes += Number(info.size);
      files.push({ path: relative, executable: (info.mode & 0o111) !== 0 });
      if (bytes > MAX_FOLDER_BYTES || files.length > MAX_FOLDER_FILES) {
        return yield* new ChatMoveError({
          reason: "refused",
          message: `The folder of this chat is too large to copy. A folder without Git can have up to ${megabytes(MAX_FOLDER_BYTES)} MB and ${MAX_FOLDER_FILES} files.`,
        });
      }
    }
  }
  return { files, left, bytes };
});

const tar = Effect.fn("chatMove.tar")(function* (cwd: string, args: ReadonlyArray<string>) {
  const processes = yield* VcsProcess.VcsProcess;
  yield* processes.run({
    operation: "chatMove.tar",
    command: "tar",
    cwd,
    args,
    timeoutMs: 600_000,
    env: { COPYFILE_DISABLE: "1" },
  });
});

export const packFolder = Effect.fn("chatMove.packFolder")(function* (input: {
  readonly root: string;
  readonly archive: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scanned = yield* scanFolder(input.root);
  const files = yield* Effect.forEach(
    scanned.files,
    (file) =>
      hashFile(path.join(input.root, file.path)).pipe(
        Effect.map(({ sha256 }): ChatMoveFolderFile => ({ ...file, sha256 })),
      ),
    { concurrency: 8 },
  );
  if (files.length === 0) return { files, left: scanned.left, archive: null };
  const list = `${input.archive}.list`;
  yield* fileSystem.writeFileString(list, files.map((file) => `./${file.path}\0`).join(""));
  yield* tar(input.root, ["-czf", input.archive, "--null", "-T", list]).pipe(
    Effect.ensuring(fileSystem.remove(list, { force: true }).pipe(Effect.ignore)),
  );
  return { files, left: scanned.left, archive: input.archive };
});

const isInside = (path: Path.Path, root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/**
 * Puts the files of a chat into `root`. A file that did not change on the other computer stays as
 * it is here, also when it was changed or deleted here. One that changed there comes in, and a
 * different one here goes to the safety folder first. A file that only exists here stays.
 */
export const unpackFolder = Effect.fn("chatMove.unpackFolder")(function* (input: {
  readonly root: string;
  readonly archive: string | null;
  readonly files: ReadonlyArray<ChatMoveFolderFile>;
  /** The files as both computers had them after the last move. */
  readonly shared: ReadonlyArray<ChatMoveFolderFile>;
  readonly workFolder: string;
  readonly journal: FileJournal;
  /** Where new settings of AI tools go instead of into `root`; null takes them in. */
  readonly holdIn: string | null;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(input.root, { recursive: true });
  const root = yield* fileSystem.realPath(input.root);
  const shared = new Map(input.shared.map((file) => [file.path, file.sha256]));
  const replaced: Array<string> = [];
  const held: Array<string> = [];
  if (
    input.files.some((file) => isInGitStore(file.path)) ||
    (yield* makesGitStore(
      root,
      input.files.map((file) => file.path),
    ))
  ) {
    return yield* new ChatMoveError({
      reason: "refused",
      message:
        "The files of this chat hold a part of a Git project, which could run commands here. The chat stays where it is.",
    });
  }
  const hashHere = (file: string) =>
    fileSystem
      .exists(file)
      .pipe(
        Effect.flatMap((there) =>
          there ? hashFile(file).pipe(Effect.map(({ sha256 }) => sha256)) : Effect.succeed(null),
        ),
      );
  if (input.archive !== null) {
    yield* fileSystem.makeDirectory(input.workFolder, { recursive: true });
    yield* tar(input.workFolder, ["-xzf", input.archive]);
  }
  for (const file of input.files) {
    const target = path.resolve(root, file.path);
    const source = path.resolve(input.workFolder, file.path);
    if (!isInside(path, root, target) || isPrivateFile(file.path)) {
      return yield* new ChatMoveError({
        reason: "failed",
        message: "The files of this chat name a place outside its folder.",
      });
    }
    const isLink = yield* fileSystem.readLink(source).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink || (yield* hashHere(source)) !== file.sha256) {
      return yield* new ChatMoveError({
        reason: "failed",
        message: `The file ${file.path} did not arrive as it was sent.`,
      });
    }
    const here = yield* hashHere(target);
    if (here === file.sha256 || shared.get(file.path) === file.sha256) continue;
    if (input.holdIn !== null && isAgentSetting(file.path)) {
      const kept = path.join(input.holdIn, file.path);
      yield* fileSystem.makeDirectory(path.dirname(kept), { recursive: true });
      yield* fileSystem.copyFile(source, kept);
      held.push(file.path);
      continue;
    }
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    const parent = yield* fileSystem.realPath(path.dirname(target));
    if (parent !== root && !isInside(path, root, parent)) {
      return yield* new ChatMoveError({
        reason: "failed",
        message: `The folder of ${file.path} is a link to another place on this computer.`,
      });
    }
    yield* input.journal.place(source, target, file.executable ? 0o755 : 0o644);
    if (here !== null && shared.get(file.path) !== here) replaced.push(file.path);
  }
  const arrived = new Set(input.files.map((file) => file.path));
  for (const [name, sha256] of shared) {
    if (arrived.has(name) || (input.holdIn !== null && isAgentSetting(name))) continue;
    const target = path.resolve(root, name);
    if (isInside(path, root, target) && (yield* hashHere(target)) === sha256) {
      yield* input.journal.remove(target);
    }
  }
  yield* fileSystem.remove(input.workFolder, { recursive: true, force: true }).pipe(Effect.ignore);
  return { replaced, held };
});
