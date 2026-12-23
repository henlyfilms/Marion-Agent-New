import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { syncFile, syncFolder } from "../../persistence/durable.ts";

const Step = Schema.Struct({
  target: Schema.String,
  /** The file that was there, or null when there was none. */
  before: Schema.NullOr(Schema.String),
});
type Step = typeof Step.Type;
const encodeStep = Schema.encodeSync(Schema.fromJsonString(Step));
const decodeStep = Schema.decodeUnknownOption(Schema.fromJsonString(Step));

export interface FileJournal {
  /** Copies `source` to `target`; a file that is there already is kept in the safety folder. */
  readonly place: (
    source: string,
    target: string,
    mode?: number,
  ) => Effect.Effect<void, PlatformError>;
  readonly remove: (target: string) => Effect.Effect<void, PlatformError>;
  /** Waits until everything that was placed is on the disk itself. */
  readonly settle: Effect.Effect<void, PlatformError>;
  /** False when a file could not be put back; its older version is then only in the safety folder. */
  readonly undo: Effect.Effect<boolean>;
}

const journalFile = "journal.ndjson";
const partialOf = (target: string) => `${target}.marion-move`;

const undoSteps = Effect.fn("chatMove.undoFiles")(function* (steps: ReadonlyArray<Step>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const undone = yield* Effect.forEach(steps.toReversed(), ({ target, before }) =>
    Effect.gen(function* () {
      yield* fileSystem.remove(partialOf(target), { force: true });
      if (before === null) return yield* fileSystem.remove(target, { force: true });
      yield* fileSystem.copyFile(before, partialOf(target));
      yield* syncFile(partialOf(target));
      yield* fileSystem.rename(partialOf(target), target);
    }).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning("chat-move.file-not-restored", { target, before, cause }).pipe(
          Effect.as(false),
        ),
      ),
    ),
  );
  return undone.every(Boolean);
});

/**
 * Takes back what a move that never finished had already written, after a crash. False when a file
 * could not be put back.
 */
export const undoJournal = Effect.fn("chatMove.undoJournal")(function* (safetyFolder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const journal = path.join(safetyFolder, journalFile);
  if (!(yield* fileSystem.exists(journal))) return true;
  const text = yield* fileSystem.readFileString(journal);
  return yield* undoSteps(
    text.split("\n").flatMap((line) => {
      const step = decodeStep(line);
      return step._tag === "Some" ? [step.value] : [];
    }),
  );
});

/** Every change is written down before it happens, so it can be taken back after a crash too. */
export const openJournal = Effect.fn("chatMove.openJournal")(function* (safetyFolder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(safetyFolder, { recursive: true });
  const journal = path.join(safetyFolder, journalFile);
  const steps: Array<Step> = [];
  const placed = new Set<string>();
  const provided = Effect.provideService(FileSystem.FileSystem, fileSystem);
  const note = Effect.fnUntraced(function* (target: string) {
    const there = yield* fileSystem.exists(target);
    const before = there
      ? path.join(safetyFolder, `${steps.length}-${path.basename(target)}`)
      : null;
    if (before !== null) {
      yield* fileSystem.copyFile(target, before);
      yield* syncFile(before);
    }
    const step = { target, before };
    yield* fileSystem.writeFileString(journal, `${encodeStep(step)}\n`, { flag: "a" });
    if (before !== null) {
      yield* syncFile(journal);
      yield* syncFolder(safetyFolder);
    }
    steps.push(step);
  });
  return {
    place: Effect.fnUntraced(function* (source: string, target: string, mode?: number) {
      yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
      yield* note(target);
      const partial = partialOf(target);
      yield* fileSystem.copyFile(source, partial);
      if (mode !== undefined) yield* fileSystem.chmod(partial, mode);
      yield* fileSystem.rename(partial, target);
      placed.add(target);
    }, provided),
    remove: (target) =>
      note(target).pipe(
        Effect.andThen(fileSystem.remove(target, { force: true })),
        Effect.andThen(Effect.sync(() => placed.delete(target))),
        provided,
      ),
    settle: Effect.suspend(() =>
      Effect.forEach(placed, syncFile, { concurrency: 8, discard: true }).pipe(
        Effect.andThen(
          Effect.forEach(new Set([...placed].map((file) => path.dirname(file))), syncFolder, {
            concurrency: 8,
            discard: true,
          }),
        ),
      ),
    ).pipe(provided),
    undo: Effect.suspend(() => undoSteps(steps)).pipe(provided),
  } satisfies FileJournal;
});
