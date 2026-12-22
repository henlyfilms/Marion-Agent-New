import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as NativeSessionHold from "./nativeSessionHold.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

const setup = Effect.fnUntraced(function* (
  records: ReadonlyArray<Record<string, unknown> & { readonly pid: number }>,
  options: {
    readonly ignoresStop?: boolean;
    readonly processTable?: string;
    readonly psFails?: boolean;
    readonly scheduled?: boolean;
    readonly onStop?: () => void;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configDirectory = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(configDirectory, "sessions"));
  for (const record of records) {
    yield* fs.writeFileString(
      path.join(configDirectory, "sessions", `${record.pid}.json`),
      JSON.stringify(record),
    );
  }
  const alive = new Set<number>(records.map(({ pid }) => pid));
  const stopped: Array<number> = [];
  const holds = yield* NativeSessionHold.make({
    alive: (pid) => alive.has(pid),
    stop: (pid) =>
      Effect.sync(() => {
        stopped.push(pid);
        if (options.ignoresStop !== true) alive.delete(pid);
        options.onStop?.();
      }),
  }).pipe(
    Effect.provideService(
      ProcessRunner.ProcessRunner,
      ProcessRunner.ProcessRunner.of({
        run: ({ command }) => {
          const isPs = command === "ps";
          const code = isPs
            ? options.psFails === true
              ? 1
              : 0
            : options.scheduled === true
              ? 0
              : 1;
          return Effect.succeed({
            stdout: isPs ? (options.processTable ?? "") : "",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(code),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          });
        },
      }),
    ),
  );
  const input = { configDirectory, sessionId: SESSION };
  return { alive, stopped, fs, path, input, holds };
});

const desktop = (pid: number, status: string, sessionId = SESSION) => ({
  pid,
  sessionId,
  status,
  entrypoint: "claude-desktop",
  statusUpdatedAt: -60_000,
});

it.layer(NodeServices.layer)("NativeSessionHolds", (it) => {
  it.effect("closes only the idle desktop process of this session", () =>
    Effect.gen(function* () {
      const { holds, input, stopped } = yield* setup([
        desktop(11, "idle"),
        desktop(12, "idle", OTHER),
      ]);
      assert.deepEqual(yield* holds.read(input), { status: "releasable", pid: 11 });
      assert.deepEqual(yield* holds.release(input), { status: "free" });
      assert.deepEqual(stopped, [11]);
    }).pipe(Effect.scoped),
  );

  it.effect("never stops a session that works or waits", () =>
    Effect.gen(function* () {
      for (const status of ["busy", "waiting", "something-new"]) {
        const { holds, input, stopped } = yield* setup([desktop(11, status)]);
        assert.deepEqual(yield* holds.release(input), { status: "working" });
        assert.deepEqual(stopped, []);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("never stops a session of a terminal window", () =>
    Effect.gen(function* () {
      const { holds, input, stopped } = yield* setup([
        { pid: 11, sessionId: SESSION, status: "idle", entrypoint: "cli" },
      ]);
      assert.deepEqual(yield* holds.release(input), { status: "open" });
      assert.deepEqual(stopped, []);
    }).pipe(Effect.scoped),
  );

  it.effect("ignores the record of a process that ended", () =>
    Effect.gen(function* () {
      const { alive, holds, input, stopped } = yield* setup([desktop(11, "busy")]);
      alive.delete(11);
      assert.deepEqual(yield* holds.release(input), { status: "free" });
      assert.deepEqual(stopped, []);
    }).pipe(Effect.scoped),
  );

  it.effect("does not call a session free when a record is unreadable", () =>
    Effect.gen(function* () {
      const { fs, holds, input, path, stopped } = yield* setup([desktop(11, "idle")]);
      yield* fs.writeFileString(path.join(input.configDirectory, "sessions", "11.json"), "{");
      assert.deepEqual(yield* holds.release(input), { status: "unknown" });
      assert.deepEqual(stopped, []);
    }).pipe(Effect.scoped),
  );

  it.effect("never stops an idle session that still has work in the background", () =>
    Effect.gen(function* () {
      const command = "11 /bin/zsh -c source /home/me/.claude/shell-snapshots/one.sh && eval build";
      for (const options of [{ processTable: command }, { psFails: true }]) {
        const { holds, input, stopped } = yield* setup([desktop(11, "idle")], options);
        assert.deepEqual(yield* holds.release(input), { status: "working" });
        assert.deepEqual(stopped, []);
      }
      const other = yield* setup([desktop(11, "idle")], {
        processTable: command.replace("11", "12"),
      });
      assert.deepEqual(yield* other.holds.release(other.input), { status: "free" });
    }).pipe(Effect.scoped),
  );

  it.effect("never stops an idle session with a busy helper or a scheduled wake-up", () =>
    Effect.gen(function* () {
      const helper = yield* setup([desktop(11, "idle")]);
      const project = helper.path.join(helper.input.configDirectory, "projects", "one");
      const helpers = helper.path.join(project, SESSION, "subagents");
      yield* helper.fs.makeDirectory(helpers, { recursive: true });
      yield* helper.fs.writeFileString(helper.path.join(helpers, "agent-1.jsonl"), "{}");
      assert.deepEqual(yield* helper.holds.release(helper.input), { status: "working" });
      assert.deepEqual(helper.stopped, []);

      const timer = yield* setup([desktop(11, "idle")], { scheduled: true });
      const folder = timer.path.join(timer.input.configDirectory, "projects", "one");
      yield* timer.fs.makeDirectory(folder, { recursive: true });
      yield* timer.fs.writeFileString(timer.path.join(folder, `${SESSION}.jsonl`), "{}");
      assert.deepEqual(yield* timer.holds.release(timer.input), { status: "working" });
      assert.deepEqual(timer.stopped, []);
    }).pipe(Effect.scoped),
  );

  it.effect("waits when the session became idle a moment ago", () =>
    Effect.gen(function* () {
      const { holds, input, stopped } = yield* setup([
        { ...desktop(11, "idle"), statusUpdatedAt: -1_000 },
      ]);
      assert.deepEqual(yield* holds.release(input), { status: "open" });
      assert.deepEqual(stopped, []);
    }).pipe(Effect.scoped),
  );

  it.effect("closes a working session only when the owner takes it over", () =>
    Effect.gen(function* () {
      const { holds, input, stopped } = yield* setup([
        desktop(11, "busy"),
        { ...desktop(12, "busy"), entrypoint: "marion" },
        desktop(13, "busy", OTHER),
      ]);
      assert.deepEqual(yield* holds.inspect(input), { status: "working" });
      assert.deepEqual(stopped, []);
      assert.deepEqual(yield* holds.takeOver(input), { status: "free" });
      assert.deepEqual(stopped, [11]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not wait for an unused process that the app starts again", () =>
    Effect.gen(function* () {
      const unused = { ...desktop(12, "idle"), statusUpdatedAt: 0, startedAt: 0 };
      const ready = yield* setup([unused]);
      assert.deepEqual(yield* ready.holds.read(ready.input), { status: "releasable", pid: 12 });

      for (const [again, status] of [
        [unused, "free"],
        [{ ...unused, status: "busy", promptedAt: 0 }, "working"],
      ] as const) {
        const restarted = { app: (): void => undefined };
        const { alive, fs, holds, input, path } = yield* setup([desktop(11, "idle")], {
          onStop: () => restarted.app(),
        });
        restarted.app = () => void alive.add(12);
        yield* fs.writeFileString(
          path.join(input.configDirectory, "sessions", "12.json"),
          JSON.stringify(again),
        );
        assert.deepEqual(yield* holds.release(input), { status });
      }
    }).pipe(Effect.scoped),
  );

  it.effect("closes a process with old messages one time after a reply", () =>
    Effect.gen(function* () {
      const started = (pid: number, startedAt: number, sessionId = SESSION) => ({
        ...desktop(pid, "idle", sessionId),
        startedAt,
      });
      const stoppedBy = Effect.fnUntraced(function* (
        records: Parameters<typeof setup>[0],
        writtenAt = -10_000,
      ) {
        const { holds, input, stopped } = yield* setup(records);
        yield* holds.refresh({
          configDirectory: input.configDirectory,
          lastWrites: () => Effect.succeed(new Map([[SESSION, writtenAt]])),
        });
        return stopped;
      });
      assert.deepEqual(yield* stoppedBy([started(11, -20_000), started(12, -20_000, OTHER)]), [11]);
      assert.deepEqual(yield* stoppedBy([started(11, -5_000)]), []);
      assert.deepEqual(yield* stoppedBy([{ ...started(11, -20_000), status: "busy" }]), []);
      assert.deepEqual(yield* stoppedBy([{ ...started(11, -20_000), entrypoint: "cli" }]), []);
      assert.deepEqual(yield* stoppedBy([started(11, -20_000)], -1_000), []);
      assert.deepEqual(
        yield* stoppedBy([started(11, -20_000), { ...started(12, 0), entrypoint: "marion" }]),
        [],
      );
      const none = yield* setup([{ ...started(11, -20_000), entrypoint: "cli" }]);
      yield* none.holds.refresh({
        configDirectory: none.input.configDirectory,
        lastWrites: () => Effect.die("There is nothing to look up"),
      });
    }).pipe(Effect.scoped),
  );
});
