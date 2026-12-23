import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";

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
  ) => Effect.Effect<{ readonly before: string | null }, PlatformError>;
  readonly remove: (target: string) => Effect.Effect<void, PlatformError>;
  readonly undo: Effect.Effect<void>;
}

const journalFile = "journal.ndjson";

const undoSteps = Effect.fn("chatMove.undoFiles")(function* (steps: ReadonlyArray<Step>) {
  const fileSystem = yield* FileSystem.FileSystem;
  for (const step of steps.toReversed()) {
    yield* (
      step.before === null
        ? fileSystem.remove(step.target, { force: true })
        : fileSystem
            .exists(step.before)
            .pipe(
              Effect.flatMap((kept) =>
                kept ? fileSystem.copyFile(step.before!, step.target) : Effect.void,
              ),
            )
    ).pipe(Effect.ignoreCause({ log: true }));
  }
});

/** Takes back what a move that never finished had already written, after a crash. */
export const undoJournal = Effect.fn("chatMove.undoJournal")(function* (safetyFolder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(safetyFolder, journalFile))
    .pipe(Effect.orElseSucceed(() => ""));
  yield* undoSteps(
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
  const steps: Array<Step> = [];
  const note = Effect.fnUntraced(function* (target: string) {
    const there = yield* fileSystem.exists(target);
    const before = there
      ? path.join(safetyFolder, `${steps.length}-${path.basename(target)}`)
      : null;
    if (before !== null) yield* fileSystem.copyFile(target, before);
    const step = { target, before };
    yield* fileSystem.writeFileString(
      path.join(safetyFolder, journalFile),
      `${encodeStep(step)}\n`,
      {
        flag: "a",
      },
    );
    steps.push(step);
    return { before };
  });
  return {
    place: Effect.fnUntraced(function* (source, target, mode) {
      yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
      const noted = yield* note(target);
      const partial = `${target}.marion-move`;
      yield* fileSystem.copyFile(source, partial);
      if (mode !== undefined) yield* fileSystem.chmod(partial, mode);
      yield* fileSystem.rename(partial, target);
      return noted;
    }),
    remove: Effect.fnUntraced(function* (target) {
      yield* note(target);
      yield* fileSystem.remove(target, { force: true });
    }),
    undo: Effect.suspend(() => undoSteps(steps)).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    ),
  } satisfies FileJournal;
});
