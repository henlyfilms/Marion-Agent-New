import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ThreadId } from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopSessionGate from "./desktopSessionGate.ts";
import * as NativeSessionHold from "./nativeSessionHold.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const APP_PID = 900_001;

const claimWith = Effect.fnUntraced(function* (input: {
  readonly driver: "claudeAgent" | "codex" | "antigravity";
  readonly threadId?: string;
  readonly holder?: number;
  readonly parent?: number;
  readonly lsofFails?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const locks = path.join(home, ".codex", "thread-writer-locks");
  yield* fs.makeDirectory(locks, { recursive: true });
  yield* fs.writeFileString(path.join(locks, `${SESSION}.lock`), "");
  const commands: Array<string> = [];
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command }) => {
      commands.push(command);
      if (command === "lsof" && input.lsofFails === true) {
        return Effect.fail(
          new ProcessRunner.ProcessTimeoutError({ command, argumentCount: 0, timeoutMs: 1 }),
        );
      }
      const stdout =
        command === "lsof"
          ? `${input.holder ?? ""}\n`
          : `${input.holder ?? 0} ${input.parent ?? 1}\n`;
      return Effect.succeed({
        stdout,
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      });
    },
  });
  const gate = yield* DesktopSessionGate.make.pipe(
    Effect.provideServiceEffect(
      NativeSessionHold.NativeSessionHolds,
      NativeSessionHold.make(NativeSessionHold.hostProcesses),
    ),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
  const driver = ProviderDriverKind.make(input.driver);
  const state = yield* gate.claim({
    threadId: ThreadId.make(input.threadId ?? `desktop-session:${input.driver}:${SESSION}`),
    providerThread: { driver, nativeThreadRef: { driver, nativeId: SESSION, strength: "strong" } },
  });
  return { state, commands };
});

it.layer(NodeServices.layer)("DesktopSessionGate", (it) => {
  it.effect("holds a ChatGPT thread that the app has open", () =>
    Effect.gen(function* () {
      const { state } = yield* claimWith({ driver: "codex", holder: APP_PID });
      assert.equal(state, "open");
    }).pipe(Effect.scoped),
  );

  it.effect("does not wait for a program that this server started", () =>
    Effect.gen(function* () {
      const { state } = yield* claimWith({
        driver: "codex",
        holder: APP_PID,
        parent: process.pid,
      });
      assert.equal(state, "free");
    }).pipe(Effect.scoped),
  );

  it.effect("lets a closed ChatGPT thread and a closed Claude session start", () =>
    Effect.gen(function* () {
      assert.equal((yield* claimWith({ driver: "codex" })).state, "free");
      assert.equal((yield* claimWith({ driver: "claudeAgent" })).state, "free");
    }).pipe(Effect.scoped),
  );

  it.effect("holds the reply when it cannot check", () =>
    Effect.gen(function* () {
      assert.equal((yield* claimWith({ driver: "codex", lsofFails: true })).state, "unknown");
      assert.equal((yield* claimWith({ driver: "antigravity" })).state, "unknown");
    }).pipe(Effect.scoped),
  );

  it.effect("never checks a thread that is not from a desktop app", () =>
    Effect.gen(function* () {
      const { commands, state } = yield* claimWith({
        driver: "codex",
        threadId: "ordinary-thread",
        holder: APP_PID,
      });
      assert.equal(state, "free");
      assert.deepEqual(commands, []);
    }).pipe(Effect.scoped),
  );
});
