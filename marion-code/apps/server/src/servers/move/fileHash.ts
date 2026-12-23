// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

/** Reads in pieces, because a chat's files can be larger than memory allows. */
export const hashFile = Effect.fn("chatMove.hashFile")(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash("sha256");
  let bytes = 0;
  yield* fileSystem.stream(file).pipe(
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        bytes += chunk.byteLength;
        hash.update(chunk);
      }),
    ),
  );
  return { bytes, sha256: hash.digest("hex") };
});
