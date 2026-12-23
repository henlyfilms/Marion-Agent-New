import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import { hasPendingSchedule } from "./claudeSchedules.ts";
import * as NativeSessionHold from "./nativeSessionHold.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const STARTED = "Wed Dec 31 23:00:00 1969";

const setup = Effect.fnUntraced(function* (
  records: ReadonlyArray<Record<string, unknown> & { readonly pid: number }>,
  options: {
    readonly ignoresStop?: boolean;
    readonly processTable?: string;
    readonly psFails?: boolean;
    readonly schedule?: string;
    readonly startTimes?: string;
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
        run: ({ args, command }) => {
          const isPs = command === "ps";
          const asksStart = args.includes("pid=,lstart=");
          const pids = (args.at(-1) ?? "").split(",");
          const startTimes =
            options.startTimes ?? pids.map((pid) => `${pid} ${STARTED}    `).join("\n");
          const code = isPs
            ? options.psFails === true && !asksStart
              ? 1
              : 0
            : options.schedule === undefined
              ? 1
              : 0;
          const table = asksStart ? startTimes : (options.processTable ?? "");
          return Effect.succeed({
            stdout: isPs ? table : (options.schedule ?? ""),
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
  procStart: STARTED,
});

const line = (at: number, part: object, toolUseResult?: object) =>
  JSON.stringify({
    timestamp: DateTime.formatIso(DateTime.makeUnsafe(at)),
    message: { content: [part] },
    toolUseResult,
  });
const wakeUp = (at: number, id: string, scheduledFor: number) =>
  [
    line(at, { type: "tool_use", id, name: "ScheduleWakeup", input: {} }),
    line(at, { type: "tool_result", tool_use_id: id }, { scheduledFor }),
  ].join("\n");
const cron = (at: number, id: string, result: object) =>
  [
    line(at, { type: "tool_use", id, name: "CronCreate", input: {} }),
    line(at, { type: "tool_result", tool_use_id: id }, { id: `job-${id}`, ...result }),
  ].join("\n");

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

  it.effect("ignores a file between the project folders", () =>
    Effect.gen(function* () {
      const { fs, holds, input, path, stopped } = yield* setup([desktop(11, "idle")]);
      const projects = path.join(input.configDirectory, "projects");
      yield* fs.makeDirectory(projects);
      yield* fs.writeFileString(path.join(projects, ".DS_Store"), "");
      assert.deepEqual(yield* holds.release(input), { status: "free" });
      assert.deepEqual(stopped, [11]);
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

      const timer = yield* setup([desktop(11, "idle")], {
        schedule: wakeUp(-60_000, "a", 600_000),
      });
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

  it.effect("never stops another program that got the pid after a crash", () =>
    Effect.gen(function* () {
      const reused = { startTimes: "11 Thu Jan  1 00:00:00 1970" };
      const old = { ...desktop(11, "busy"), startedAt: -3_600_000 };
      for (const record of [old, { ...old, status: "idle" }]) {
        const { holds, input, stopped } = yield* setup([record], reused);
        assert.deepEqual(yield* holds.release(input), { status: "free" });
        assert.deepEqual(yield* holds.takeOver(input), { status: "free" });
        yield* holds.refresh({
          configDirectory: input.configDirectory,
          lastWrites: () => Effect.succeed(new Map([[SESSION, -10_000]])),
        });
        assert.deepEqual(stopped, []);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("waits, and stops nothing, when it cannot tell which program has the pid", () =>
    Effect.gen(function* () {
      const { procStart: _procStart, ...unsigned } = desktop(11, "idle");
      for (const [record, options] of [
        [unsigned, {}],
        [desktop(11, "idle"), { startTimes: "" }],
        [desktop(11, "idle"), { startTimes: "11 Wed Dec 31 22:00:00 1969" }],
      ] as const) {
        const { holds, input, stopped } = yield* setup([record], options);
        assert.deepEqual(yield* holds.release(input), { status: "open" });
        assert.deepEqual(yield* holds.takeOver(input), { status: "open" });
        assert.deepEqual(stopped, []);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("does not close a process that starts to work during the check", () =>
    Effect.gen(function* () {
      const stale = { ...desktop(11, "idle"), startedAt: -20_000, promptedAt: -30_000 };
      for (const [change, expected] of [
        [{}, [11]],
        [{ status: "busy" }, []],
        [{ statusUpdatedAt: -1_000 }, []],
        [{ sessionId: OTHER }, []],
      ] as const) {
        const { fs, holds, input, path, stopped } = yield* setup([stale]);
        yield* holds.refresh({
          configDirectory: input.configDirectory,
          lastWrites: () =>
            fs
              .writeFileString(
                path.join(input.configDirectory, "sessions", "11.json"),
                JSON.stringify({ ...stale, ...change }),
              )
              .pipe(Effect.orDie, Effect.as(new Map([[SESSION, -10_000]]))),
        });
        assert.deepEqual(stopped, [...expected]);
      }
    }).pipe(Effect.scoped),
  );
});

it("counts only planned work that is still ahead", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const hour = 3_600_000;
  const deleteJob = (id: string) =>
    line(now, { type: "tool_use", id: "d", name: "CronDelete", input: { id: `job-${id}` } });
  const pending = (...lines: ReadonlyArray<string>) => hasPendingSchedule(lines.join("\n"), now);
  const once = { recurring: false, humanSchedule: "" };

  assert.isFalse(pending(""));
  assert.isFalse(pending(wakeUp(now - 2 * hour, "a", now - hour)));
  assert.isTrue(pending(wakeUp(now - hour, "a", now + 60_000)));
  assert.isFalse(pending(wakeUp(now - hour, "a", now + 60_000), wakeUp(now, "b", 0)));
  assert.isTrue(pending(line(now, { type: "tool_use", id: "a", name: "ScheduleWakeup" })));

  assert.isTrue(pending(cron(now - hour, "a", { ...once, nextFireAt: now + hour })));
  assert.isFalse(pending(cron(now - 2 * hour, "a", { ...once, nextFireAt: now - hour })));
  const daily = cron(now - 48 * hour, "a", { recurring: true, nextFireAt: now - 24 * hour });
  assert.isTrue(pending(daily));
  assert.isTrue(pending(daily, deleteJob("b")));
  assert.isFalse(pending(daily, deleteJob("a")));
  assert.isFalse(pending(cron(now - 9 * 24 * hour, "a", { recurring: true })));
  assert.isTrue(pending(cron(now - hour, "a", once)));
  const failed = (id: string) =>
    line(now, { type: "tool_result", tool_use_id: id, is_error: true }, { error: "declined" });
  assert.isFalse(
    pending(line(now, { type: "tool_use", id: "a", name: "CronCreate" }), failed("a")),
  );
  assert.isTrue(pending(daily, deleteJob("a"), failed("d")));
  assert.isTrue(
    pending(
      wakeUp(now, "a", now + hour),
      line(now, { type: "tool_use", id: "b", name: "ScheduleWakeup" }),
      failed("b"),
    ),
  );
  assert.isTrue(pending('{"name":"CronCreate"'));
});
