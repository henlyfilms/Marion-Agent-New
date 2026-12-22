import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Glob from "effect/Glob";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { changedLinesPatch } from "./fileDiff.ts";
import { posixPattern } from "./searchPattern.ts";
import { searchFiles, type SearchProcess } from "./searchProcess.ts";
import { ToolFailure, type PreparedTool } from "./toolTypes.ts";
import { resolveWorkspacePath, type WorkspaceAccess } from "./workspace.ts";

const BYTE_ORDER_MARK = "\uFEFF";
const LARGEST_READ_BYTES = 20_000_000;
const LARGEST_SEARCH_BYTES = 2_000_000;
const DEFAULT_READ_LINES = 2_000;
const MOST_LISTED_FILES = 500;
const MOST_MATCHES = 200;
const LONGEST_MATCH_LINE = 300;
const FILES_IN_ONE_SEARCH = 200;
const LONGEST_GLOB = 200;
const MOST_GLOB_GROUPS = 8;
const SKIPPED_FOLDERS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".next",
  ".turbo",
  ".venv",
  "__pycache__",
  "node_modules",
]);

export type FileToolEnv = FileSystem.FileSystem | Path.Path;

const failWith = (detail: string) => new ToolFailure({ detail });

const checkedPath = (access: WorkspaceAccess, requested: string, intent: "read" | "write") =>
  resolveWorkspacePath(access, requested, intent).pipe(
    Effect.mapError((error) => failWith(error.message)),
  );

const fileKind = Effect.fn("OllamaFiles.fileKind")(function* (path: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.stat(path).pipe(Effect.option);
  return Option.match(info, {
    onNone: () => ({ type: "missing" as const, size: 0 }),
    onSome: (value) => ({ type: value.type, size: Number(value.size) }),
  });
});

const readTextBytes = Effect.fn("OllamaFiles.readTextBytes")(function* (
  path: string,
  requested: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const kind = yield* fileKind(path);
  if (kind.type === "missing") return yield* failWith(`The file ${requested} does not exist.`);
  if (kind.type === "Directory") {
    return yield* failWith(`${requested} is a folder. Use list_files to see its files.`);
  }
  if (kind.type !== "File") return yield* failWith(`${requested} is not a normal file.`);
  if (kind.size > LARGEST_READ_BYTES) {
    return yield* failWith(
      `The file ${requested} has ${kind.size} bytes. That is too large. Use run_command to read a part of it.`,
    );
  }
  const bytes = yield* fileSystem
    .readFile(path)
    .pipe(Effect.mapError((cause) => failWith(`Cannot read ${requested}: ${cause.message}`)));
  if (bytes.subarray(0, 8_000).includes(0)) {
    return yield* failWith(`The file ${requested} is not a text file.`);
  }
  return bytes;
});

const readTextFile = (path: string, requested: string) =>
  Effect.map(readTextBytes(path, requested), (bytes) => new TextDecoder().decode(bytes));

const readEditableFile = Effect.fn("OllamaFiles.readEditableFile")(function* (
  path: string,
  requested: string,
) {
  const bytes = yield* readTextBytes(path, requested);
  return yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () =>
      failWith(
        `The file ${requested} is not UTF-8 text. An edit here would damage its characters, so it was not changed. Use run_command with a program that keeps the encoding of the file.`,
      ),
  });
});

export interface ReadFileInput {
  readonly path: string;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export const prepareReadFile = Effect.fn("OllamaFiles.prepareReadFile")(function* (
  access: WorkspaceAccess,
  input: ReadFileInput,
  outputCharacters: number,
): Effect.fn.Return<PreparedTool<FileToolEnv>, ToolFailure, FileToolEnv> {
  const path = yield* checkedPath(access, input.path, "read");
  const first = Math.max(1, Math.floor(input.offset ?? 1));
  const most = Math.max(1, Math.floor(input.limit ?? DEFAULT_READ_LINES));
  return {
    view: { title: `Read ${input.path}`, kind: "read", rawInput: { path }, path },
    asksPermission: false,
    run: Effect.fn("OllamaFiles.readFile")(function* () {
      const text = yield* readTextFile(path, input.path);
      if (text.length === 0) {
        return { text: "[The file is empty.]", failed: false, rawOutput: { content: "" } };
      }
      const lines = text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      if (first > lines.length) {
        return yield* failWith(`The file ${input.path} has only ${lines.length} lines.`);
      }
      const selected: Array<string> = [];
      let characters = 0;
      let cutLine = false;
      for (const line of lines.slice(first - 1, first - 1 + most)) {
        if (characters + line.length > outputCharacters) {
          if (selected.length === 0) {
            selected.push(line.slice(0, outputCharacters));
            cutLine = true;
          }
          break;
        }
        characters += line.length + 1;
        selected.push(line);
      }
      const last = first + selected.length - 1;
      const notes: Array<string> = [];
      if (cutLine) notes.push(`Line ${first} is too long. Only its first part is here.`);
      if (first > 1 || last < lines.length) {
        notes.push(`This is line ${first} to ${last} of ${lines.length}.`);
      }
      if (last < lines.length) notes.push(`Use offset ${last + 1} to read more.`);
      const content = selected.join("\n");
      return {
        text: notes.length === 0 ? content : `${content}\n[${notes.join(" ")}]`,
        failed: false,
        rawOutput: { content },
      };
    }),
  };
});

const prepareChange = (
  access: WorkspaceAccess,
  input: {
    readonly requested: string;
    readonly path: string;
    readonly before: string | undefined;
    readonly after: string;
    readonly title: string;
    readonly done: string;
  },
): PreparedTool<FileToolEnv> => ({
  view: {
    title: input.title,
    kind: "edit",
    rawInput: { path: input.path },
    path: input.path,
    change: {
      operation: input.before === undefined ? "add" : "modify",
      path: input.path,
      patch: changedLinesPatch(input.before ?? "", input.after),
    },
  },
  asksPermission: true,
  run: Effect.fn("OllamaFiles.writeChange")(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const path = yield* checkedPath(access, input.requested, "write");
    if (path !== input.path) {
      return yield* failWith(`The path ${input.requested} changed. The file was not written.`);
    }
    const kind = yield* fileKind(path);
    const current =
      kind.type === "missing" ? undefined : yield* readEditableFile(path, input.requested);
    if (current !== input.before) {
      return yield* failWith(
        `The file ${input.requested} changed before the edit. Read it again, then make the edit.`,
      );
    }
    const write = (cause: { readonly message: string }) =>
      failWith(`Cannot write ${input.requested}: ${cause.message}`);
    if (current === undefined) {
      yield* fileSystem
        .makeDirectory(pathService.dirname(path), { recursive: true })
        .pipe(Effect.mapError(write));
    }
    yield* fileSystem.writeFileString(path, input.after).pipe(Effect.mapError(write));
    return { text: input.done, failed: false };
  }),
});

export interface WriteFileInput {
  readonly path: string;
  readonly content: string;
}

const hasOnlyWindowsLines = (text: string): boolean =>
  text.includes("\r\n") && !/(?<!\r)\n/.test(text);

export const prepareWriteFile = Effect.fn("OllamaFiles.prepareWriteFile")(function* (
  access: WorkspaceAccess,
  input: WriteFileInput,
): Effect.fn.Return<PreparedTool<FileToolEnv>, ToolFailure, FileToolEnv> {
  const path = yield* checkedPath(access, input.path, "write");
  const kind = yield* fileKind(path);
  const before = kind.type === "missing" ? undefined : yield* readEditableFile(path, input.path);
  const content =
    before !== undefined && hasOnlyWindowsLines(before) && !input.content.includes("\r\n")
      ? input.content.replaceAll("\n", "\r\n")
      : input.content;
  const after =
    before?.startsWith(BYTE_ORDER_MARK) && !content.startsWith(BYTE_ORDER_MARK)
      ? `${BYTE_ORDER_MARK}${content}`
      : content;
  if (before === after) {
    return yield* failWith(`The file ${input.path} already has this content.`);
  }
  return prepareChange(access, {
    requested: input.path,
    path,
    before,
    after,
    title: `${before === undefined ? "Create" : "Write"} ${input.path}`,
    done: `The file ${input.path} is written.`,
  });
});

export interface EditFileInput {
  readonly path: string;
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll: boolean;
}

const lineEndingAt = (text: string, offset: number): string => {
  const next = text.indexOf("\n", offset);
  const end = next === -1 ? text.lastIndexOf("\n") : next;
  return end > 0 && text[end - 1] === "\r" ? "\r\n" : "\n";
};

const withLineEndings = (input: EditFileInput, match: string, nearby: string): string => {
  if (input.oldText.includes("\r\n") || input.newText.includes("\r\n")) return input.newText;
  const endings = match.match(/\r?\n/g) ?? [nearby];
  let line = 0;
  return input.newText.replace(
    /\n/g,
    () => endings[Math.min(line++, endings.length - 1)] ?? nearby,
  );
};

interface TextPlace {
  readonly start: number;
  readonly end: number;
}

const findText = (text: string, wanted: string): ReadonlyArray<TextPlace> => {
  const anyEnding = !wanted.includes("\r\n");
  const searched = anyEnding ? text.replaceAll("\r\n", "\n") : text;
  const places: Array<TextPlace> = [];
  let carriageReturns = 0;
  let nextReturn = anyEnding ? text.indexOf("\r\n") : -1;
  const originalOffset = (offset: number): number => {
    while (nextReturn !== -1 && nextReturn - carriageReturns < offset) {
      carriageReturns += 1;
      nextReturn = text.indexOf("\r\n", nextReturn + 2);
    }
    return offset + carriageReturns;
  };
  for (
    let found = searched.indexOf(wanted);
    found !== -1;
    found = searched.indexOf(wanted, found + wanted.length)
  ) {
    const start = originalOffset(found);
    places.push({ start, end: originalOffset(found + wanted.length) });
  }
  return places;
};

const replacePlaces = (
  text: string,
  places: ReadonlyArray<TextPlace>,
  replacement: (match: string, offset: number) => string,
): string => {
  const parts: Array<string> = [];
  let end = 0;
  for (const place of places) {
    parts.push(
      text.slice(end, place.start),
      replacement(text.slice(place.start, place.end), place.start),
    );
    end = place.end;
  }
  return parts.join("") + text.slice(end);
};

export const prepareEditFile = Effect.fn("OllamaFiles.prepareEditFile")(function* (
  access: WorkspaceAccess,
  input: EditFileInput,
): Effect.fn.Return<PreparedTool<FileToolEnv>, ToolFailure, FileToolEnv> {
  if (input.oldText.length === 0) {
    return yield* failWith("old_text is empty. Use write_file to create a file.");
  }
  if (input.oldText === input.newText) {
    return yield* failWith("old_text and new_text are the same. There is nothing to change.");
  }
  const path = yield* checkedPath(access, input.path, "write");
  const before = yield* readEditableFile(path, input.path);
  const places = findText(before, input.oldText);
  const matches = places.length;
  if (matches === 0) {
    return yield* failWith(
      `old_text is not in ${input.path}. Read the file again and copy the text exactly, with its spaces.`,
    );
  }
  if (matches > 1 && !input.replaceAll) {
    return yield* failWith(
      `old_text is ${matches} times in ${input.path}. Add more lines around it, or set replace_all to true.`,
    );
  }
  return prepareChange(access, {
    requested: input.path,
    path,
    before,
    after: replacePlaces(before, places, (match, offset) =>
      withLineEndings(input, match, lineEndingAt(before, offset)),
    ),
    title: `Edit ${input.path}`,
    done: `The file ${input.path} is changed in ${matches} ${matches === 1 ? "place" : "places"}.`,
  });
});

interface WalkedFile {
  readonly path: string;
  readonly relative: string;
}

const walkFiles = Effect.fn("OllamaFiles.walkFiles")(function* <E, R>(
  root: string,
  visit: (file: WalkedFile) => Effect.Effect<boolean, E, R>,
): Effect.fn.Return<boolean, E, FileToolEnv | R> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folders: Array<WalkedFile> = [{ path: root, relative: "" }];
  while (folders.length > 0) {
    const folder = folders.shift()!;
    const entries = yield* fileSystem
      .readDirectoryEntries(folder.path)
      .pipe(Effect.orElseSucceed(() => []));
    for (const entry of [...entries].sort((left, right) => (left.name < right.name ? -1 : 1))) {
      const file = {
        path: path.join(folder.path, entry.name),
        relative: folder.relative === "" ? entry.name : `${folder.relative}/${entry.name}`,
      };
      if (entry.type === "Directory") {
        if (!SKIPPED_FOLDERS.has(entry.name)) folders.push(file);
      } else if (entry.type === "File" && !(yield* visit(file))) {
        return false;
      }
    }
  }
  return true;
});

const fileFilter = Effect.fn("OllamaFiles.fileFilter")(function* (pattern: string | undefined) {
  const trimmed = pattern?.trim().replace(/^\.\//, "") ?? "";
  if (trimmed.length === 0) return () => true;
  if (trimmed.length > LONGEST_GLOB || (trimmed.match(/[*{(]+/g)?.length ?? 0) > MOST_GLOB_GROUPS) {
    return yield* failWith(`The glob pattern "${trimmed}" is too complex.`);
  }
  const glob = Glob.make(trimmed.includes("/") ? trimmed : `**/${trimmed}`, { dot: true });
  return (relative: string) => Glob.match(glob, relative);
});

export interface ListFilesInput {
  readonly path?: string | undefined;
  readonly pattern?: string | undefined;
}

export const prepareListFiles = Effect.fn("OllamaFiles.prepareListFiles")(function* (
  access: WorkspaceAccess,
  input: ListFilesInput,
): Effect.fn.Return<PreparedTool<FileToolEnv>, ToolFailure, FileToolEnv> {
  const requested = input.path?.trim() || ".";
  const path = yield* checkedPath(access, requested, "read");
  const matches = yield* fileFilter(input.pattern);
  return {
    view: {
      title: `List ${input.pattern ?? requested}`,
      kind: "search",
      rawInput: { path, pattern: input.pattern ?? "**/*" },
      path,
    },
    asksPermission: false,
    run: Effect.fn("OllamaFiles.listFiles")(function* () {
      const kind = yield* fileKind(path);
      if (kind.type !== "Directory") return yield* failWith(`${requested} is not a folder.`);
      const found: Array<string> = [];
      const complete = yield* walkFiles(path, (file) =>
        Effect.sync(() => {
          if (!matches(file.relative)) return true;
          if (found.length === MOST_LISTED_FILES) return false;
          found.push(file.relative);
          return true;
        }),
      );
      const listed = found.join("\n");
      const text =
        found.length === 0
          ? "[No file matches.]"
          : complete
            ? listed
            : `${listed}\n[Only the first ${MOST_LISTED_FILES} files are here. Use a more exact pattern or path.]`;
      return { text, failed: false, rawOutput: { content: text } };
    }),
  };
});

export interface SearchTextInput {
  readonly pattern: string;
  readonly path?: string | undefined;
  readonly include?: string | undefined;
  readonly ignoreCase: boolean;
}

export const prepareSearchText = Effect.fn("OllamaFiles.prepareSearchText")(function* (
  access: WorkspaceAccess,
  input: SearchTextInput,
  searchProcess: SearchProcess,
): Effect.fn.Return<
  PreparedTool<FileToolEnv | ChildProcessSpawner.ChildProcessSpawner>,
  ToolFailure,
  FileToolEnv
> {
  const requested = input.path?.trim() || ".";
  const path = yield* checkedPath(access, requested, "read");
  const expression = posixPattern(input.pattern);
  if (expression === undefined || input.pattern.length === 0) {
    return yield* failWith(
      `The pattern "${input.pattern}" cannot be used. Use a simple regular expression with no look-around, no back-reference and no named group.`,
    );
  }
  const matches = yield* fileFilter(input.include);
  return {
    view: {
      title: `Search ${input.pattern}`,
      kind: "search",
      rawInput: {
        pattern: input.pattern,
        path,
        ...(input.include === undefined ? {} : { glob: input.include }),
      },
      path,
    },
    asksPermission: false,
    run: Effect.fn("OllamaFiles.searchText")(function* () {
      const pathService = yield* Path.Path;
      const kind = yield* fileKind(path);
      if (kind.type === "missing") return yield* failWith(`${requested} does not exist.`);
      const found: Array<string> = [];
      let batch: Array<WalkedFile> = [];
      let tooLarge = 0;
      const searchBatch = Effect.fnUntraced(function* () {
        const files = batch;
        batch = [];
        if (files.length === 0) return true;
        const names = new Map(files.map((file) => [file.path, file.relative]));
        const lines = yield* searchFiles({
          ...searchProcess,
          expression,
          ignoreCase: input.ignoreCase,
          files: [...names.keys()],
          mostLines: MOST_MATCHES - found.length + 1,
        });
        for (const { path: file, line, text } of lines) {
          if (found.length === MOST_MATCHES) return false;
          const shown =
            text.length > LONGEST_MATCH_LINE ? `${text.slice(0, LONGEST_MATCH_LINE)}…` : text;
          found.push(`${names.get(file) ?? file}:${line}:${shown}`);
        }
        return true;
      });
      const searchFile = Effect.fnUntraced(function* (file: WalkedFile) {
        if (!matches(file.relative)) return true;
        const info = yield* fileKind(file.path);
        if (info.type !== "File") return true;
        if (info.size > LARGEST_SEARCH_BYTES) {
          tooLarge += 1;
          return true;
        }
        batch.push(file);
        return batch.length < FILES_IN_ONE_SEARCH || (yield* searchBatch());
      });
      const walked =
        kind.type === "Directory"
          ? yield* walkFiles(path, searchFile)
          : yield* searchFile({ path, relative: pathService.basename(path) });
      const complete = walked && (yield* searchBatch());
      const notes: Array<string> = [];
      if (found.length === 0) notes.push("No line matches.");
      if (!complete) notes.push(`Only the first ${MOST_MATCHES} matches are here.`);
      if (tooLarge > 0) notes.push(`${tooLarge} very large files were not searched.`);
      const listed = found.join("\n");
      const text = [
        ...(found.length === 0 ? [] : [listed]),
        ...notes.map((note) => `[${note}]`),
      ].join("\n");
      return { text, failed: false, rawOutput: { content: text } };
    }),
  };
});
