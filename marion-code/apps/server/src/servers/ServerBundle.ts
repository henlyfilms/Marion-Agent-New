import type { RemoteServerBundle } from "@marion-code/ssh/install";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const BundleManifest = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    schema: Schema.Int,
    builtAt: Schema.Int,
    nodeEngineRange: Schema.String,
  }),
);
const decodeManifest = Schema.decodeUnknownEffect(BundleManifest);

export class ServerBundleMissingError extends Schema.TaggedError<ServerBundleMissingError>()(
  "ServerBundleMissingError",
  { directory: Schema.String },
) {
  override get message(): string {
    return "This version of Marion Agent does not contain the files for another computer.";
  }
}

/** The app ships these files next to the `dist` folder that this server runs from. */
export const readServerBundle = Effect.fn("servers.readServerBundle")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configured = yield* Config.String("MARION_CODE_SERVER_BUNDLE").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const directory = Option.getOrElse(configured, () => path.resolve(import.meta.dirname, ".."));
  const servers = path.join(directory, "servers");
  const manifest = yield* fs.readFileString(path.join(servers, "bundle.json")).pipe(
    Effect.flatMap(decodeManifest),
    Effect.mapError(() => new ServerBundleMissingError({ directory })),
  );
  return {
    id: manifest.id,
    schema: manifest.schema,
    builtAt: manifest.builtAt,
    nodeEngineRange: manifest.nodeEngineRange,
    directory,
    packages: {
      x64: path.join(servers, "linux-x64.tgz"),
      arm64: path.join(servers, "linux-arm64.tgz"),
    },
  } satisfies RemoteServerBundle;
});
