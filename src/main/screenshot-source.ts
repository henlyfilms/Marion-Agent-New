import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { SCREENSHOT_LIMITS } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect, Schema } from "effect";
import { isProtectedHomePath } from "../backend/protected-home-paths";

const FOLDER_LOOKUP_TIMEOUT_MS = 3_000;
const READ_CONCURRENCY = 8;

const SCREENSHOT_EXTENSIONS: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".heic": "image/heic",
};

const SCREENSHOT_NAME = /^(?:screenshot|screen shot)\b/i;

export interface ScreenshotFolder {
  path: string;
  dedicated: boolean;
}

export interface ScreenshotFile {
  name: string;
  path: string;
  modifiedAt: number;
  size: number;
  mimeType: string;
}

interface ScreenshotListing {
  folder: ScreenshotFolder | null;
  files: ScreenshotFile[];
}

export interface ScreenshotContent {
  file: ScreenshotFile;
  bytes: Uint8Array;
}

class ScreenshotUnavailable extends Schema.TaggedError<ScreenshotUnavailable>()("ScreenshotUnavailable", {
  cause: Schema.Defect(),
}) {}

export interface ScreenshotSource {
  readonly listRecent: (limit: number) => Effect.Effect<ScreenshotListing>;
  readonly read: (name: string) => Effect.Effect<ScreenshotContent, ScreenshotUnavailable>;
}

function screenshotMimeType(name: string): string | null {
  return SCREENSHOT_EXTENSIONS[extname(name).toLowerCase()] ?? null;
}

export function isScreenshotName(name: string, dedicatedFolder: boolean): boolean {
  if (!name || name.startsWith(".") || name.length > SCREENSHOT_LIMITS.nameLength) return false;
  if (name !== basename(name) || name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  if (!screenshotMimeType(name)) return false;
  return dedicatedFolder || SCREENSHOT_NAME.test(name);
}

function clampScreenshotLimit(limit: number): number {
  if (!Number.isFinite(limit)) return SCREENSHOT_LIMITS.recent;
  return Math.min(SCREENSHOT_LIMITS.list, Math.max(1, Math.floor(limit)));
}

function expandHomePath(path: string, home: string): string {
  return path.replace(/^~(?=$|\/)/, home);
}

export function screenshotFolderFrom(saved: string, home: string): ScreenshotFolder {
  const desktop = join(home, "Desktop");
  const trimmed = saved.trim();
  if (!trimmed) return { path: desktop, dedicated: false };
  const path = resolve(expandHomePath(trimmed, home));
  if (isProtectedHomePath(path, home)) return { path: desktop, dedicated: false };
  return { path, dedicated: path !== desktop };
}

export function isInsideFolder(realFolder: string, realFile: string): boolean {
  return dirname(realFile) === realFolder && basename(realFile).length > 0;
}

function unavailable(): ScreenshotUnavailable {
  return new ScreenshotUnavailable({ cause: new Error(sourceText("error.attachment.screenshotUnavailable")) });
}

const readSavedLocation = Effect.callback<string>((resume, signal) => {
  execFile(
    "defaults",
    ["read", "com.apple.screencapture", "location"],
    { timeout: FOLDER_LOOKUP_TIMEOUT_MS, signal },
    (error, stdout) => resume(Effect.succeed(error ? "" : String(stdout))),
  );
});

const macScreenshotFolder: Effect.Effect<ScreenshotFolder> = Effect.map(readSavedLocation, (saved) =>
  screenshotFolderFrom(saved, homedir()),
);

const tryFs = <Value>(operation: () => Promise<Value>) =>
  Effect.tryPromise({ try: operation, catch: (cause) => new ScreenshotUnavailable({ cause }) });

const statCandidate = (folder: string, name: string, mimeType: string) =>
  tryFs(() => lstat(join(folder, name))).pipe(
    Effect.map((info): ScreenshotFile | null =>
      info.isFile() && info.size > 0 && info.size <= SCREENSHOT_LIMITS.fileBytes
        ? { name, path: join(folder, name), modifiedAt: Math.round(info.mtimeMs), size: info.size, mimeType }
        : null,
    ),
    Effect.orElseSucceed(() => null),
  );

export function createScreenshotSource(locateFolder: Effect.Effect<ScreenshotFolder>): ScreenshotSource {
  const realFolder = (folder: ScreenshotFolder) => tryFs(() => realpath(folder.path));

  const listRecent = Effect.fn("ScreenshotSource.listRecent")(function* (limit: number) {
    const folder = yield* locateFolder;
    const listed = yield* realFolder(folder).pipe(
      Effect.flatMap((path) =>
        tryFs(() => readdir(path, { withFileTypes: true })).pipe(Effect.map((entries) => ({ path, entries }))),
      ),
      Effect.option,
    );
    if (listed._tag === "None") return { folder, files: [] };
    const { path, entries } = listed.value;
    const candidates = entries.flatMap((entry) => {
      const mimeType = screenshotMimeType(entry.name);
      return entry.isFile() && mimeType && isScreenshotName(entry.name, folder.dedicated)
        ? [{ name: entry.name, mimeType }]
        : [];
    });
    const files = yield* Effect.forEach(candidates, ({ name, mimeType }) => statCandidate(path, name, mimeType), {
      concurrency: READ_CONCURRENCY,
    });
    const newestFirst = files
      .filter((file): file is ScreenshotFile => file !== null)
      .sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
    return { folder, files: newestFirst.slice(0, clampScreenshotLimit(limit)) };
  });

  const read = Effect.fn("ScreenshotSource.read")(function* (name: string) {
    const folder = yield* locateFolder;
    const mimeType = screenshotMimeType(name);
    if (!mimeType || !isScreenshotName(name, folder.dedicated)) return yield* unavailable();
    const folderPath = yield* realFolder(folder).pipe(Effect.mapError(unavailable));
    const candidate = join(folderPath, name);
    const info = yield* tryFs(() => lstat(candidate)).pipe(Effect.mapError(unavailable));
    if (!info.isFile()) return yield* unavailable();
    const realFile = yield* tryFs(() => realpath(candidate)).pipe(Effect.mapError(unavailable));
    if (!isInsideFolder(folderPath, realFile)) return yield* unavailable();
    return yield* Effect.acquireUseRelease(
      tryFs(() => open(realFile, constants.O_RDONLY | constants.O_NOFOLLOW)).pipe(Effect.mapError(unavailable)),
      (handle) =>
        Effect.gen(function* () {
          const opened = yield* tryFs(() => handle.stat()).pipe(Effect.mapError(unavailable));
          if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) return yield* unavailable();
          if (opened.size <= 0 || opened.size > SCREENSHOT_LIMITS.fileBytes) return yield* unavailable();
          const bytes = yield* tryFs(() => handle.readFile()).pipe(Effect.mapError(unavailable));
          if (bytes.byteLength > SCREENSHOT_LIMITS.fileBytes) return yield* unavailable();
          const file: ScreenshotFile = {
            name,
            path: realFile,
            modifiedAt: Math.round(opened.mtimeMs),
            size: bytes.byteLength,
            mimeType,
          };
          return { file, bytes: new Uint8Array(bytes) };
        }),
      (handle) => Effect.promise(() => handle.close()),
    );
  });

  return { listRecent, read };
}

export const emptyScreenshotSource: ScreenshotSource = {
  listRecent: () => Effect.succeed({ folder: null, files: [] }),
  read: () => Effect.fail(unavailable()),
};

export function screenshotSourceFor(platform: NodeJS.Platform): ScreenshotSource {
  return platform === "darwin" ? createScreenshotSource(macScreenshotFolder) : emptyScreenshotSource;
}
