// @effect-diagnostics nodeBuiltinImport:off - fixtures need real script files on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HostProcess from "@marion-code/shared/HostProcess";

import { runSelfHelper } from "./SelfHelper.ts";

const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "self-helper-"));
afterAll(() => NodeFS.rmSync(directory, { recursive: true, force: true }));

const script = (name: string, source: string) => {
  const file = NodePath.join(directory, name);
  NodeFS.writeFileSync(file, source);
  return file;
};

const echo = script(
  "echo.mjs",
  `import { isMainThread } from "node:worker_threads";
process.stdout.write(JSON.stringify({ args: process.argv.slice(2), value: process.env.SELF_HELPER_VALUE, isMainThread }));
process.stderr.write("note\\n");
process.exitCode = Number(process.argv[2]);`,
);
const crash = script("crash.mjs", `throw new Error("helper crashed");`);
const chatty = script("chatty.mjs", `process.stdout.write("x".repeat(4096));`);
const hang = script(
  "hang.mjs",
  `import * as fs from "node:fs";
setInterval(() => fs.appendFileSync(process.argv[2], "."), 10);`,
);
const heap = script(
  "heap.mjs",
  `const kept = [];
for (;;) kept.push(new Array(1024 * 1024).fill(kept.length));`,
);

const modes = [
  { name: "a child process", canRunSelf: true, isMainThread: true },
  { name: "a worker thread", canRunSelf: false, isMainThread: false },
] as const;

describe.each(modes)("runSelfHelper in $name", ({ canRunSelf, isMainThread }) => {
  const run = (request: Parameters<typeof runSelfHelper>[0]) =>
    runSelfHelper(request).pipe(
      Effect.provideService(HostProcess.CanRunSelf, canRunSelf),
      Effect.provideService(HostProcess.ExecutablePath, process.execPath),
    );

  it.live("passes arguments and environment and returns output and exit code", () =>
    Effect.gen(function* () {
      const result = yield* run({
        entry: echo,
        args: ["3", "a b"],
        environment: { ...process.env, SELF_HELPER_VALUE: "kept" },
      });
      expect(result.exitCode).toBe(3);
      expect(JSON.parse(result.stdout)).toEqual({
        args: ["3", "a b"],
        value: "kept",
        isMainThread,
      });
      expect(result.stderr).toBe("note\n");
    }),
  );

  it.live("reports an uncaught error as a failed exit with its message", () =>
    Effect.gen(function* () {
      const result = yield* run({ entry: crash, args: [], environment: process.env });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("helper crashed");
    }),
  );

  it.live("fails when the helper writes more output than allowed", () =>
    Effect.gen(function* () {
      const error = yield* run({
        entry: chatty,
        args: [],
        environment: process.env,
        maxStdoutBytes: 1024,
      }).pipe(Effect.flip);
      expect(error.reason).toBe("stdout-limit");
    }),
  );

  it.live("stops the helper when the caller is interrupted", () =>
    Effect.gen(function* () {
      const marker = NodePath.join(directory, `hang-${canRunSelf}`);
      const fiber = yield* run({ entry: hang, args: [marker], environment: process.env }).pipe(
        Effect.forkChild,
      );
      while (!NodeFS.existsSync(marker)) yield* Effect.sleep("20 millis");
      yield* Fiber.interrupt(fiber);
      yield* Effect.sleep("100 millis");
      const size = NodeFS.statSync(marker).size;
      yield* Effect.sleep("300 millis");
      expect(NodeFS.statSync(marker).size).toBe(size);
    }),
  );

  it.live(
    "stops a helper that goes past its memory limit",
    () =>
      Effect.gen(function* () {
        const result = yield* run({
          entry: heap,
          args: [],
          environment: process.env,
          maxOldGenerationSizeMb: 32,
        });
        expect(result.exitCode).not.toBe(0);
      }),
    30_000,
  );
});
