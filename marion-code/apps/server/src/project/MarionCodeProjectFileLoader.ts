import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { MARION_CODE_PROJECT_FILE_NAME, type MarionCodeProjectFile } from "@marion-code/contracts";
import {
  MarionCodeProjectFileFromJson,
  readProjectFileWithFallback,
} from "@marion-code/shared/marionCodeProjectFile";

const decodeMarionCodeProjectFileJson = Schema.decodeEffect(MarionCodeProjectFileFromJson);

export class MarionCodeProjectFileLoadError extends Schema.TaggedError<MarionCodeProjectFileLoadError>()(
  "MarionCodeProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${MARION_CODE_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class MarionCodeProjectFileLoader extends Context.Service<
  MarionCodeProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<MarionCodeProjectFile>>;
  }
>()("marion-code/project/MarionCodeProjectFileLoader") {}

const logMarionCodeProjectFileLoadError = (error: MarionCodeProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: MarionCodeProjectFileLoader["Service"]["load"] = Effect.fn(
    "MarionCodeProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const primaryPath = path.join(workspaceRoot, MARION_CODE_PROJECT_FILE_NAME);
    const read = yield* readProjectFileWithFallback((fileName) => {
      const filePath = path.join(workspaceRoot, fileName);
      return fileSystem
        .readFileString(filePath)
        .pipe(Effect.map((contents) => ({ contents, filePath })));
    }).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<{ contents: string; filePath: string }>())
            : logMarionCodeProjectFileLoadError(
                new MarionCodeProjectFileLoadError({
                  operation: "read",
                  workspaceRoot,
                  filePath: primaryPath,
                  cause: error,
                }),
              ).pipe(Effect.as(Option.none<{ contents: string; filePath: string }>())),
      }),
    );
    if (Option.isNone(read)) {
      return Option.none<MarionCodeProjectFile>();
    }
    const { contents, filePath } = read.value;
    return yield* decodeMarionCodeProjectFileJson(contents).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logMarionCodeProjectFileLoadError(
            new MarionCodeProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<MarionCodeProjectFile>())),
      }),
    );
  });

  return MarionCodeProjectFileLoader.of({ load });
});

export const layer = Layer.effect(MarionCodeProjectFileLoader, make);
