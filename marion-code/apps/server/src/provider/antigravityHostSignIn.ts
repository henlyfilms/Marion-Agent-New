import type { AntigravityAuthMethod } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const ANTIGRAVITY_HOST_SIGN_IN_HOME_ENV = "MARION_CODE_ANTIGRAVITY_SIGN_IN_HOME";

const TOKEN_PATH = ["antigravity-acp", "antigravity-oauth-token"] as const;
const IMPORTED_MARKER = ".mc-host-sign-in-imported";

export const importHostAntigravitySignIn = Effect.fn("importHostAntigravitySignIn")(
  function* (input: {
    readonly hostGeminiHome: string | undefined;
    readonly profileDirectory: string;
    readonly authMethod: AntigravityAuthMethod;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hostGeminiHome = input.hostGeminiHome?.trim() ?? "";
    if (input.authMethod !== "oauth-personal" || !path.isAbsolute(hostGeminiHome)) return false;
    const source = path.join(hostGeminiHome, ...TOKEN_PATH);
    const target = path.join(input.profileDirectory, ...TOKEN_PATH);
    const marker = path.join(input.profileDirectory, IMPORTED_MARKER);
    if (path.resolve(source) === path.resolve(target)) return false;
    if (yield* fs.exists(marker)) return false;
    if (yield* fs.exists(target)) return false;
    if (!(yield* fs.exists(source))) return false;
    const token = yield* fs.readFile(source);
    if (token.byteLength === 0) return false;
    yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
    yield* fs.writeFile(target, token, { flag: "wx", mode: 0o600 });
    yield* fs.writeFileString(marker, "", { mode: 0o600 });
    return true;
  },
  Effect.catch((error) =>
    Effect.logWarning("Could not use the Marion Agent sign-in for Antigravity.", {
      error: error.message,
    }).pipe(Effect.as(false)),
  ),
);
