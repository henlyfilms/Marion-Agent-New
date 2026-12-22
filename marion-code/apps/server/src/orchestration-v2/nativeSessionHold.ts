import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const RELEASE_TIMEOUT_MS = 8_000;
const RELEASE_POLL = "100 millis";
const RECORD_NAME = /^(\d+)\.json$/u;
const DESKTOP_ENTRYPOINT = "claude-desktop";
const OWN_ENTRYPOINT = /^marion/u;

const ClaudeSessionRecord = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Number,
    sessionId: Schema.String,
    status: Schema.optionalKey(Schema.String),
    entrypoint: Schema.optionalKey(Schema.String),
  }),
);
export type ClaudeSessionRecord = typeof ClaudeSessionRecord.Type;

const decodeRecord = Schema.decodeUnknownOption(ClaudeSessionRecord);

export type NativeSessionHold =
  | { readonly status: "free" }
  | { readonly status: "releasable"; readonly pid: number }
  | { readonly status: "open" }
  | { readonly status: "working" }
  | { readonly status: "unknown" };

export function holdOfRecords(
  records: ReadonlyArray<ClaudeSessionRecord>,
  sessionId: string,
): NativeSessionHold {
  const holders = records.filter(
    (record) =>
      record.sessionId === sessionId && !OWN_ENTRYPOINT.test(record.entrypoint ?? ""),
  );
  const [holder] = holders;
  if (holder === undefined) return { status: "free" };
  if (holders.some((record) => record.status !== "idle")) return { status: "working" };
  return holders.length === 1 && holder.entrypoint === DESKTOP_ENTRYPOINT
    ? { status: "releasable", pid: holder.pid }
    : { status: "open" };
}

export interface HoldProcesses {
  readonly alive: (pid: number) => boolean;
  readonly stop: (pid: number) => void;
}

export const hostProcesses: HoldProcesses = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "EPERM";
    }
  },
  stop: (pid) => {
    process.kill(pid, "SIGTERM");
  },
};

export class NativeSessionHolds extends Context.Service<
  NativeSessionHolds,
  {
    readonly read: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
    readonly release: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
  }
>()("marion-code/orchestration-v2/NativeSessionHolds") {}

export const make = Effect.fn("NativeSessionHolds.make")(function* (processes: HoldProcesses) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const readRecords = Effect.fnUntraced(function* (configDirectory: string) {
    const folder = path.join(configDirectory, "sessions");
    if (!(yield* fs.exists(folder))) return [];
    const names = (yield* fs.readDirectory(folder)).filter((name) => RECORD_NAME.test(name));
    const records = yield* Effect.forEach(
      names,
      Effect.fnUntraced(function* (name) {
        const pid = Number(RECORD_NAME.exec(name)?.[1]);
        if (!processes.alive(pid)) return [];
        const file = path.join(folder, name);
        const text = yield* fs.readFileString(file).pipe(Effect.option);
        if (Option.isNone(text)) return (yield* fs.exists(file)) ? null : [];
        const record = decodeRecord(text.value);
        return Option.isSome(record) && record.value.pid === pid ? [record.value] : null;
      }),
      { concurrency: 16 },
    );
    return records.includes(null) ? null : records.flatMap((record) => record ?? []);
  });

  const read: NativeSessionHolds["Service"]["read"] = Effect.fn("NativeSessionHolds.read")(
    function* ({ configDirectory, sessionId }) {
      const records = yield* readRecords(configDirectory).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not read the open sessions of Claude.", { cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
      return records === null ? { status: "unknown" } : holdOfRecords(records, sessionId);
    },
  );

  const release: NativeSessionHolds["Service"]["release"] = Effect.fn(
    "NativeSessionHolds.release",
  )(function* (input) {
    const hold = yield* read(input);
    if (hold.status !== "releasable") return hold;
    yield* Effect.try(() => processes.stop(hold.pid)).pipe(Effect.ignore);
    const end = (yield* Clock.currentTimeMillis) + RELEASE_TIMEOUT_MS;
    while (processes.alive(hold.pid)) {
      if ((yield* Clock.currentTimeMillis) >= end) return { status: "open" };
      yield* Effect.sleep(RELEASE_POLL);
    }
    return yield* read(input);
  });

  return NativeSessionHolds.of({ read, release });
});

export const layer = Layer.effect(NativeSessionHolds, make(hostProcesses));
