import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

const RELEASE_TIMEOUT_MS = 8_000;
const RELEASE_POLL = "100 millis";
const SETTLED_MS = 10_000;
const LAST_WRITE_SLACK_MS = 3_000;
const HELPER_QUIET_MS = 10 * 60_000;
const BACKGROUND_COMMAND = "shell-snapshots";
const SCHEDULING_TOOLS = ['"name":"CronCreate"', '"name":"ScheduleWakeup"'];
const RECORD_NAME = /^(\d+)\.json$/u;
const DESKTOP_ENTRYPOINT = "claude-desktop";
const OWN_ENTRYPOINT = /^marion/u;

const ClaudeSessionRecord = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Number,
    sessionId: Schema.String,
    status: Schema.optionalKey(Schema.String),
    entrypoint: Schema.optionalKey(Schema.String),
    statusUpdatedAt: Schema.optionalKey(Schema.Number),
    startedAt: Schema.optionalKey(Schema.Number),
    promptedAt: Schema.optionalKey(Schema.Number),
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

const otherHolders = (records: ReadonlyArray<ClaudeSessionRecord>, sessionId: string) =>
  records.filter(
    (record) => record.sessionId === sessionId && !OWN_ENTRYPOINT.test(record.entrypoint ?? ""),
  );

/** The Claude app starts a process for a chat on the screen before a message comes. */
const isUnused = (record: ClaudeSessionRecord) =>
  record.startedAt !== undefined && record.promptedAt === undefined;

/**
 * Idle processes of the Claude app that read a session before its last message from Marion Code.
 * The next message in such a process continues from the old end, and Claude forgets the newer part.
 */
export function staleHolders(
  records: ReadonlyArray<ClaudeSessionRecord>,
  lastWrites: ReadonlyMap<string, number>,
): ReadonlyArray<ClaudeSessionRecord> {
  return records.filter((record) => {
    const written = lastWrites.get(record.sessionId);
    return (
      written !== undefined &&
      isIdleInDesktop(record) &&
      record.startedAt !== undefined &&
      record.startedAt <= written
    );
  });
}

const isIdleInDesktop = (record: ClaudeSessionRecord) =>
  record.entrypoint === DESKTOP_ENTRYPOINT && record.status === "idle";

export function holdOfRecords(
  records: ReadonlyArray<ClaudeSessionRecord>,
  sessionId: string,
  nowMs: number,
): NativeSessionHold {
  const holders = otherHolders(records, sessionId);
  const [holder] = holders;
  if (holder === undefined) return { status: "free" };
  if (holders.some((record) => record.status !== "idle")) return { status: "working" };
  const settled =
    isUnused(holder) ||
    (holder.statusUpdatedAt !== undefined && nowMs - holder.statusUpdatedAt >= SETTLED_MS);
  return holders.length === 1 && holder.entrypoint === DESKTOP_ENTRYPOINT && settled
    ? { status: "releasable", pid: holder.pid }
    : { status: "open" };
}

export interface HoldProcesses {
  readonly alive: (pid: number) => boolean;
  readonly stop: (pid: number) => Effect.Effect<void>;
}

export function hasBackgroundCommand(processTable: string, pid: number): boolean {
  return processTable.split("\n").some((line) => {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line);
    return match !== null && Number(match[1]) === pid && match[2]!.includes(BACKGROUND_COMMAND);
  });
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
  stop: (pid) =>
    Effect.sync(() => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        return;
      }
    }),
};

export class NativeSessionHolds extends Context.Service<
  NativeSessionHolds,
  {
    readonly read: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
    /** Like read, and it also finds background work of an idle session. */
    readonly inspect: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
    /** Closes every other program on the session, also when it works. */
    readonly takeOver: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
    readonly release: (input: {
      readonly configDirectory: string;
      readonly sessionId: string;
    }) => Effect.Effect<NativeSessionHold>;
    /** Closes processes with old messages, so the Claude app reads the session again. */
    readonly refresh: <E>(input: {
      readonly configDirectory: string;
      /** The time of the last finished reply of each session, for the sessions that have one. */
      readonly lastWrites: (
        sessionIds: ReadonlyArray<string>,
      ) => Effect.Effect<ReadonlyMap<string, number>, E>;
    }) => Effect.Effect<number, E>;
  }
>()("marion-code/orchestration-v2/nativeSessionHold/NativeSessionHolds") {}

export const make = Effect.fn("NativeSessionHolds.make")(function* (processes: HoldProcesses) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;

  const helperWroteAfter = Effect.fnUntraced(function* (folder: string, sinceMs: number) {
    if (!(yield* fs.exists(folder))) return false;
    for (const name of yield* fs.readDirectory(folder, { recursive: true })) {
      if (!name.endsWith(".jsonl")) continue;
      const { mtime } = yield* fs.stat(path.join(folder, name));
      if (Option.isNone(mtime) || mtime.value.getTime() >= sinceMs) return true;
    }
    return false;
  });

  const keepsWorking = Effect.fnUntraced(function* (
    configDirectory: string,
    sessionId: string,
    pid: number,
  ) {
    const table = yield* runner.run({
      command: "ps",
      args: ["-axww", "-o", "ppid=,args="],
      timeout: "5 seconds",
    });
    if (table.code !== 0 || table.stdoutTruncated || hasBackgroundCommand(table.stdout, pid)) {
      return true;
    }
    const sinceMs = (yield* Clock.currentTimeMillis) - HELPER_QUIET_MS;
    const projects = path.join(configDirectory, "projects");
    if (!(yield* fs.exists(projects))) return false;
    for (const project of yield* fs.readDirectory(projects)) {
      if (yield* helperWroteAfter(path.join(projects, project, sessionId, "subagents"), sinceMs)) {
        return true;
      }
      const transcript = path.join(projects, project, `${sessionId}.jsonl`);
      if (!(yield* fs.exists(transcript))) continue;
      const scheduled = yield* runner.run({
        command: "grep",
        args: ["-q", "-F", ...SCHEDULING_TOOLS.flatMap((tool) => ["-e", tool]), "--", transcript],
        timeout: "10 seconds",
      });
      if (scheduled.code !== 1) return true;
    }
    return false;
  });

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
      return records === null
        ? { status: "unknown" }
        : holdOfRecords(records, sessionId, yield* Clock.currentTimeMillis);
    },
  );

  const inspect: NativeSessionHolds["Service"]["inspect"] = Effect.fn("NativeSessionHolds.inspect")(
    function* (input) {
      const hold = yield* read(input);
      if (hold.status !== "releasable") return hold;
      const working = yield* keepsWorking(input.configDirectory, input.sessionId, hold.pid).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not tell if a Claude session still works in the background.", {
            cause,
          }).pipe(Effect.as(true)),
        ),
      );
      return working ? { status: "working" } : hold;
    },
  );

  const stopAndWait = Effect.fnUntraced(function* (pids: ReadonlyArray<number>) {
    yield* Effect.forEach(pids, processes.stop, { discard: true });
    const end = (yield* Clock.currentTimeMillis) + RELEASE_TIMEOUT_MS;
    while (pids.some(processes.alive)) {
      if ((yield* Clock.currentTimeMillis) >= end) return false;
      yield* Effect.sleep(RELEASE_POLL);
    }
    return true;
  });

  /** After a stop, the Claude app can start an unused process at once. It does not write. */
  const readAfterStop = Effect.fnUntraced(function* (input: {
    readonly configDirectory: string;
    readonly sessionId: string;
  }) {
    const records = yield* readRecords(input.configDirectory).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (records === null) return { status: "unknown" } as const;
    const others = otherHolders(records, input.sessionId);
    return others.every((record) => isIdleInDesktop(record) && isUnused(record))
      ? ({ status: "free" } as const)
      : holdOfRecords(others, input.sessionId, yield* Clock.currentTimeMillis);
  });

  const release: NativeSessionHolds["Service"]["release"] = Effect.fn("NativeSessionHolds.release")(
    function* (input) {
      const hold = yield* inspect(input);
      if (hold.status !== "releasable") return hold;
      const latest = yield* read(input);
      if (latest.status !== "releasable" || latest.pid !== hold.pid) return latest;
      return (yield* stopAndWait([hold.pid])) ? yield* readAfterStop(input) : { status: "open" };
    },
  );

  const takeOver: NativeSessionHolds["Service"]["takeOver"] = Effect.fn(
    "NativeSessionHolds.takeOver",
  )(function* (input) {
    const records = yield* readRecords(input.configDirectory).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the open sessions of Claude.", { cause }).pipe(
          Effect.as(null),
        ),
      ),
    );
    if (records === null) return { status: "unknown" };
    const holders = otherHolders(records, input.sessionId).map(({ pid }) => pid);
    return (yield* stopAndWait(holders)) ? yield* readAfterStop(input) : { status: "open" };
  });

  const refresh: NativeSessionHolds["Service"]["refresh"] = Effect.fn("NativeSessionHolds.refresh")(
    function* ({ configDirectory, lastWrites }) {
      const records = yield* readRecords(configDirectory).pipe(Effect.orElseSucceed(() => null));
      if (records === null) return 0;
      const ownSessions = new Set(
        records.flatMap((record) =>
          OWN_ENTRYPOINT.test(record.entrypoint ?? "") ? [record.sessionId] : [],
        ),
      );
      const candidates = records.filter(
        (record) => isIdleInDesktop(record) && !ownSessions.has(record.sessionId),
      );
      if (candidates.length === 0) return 0;
      const writes = yield* lastWrites([...new Set(candidates.map(({ sessionId }) => sessionId))]);
      const now = yield* Clock.currentTimeMillis;
      const finished = new Map(
        [...writes].filter(([, writtenAt]) => now - writtenAt >= LAST_WRITE_SLACK_MS),
      );
      let stopped = 0;
      for (const { pid, sessionId } of staleHolders(candidates, finished)) {
        const working = yield* keepsWorking(configDirectory, sessionId, pid).pipe(
          Effect.orElseSucceed(() => true),
        );
        if (working) continue;
        yield* processes.stop(pid);
        stopped += 1;
      }
      return stopped;
    },
  );

  return NativeSessionHolds.of({ read, inspect, release, takeOver, refresh });
});

export const layer = Layer.effect(NativeSessionHolds, make(hostProcesses));
