import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

const sync = Effect.fnUntraced(function* (file: string, flag: "r" | "r+") {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.scoped(Effect.flatMap(fileSystem.open(file, { flag }), (opened) => opened.sync));
});

/** Waits until the content of a file is on the disk itself, not only in the memory of the system. */
export const syncFile = (file: string) => sync(file, "r+");

/** The same for the names in a folder. Some systems cannot do it for folders and need it less. */
export const syncFolder = (folder: string) => sync(folder, "r").pipe(Effect.ignore);

/**
 * Makes every transaction that ended before this call survive a power loss. Commits do not wait for
 * the disk (`synchronous = NORMAL`), so only the few writes that decide something need this.
 */
export const flushCommits = Effect.fn("Sqlite.flushCommits")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const [main] = yield* sql<{ readonly file: string | null }>`
    SELECT file FROM pragma_database_list WHERE name = 'main'
  `;
  if (!main?.file) return;
  yield* syncFile(`${main.file}-wal`).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.void,
    ),
  );
  yield* syncFolder(path.dirname(main.file));
});
