import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { importHostAntigravitySignIn } from "./antigravityHostSignIn.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "mc-host-sign-in-" });
  const hostGeminiHome = path.join(root, "gemini");
  const profileDirectory = path.join(root, "profile");
  const hostToken = path.join(hostGeminiHome, "antigravity-acp", "antigravity-oauth-token");
  const profileToken = path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const writeHostToken = (text: string) =>
    fs
      .makeDirectory(path.dirname(hostToken), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(hostToken, text)));
  return { fs, hostGeminiHome, profileDirectory, profileToken, writeHostToken };
});

it.layer(NodeServices.layer)("importHostAntigravitySignIn", (it) => {
  it.effect("copies the Marion Agent sign-in into an empty profile once", () =>
    Effect.gen(function* () {
      const { fs, hostGeminiHome, profileDirectory, profileToken, writeHostToken } = yield* setup;
      yield* writeHostToken("host-token");
      const input = { hostGeminiHome, profileDirectory, authMethod: "oauth-personal" as const };

      expect(yield* importHostAntigravitySignIn(input)).toBe(true);
      expect(yield* fs.readFileString(profileToken)).toBe("host-token");
      expect(((yield* fs.stat(profileToken)).mode & 0o777).toString(8)).toBe("600");

      yield* fs.remove(profileToken);
      expect(yield* importHostAntigravitySignIn(input)).toBe(false);
      expect(yield* fs.exists(profileToken)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a sign-in the profile already has", () =>
    Effect.gen(function* () {
      const { fs, hostGeminiHome, profileDirectory, profileToken, writeHostToken } = yield* setup;
      yield* writeHostToken("host-token");
      yield* fs.makeDirectory(`${profileDirectory}/antigravity-acp`, { recursive: true });
      yield* fs.writeFileString(profileToken, "own-token");

      const imported = yield* importHostAntigravitySignIn({
        hostGeminiHome,
        profileDirectory,
        authMethod: "oauth-personal",
      });

      expect(imported).toBe(false);
      expect(yield* fs.readFileString(profileToken)).toBe("own-token");
    }).pipe(Effect.scoped),
  );

  it.effect("does nothing without a host sign-in or for other sign-in methods", () =>
    Effect.gen(function* () {
      const { fs, hostGeminiHome, profileDirectory, profileToken, writeHostToken } = yield* setup;
      expect(
        yield* importHostAntigravitySignIn({
          hostGeminiHome,
          profileDirectory,
          authMethod: "oauth-personal",
        }),
      ).toBe(false);
      expect(
        yield* importHostAntigravitySignIn({
          hostGeminiHome: undefined,
          profileDirectory,
          authMethod: "oauth-personal",
        }),
      ).toBe(false);

      yield* writeHostToken("host-token");
      expect(
        yield* importHostAntigravitySignIn({
          hostGeminiHome,
          profileDirectory,
          authMethod: "gemini-api-key",
        }),
      ).toBe(false);
      expect(
        yield* importHostAntigravitySignIn({
          hostGeminiHome: "relative/gemini",
          profileDirectory,
          authMethod: "oauth-personal",
        }),
      ).toBe(false);
      expect(yield* fs.exists(profileToken)).toBe(false);
    }).pipe(Effect.scoped),
  );
});
