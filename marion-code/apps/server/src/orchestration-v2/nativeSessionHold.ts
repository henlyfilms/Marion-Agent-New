import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { hasPendingSchedule, SCHEDULE_MARKS } from "./claudeSchedules.ts";

const RELEASE_TIMEOUT_MS = 8_000;
const RELEASE_POLL = "100 millis";
const SETTLED_MS = 10_000;
const LAST_WRITE_SLACK_MS = 3_000;
const HELPER_QUIET_MS = 10 * 60_000;
const BACKGROUND_COMMAND = "shell-snapshots";
const START_SLACK_MS = 5_000;
const KEPT_SCHEDULES = 32;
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
    procStart: Schema.optionalKey(Schema.String),
  }),
);
type SavedRecord = typeof ClaudeSessionRecord.Type;

export interface ClaudeSessionRecord extends SavedRecord {
  /** The process with this pid is the one that wrote the record. Only then can it be closed. */
  readonly verified: boolean;
}

const decodeRecord = Schema.decodeUnknownOption(ClaudeSessionRecord);

export type NativeSessionHold =
  | { readonly status: "free" }
  | { readonly status: "releasable"; readonly pid: number }
  | { readonly status: "open" }
  | { readonly status: "working" }
  | { readonly status: "unknown" };

const otherHolders = <A extends SavedRecord>(records: ReadonlyArray<A>, sessionId: string) =>
  records.filter(
    (record) => record.sessionId === sessionId && !OWN_ENTRYPOINT.test(record.entrypoint ?? ""),
  );

/** The Claude app starts a process for a chat on the screen before a message comes. */
const isUnused = (record: SavedRecord) =>
  record.startedAt !== undefined && record.promptedAt === undefined;

const isSettled = (record: SavedRecord, nowMs: number) =>
  isUnused(record) ||
  (record.statusUpdatedAt !== undefined && nowMs - record.statusUpdatedAt >= SETTLED_MS);

/** Reads `ps -o pid=,lstart=` into the start time of each process. */
export function parseStartTimes(output: string): ReadonlyMap<number, string> {
  return new Map(
    output.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\S.*?)\s*$/u.exec(line);
      return match ? [[Number(match[1]), match[2]!.replace(/\s+/gu, " ")] as const] : [];
    }),
  );
}

/**
 * Compares the records with the programs that have their pids now. After a crash, a record stays and
 * another program can get its pid. That program started after the record, so the record is left out.
 */
export function checkRecords(
  records: ReadonlyArray<SavedRecord>,
  startTimes: ReadonlyMap<number, string> | null,
): ReadonlyArray<ClaudeSessionRecord> {
  return records.flatMap((record) => {
    const started = startTimes?.get(record.pid);
    if (started === undefined) return [{ ...record, verified: false }];
    const startedMs = Date.parse(`${started} UTC`);
    if (record.startedAt !== undefined && startedMs > record.startedAt + START_SLACK_MS) return [];
    const verified = record.procStart?.replace(/\s+/gu, " ").trim() === started;
    return [{ ...record, verified }];
  });
}

/**
 * Idle processes of the Claude app that read a session before its last message from Marion Code.
 * The next message in such a process continues from the old end, and Claude forgets the newer part.
 */
export function staleHolders<A extends SavedRecord>(
  records: ReadonlyArray<A>,
  lastWrites: ReadonlyMap<string, number>,
): ReadonlyArray<A> {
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

const isIdleInDesktop = (record: SavedRecord) =>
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
  return holders.length === 1 &&
    holder.verified &&
    holder.entrypoint === DESKTOP_ENTRYPOINT &&
    isSettled(holder, nowMs)
    ? { status: "releasable", pid: holder.pid }
    : { status: "open" };
}

class ScheduleReadError extends Schema.TaggedError<ScheduleReadError>()("ScheduleReadError", {
  code: Schema.NullOr(Schema.Number),
}) {}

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

  const schedules = new Map<string, { readonly stamp: string; readonly lines: string }>();

  const scheduleLines = Effect.fnUntraced(function* (transcript: string) {
    const { mtime, size } = yield* fs.stat(transcript);
    const changed = Option.match(mtime, { onNone: () => "", onSome: (date) => date.getTime() });
    const stamp = `${size} ${changed}`;
    const known = schedules.get(transcript);
    if (known?.stamp === stamp) return known.lines;
    const found = yield* runner.run({
      command: "grep",
      args: ["-a", "-F", ...SCHEDULE_MARKS.flatMap((mark) => ["-e", mark]), "--", transcript],
      timeout: "10 seconds",
    });
    if (found.code !== 0 && found.code !== 1) {
      return yield* new ScheduleReadError({ code: found.code });
    }
    schedules.delete(transcript);
    schedules.set(transcript, { stamp, lines: found.stdout });
    for (const old of schedules.keys()) {
      if (schedules.size <= KEPT_SCHEDULES) break;
      schedules.delete(old);
    }
    return found.stdout;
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
    const nowMs = yield* Clock.currentTimeMillis;
    const sinceMs = nowMs - HELPER_QUIET_MS;
    const projects = path.join(configDirectory, "projects");
    if (!(yield* fs.exists(projects))) return false;
    for (const project of yield* fs.readDirectory(projects)) {
      // Finder keeps a .DS_Store file between the folders.
      if ((yield* fs.stat(path.join(projects, project))).type !== "Directory") continue;
      if (yield* helperWroteAfter(path.join(projects, project, sessionId, "subagents"), sinceMs)) {
        return true;
      }
      const transcript = path.join(projects, project, `${sessionId}.jsonl`);
      if (!(yield* fs.exists(transcript))) continue;
      if (hasPendingSchedule(yield* scheduleLines(transcript), nowMs)) return true;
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

  const check = Effect.fnUntraced(function* (records: ReadonlyArray<SavedRecord>) {
    if (records.length === 0) return [];
    const startTimes = yield* runner
      .run({
        command: "ps",
        args: ["-o", "pid=,lstart=", "-p", records.map(({ pid }) => pid).join(",")],
        env: { TZ: "UTC", LC_ALL: "C" },
        timeout: "5 seconds",
      })
      .pipe(
        Effect.map(({ stdout }) => parseStartTimes(stdout)),
        Effect.orElseSucceed(() => null),
      );
    return checkRecords(records, startTimes);
  });

  const readHolders = Effect.fnUntraced(function* (configDirectory: string, sessionId: string) {
    const records = yield* readRecords(configDirectory);
    return records === null ? null : yield* check(otherHolders(records, sessionId));
  });

  const read: NativeSessionHolds["Service"]["read"] = Effect.fn("NativeSessionHolds.read")(
    function* ({ configDirectory, sessionId }) {
      const records = yield* readHolders(configDirectory, sessionId).pipe(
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
    const others = yield* readHolders(input.configDirectory, input.sessionId).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (others === null) return { status: "unknown" } as const;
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
    const holders = yield* readHolders(input.configDirectory, input.sessionId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the open sessions of Claude.", { cause }).pipe(
          Effect.as(null),
        ),
      ),
    );
    if (holders === null) return { status: "unknown" };
    const pids = holders.flatMap(({ pid, verified }) => (verified ? [pid] : []));
    return (yield* stopAndWait(pids)) ? yield* readAfterStop(input) : { status: "open" };
  });

  const readRefreshable = Effect.fnUntraced(function* (configDirectory: string) {
    const records =
      (yield* readRecords(configDirectory).pipe(Effect.orElseSucceed(() => null))) ?? [];
    const ownSessions = new Set(
      records.flatMap((record) =>
        OWN_ENTRYPOINT.test(record.entrypoint ?? "") ? [record.sessionId] : [],
      ),
    );
    return records.filter(
      (record) => isIdleInDesktop(record) && !ownSessions.has(record.sessionId),
    );
  });

  const refresh: NativeSessionHolds["Service"]["refresh"] = Effect.fn("NativeSessionHolds.refresh")(
    function* ({ configDirectory, lastWrites }) {
      const candidates = yield* readRefreshable(configDirectory);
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
        // The owner can write in the Claude app during the checks above, so read it again.
        const latest = (yield* readRefreshable(configDirectory)).filter(
          (record) => record.pid === pid && record.sessionId === sessionId,
        );
        const [holder] = yield* check(staleHolders(latest, finished));
        if (holder?.verified !== true || !isSettled(holder, yield* Clock.currentTimeMillis)) {
          continue;
        }
        yield* processes.stop(pid);
        stopped += 1;
      }
      return stopped;
    },
  );

  return NativeSessionHolds.of({ read, inspect, release, takeOver, refresh });
});

export const layer = Layer.effect(NativeSessionHolds, make(hostProcesses));
