import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as NativeSessionHold from "./nativeSessionHold.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

const setup = Effect.fnUntraced(function* (
  records: ReadonlyArray<Record<string, unknown> & { readonly pid: number }>,
  options: { readonly ignoresStop?: boolean } = {},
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
  const alive = new Set(records.map(({ pid }) => pid));
  const stopped: Array<number> = [];
  const holds = yield* NativeSessionHold.make({
    alive: (pid) => alive.has(pid),
    stop: (pid) => {
      stopped.push(pid);
      if (options.ignoresStop !== true) alive.delete(pid);
    },
  });
  const input = { configDirectory, sessionId: SESSION };
  return { alive, stopped, fs, path, input, holds };
});

const desktop = (pid: number, status: string, sessionId = SESSION) => ({
  pid,
  sessionId,
  status,
  entrypoint: "claude-desktop",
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
});
