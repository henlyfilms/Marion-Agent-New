import {
  ChatMoveEnd,
  type ChatMoveLeft,
  type ChatMovePhase,
  type ChatMovePreview,
  ChatMoveProgress,
  type ChatMoveRequest,
  type DesktopSshEnvironmentTarget,
  ProjectId,
  type ThreadId,
} from "@marion-code/contracts";
import { targetConnectionKey } from "@marion-code/ssh/command";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { flushCommits } from "../../persistence/durable.ts";
import * as MarionServers from "../MarionServers.ts";
import * as ChatMove from "./ChatMove.ts";
import { type ChatMoveConnection, makeRemoteSide, openConnection } from "./chatMoveHttp.ts";
import { ChatMoveArrival, ChatMoveError, type ChatMoveManifest } from "./chatMovePackage.ts";
import type {
  ChatMoveCheck,
  ChatMoveDestination,
  ChatMoveSide,
  ChatMoveStatus,
} from "./chatMoveSide.ts";

/** The computers that a move can go between. */
export class ChatMoveSides extends Context.Service<
  ChatMoveSides,
  {
    readonly here: ChatMoveSide & Pick<ChatMove.ChatMove["Service"], "follow">;
    readonly there: (target: DesktopSshEnvironmentTarget) => ChatMoveSide;
  }
>()("marion-code/servers/move/ChatMoveBroker/ChatMoveSides") {}

/** This Mac leads every move, also one between two other computers. */
export class ChatMoveBroker extends Context.Service<
  ChatMoveBroker,
  {
    readonly preview: (request: ChatMoveRequest) => Effect.Effect<ChatMovePreview, ChatMoveError>;
    /** Starts the move and answers at once; `status` tells how it goes. */
    readonly begin: (request: ChatMoveRequest) => Effect.Effect<ChatMoveProgress, ChatMoveError>;
    /** The last move of this chat, or null. */
    readonly status: (threadId: ThreadId) => Effect.Effect<ChatMoveProgress | null, ChatMoveError>;
    readonly cancel: (moveId: string) => Effect.Effect<ChatMoveProgress, ChatMoveError>;
    /** Opens the chat on this Mac although the other computer does not say if it has it. */
    readonly openHere: (moveId: string) => Effect.Effect<ChatMoveProgress, ChatMoveError>;
    /** Moves that ended while no window was there to tell the owner. */
    readonly ended: () => Effect.Effect<ReadonlyArray<ChatMoveProgress>, ChatMoveError>;
    readonly told: (moveId: string) => Effect.Effect<void, ChatMoveError>;
    /** Goes on with the moves that a restart cut off. */
    readonly start: () => Effect.Effect<void>;
  }
>()("marion-code/servers/move/ChatMoveBroker") {}

const Move = Schema.Struct({
  from: ChatMoveEnd,
  to: ChatMoveEnd,
  projectId: Schema.NullOr(ProjectId),
  progress: ChatMoveProgress,
  arrival: Schema.NullOr(ChatMoveArrival),
  /** The owner opened the chat on this Mac without the answer of the other computer. */
  opensHere: Schema.optionalKey(Schema.Boolean),
  /** A window showed how this move ended. */
  told: Schema.optionalKey(Schema.Boolean),
});
type Move = typeof Move.Type;

const decodeMove = Schema.decodeUnknownEffect(Schema.fromJsonString(Move));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeMove = Schema.encodeEffect(Schema.fromJsonString(Move));

const refuse = (reason: ChatMoveError["reason"], message: string) =>
  new ChatMoveError({ reason, message });

const ENDED = new Set<ChatMovePhase>(["done", "failed", "cancelled"]);
const WAITS_FOR_ANSWER = new Set<ChatMovePhase>(["committing", "undoing"]);
const CAN_CANCEL = new Set<ChatMovePhase>(["preparing", "sending"]);

/** Only for a chat that was on this Mac. A chat on another computer opens when that one answers. */
const isUntold = ({ progress, told }: Move) => ENDED.has(progress.phase) && told !== true;

/** A computer that places files for longer than this counts as away, so the owner gets a way out. */
const LONGEST_PLACING_MS = 30 * 60_000;

const canOpenHere = ({ from, progress }: Move) =>
  from === null && progress.waiting && WAITS_FOR_ANSWER.has(progress.phase);

const stored = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ChatMoveError, R> =>
  effect.pipe(
    Effect.tapError((cause) => Effect.logWarning("chat-move.not-stored", { cause })),
    Effect.mapError(() => refuse("failed", "Marion could not write down the move.")),
  );

/** A step that broke ends like one that failed, so that the chat never stays closed. */
const whole = <A>(effect: Effect.Effect<A, ChatMoveError>) =>
  effect.pipe(
    Effect.catchDefect((cause) =>
      Effect.logError("chat-move.broke", { cause }).pipe(
        Effect.andThen(refuse("failed", "Something went wrong. The chat stays where it is.")),
      ),
    ),
  );

/** How long a computer that may be off for good can hold up a chat that it was never given. */
const LAST_QUESTION = Duration.seconds(30);

const waits = Schedule.exponential("1 second", 2).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

/** For steps that a move can do without, because the other computer also settles by itself. */
const aFewTimes = <A, R>(effect: Effect.Effect<A, ChatMoveError, R>) =>
  effect.pipe(Effect.retry({ schedule: waits, times: 3 }));

/** Packing goes on over there while the line is gone, so a few questions may stay unanswered. */
const prepareAgain = <A>(ask: Effect.Effect<A, ChatMoveError>) =>
  ask.pipe(
    Effect.retry({ schedule: waits, times: 2, while: ({ reason }) => reason === "unreachable" }),
  );

const refusal = (check: ChatMoveCheck, there: ChatMoveDestination): ChatMovePreview["blocked"] => {
  if (check.blocked !== null) return check.blocked;
  if (check.place.environmentId === there.place.environmentId) {
    return { reason: "refused", message: "The chat is already on this computer." };
  }
  if (there.copy === "here") {
    return {
      reason: "both-changed",
      message: `${there.place.label} already has an open copy of this chat. Marion never mixes two copies.`,
    };
  }
  if (there.blocked !== null) return there.blocked;
  const tables = new Set([...Object.keys(check.shape), ...Object.keys(there.shape)]);
  return [...tables].some((table) => check.shape[table] !== there.shape[table])
    ? {
        reason: "version",
        message:
          "The two computers have different versions of Marion. Update both, then move the chat.",
      }
    : null;
};

/** The owner saw the check, so the package may not name another chat or another project. */
const isWhatWasAsked = (moveId: string, check: ChatMoveCheck, manifest: ChatMoveManifest) => {
  const { title: _before, ...project } = check.project;
  const { title: _now, ...sent } = manifest.project;
  return (
    manifest.moveId === moveId &&
    manifest.threadId === check.threadId &&
    manifest.work.kind === sent.kind &&
    encodeJson(sent) === encodeJson(project)
  );
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const disk = Context.make(SqlClient.SqlClient, sql).pipe(
    Context.add(FileSystem.FileSystem, yield* FileSystem.FileSystem),
    Context.add(Path.Path, yield* Path.Path),
  );
  const sides = yield* ChatMoveSides;
  const running = yield* FiberMap.make<string>();
  const late = yield* FiberMap.make<string>();
  const moves = new Map<string, Move>();
  const claimed = new Set<ThreadId>();
  const stopping = new Set<string>();

  const sideOf = (end: ChatMoveEnd): ChatMoveSide => (end === null ? sides.here : sides.there(end));

  const store = Effect.fnUntraced(function* (move: Move) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const { moveId, threadId, phase } = move.progress;
    yield* sql`
      INSERT INTO chat_moves (move_id, role, thread_id, state, detail_json, created_at, updated_at)
      VALUES (${moveId}, 'broker', ${threadId}, ${phase}, ${yield* encodeMove(move)}, ${now}, ${now})
      ON CONFLICT (move_id, role) DO UPDATE SET
        state = excluded.state,
        detail_json = excluded.detail_json,
        updated_at = excluded.updated_at
    `;
    const flushed = flushCommits().pipe(Effect.provideContext(disk));
    // The other computer may open the chat only after this Mac surely remembers that it asked.
    if (phase === "committing") yield* flushed;
    else if (phase !== "preparing" && phase !== "sending") {
      yield* flushed.pipe(
        Effect.catch((cause) => Effect.logWarning("chat-move.not-settled", { cause })),
      );
    }
  }, stored);

  /** Changes what `status` tells, without a write to the disk. */
  const show = (moveId: string, change: Partial<ChatMoveProgress>) =>
    Effect.sync(() => {
      const move = moves.get(moveId);
      if (move !== undefined) {
        moves.set(moveId, { ...move, progress: { ...move.progress, ...change } });
      }
    });

  const enter = Effect.fnUntraced(function* (
    moveId: string,
    change: Partial<ChatMoveProgress>,
    arrival?: ChatMoveArrival,
    more: Partial<Pick<Move, "opensHere">> = {},
  ) {
    const before = moves.get(moveId)!;
    const move: Move = {
      ...before,
      ...more,
      arrival: arrival ?? before.arrival,
      progress: { ...before.progress, waiting: false, ...change },
    };
    if (!ENDED.has(move.progress.phase)) {
      moves.set(moveId, move);
      return yield* store(move);
    }
    yield* store(move).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          moves.set(moveId, move);
          claimed.delete(move.progress.threadId);
        }),
      ),
    );
  });

  /** Asks again for as long as the computer does not answer. */
  const untilAnswered = <A>(moveId: string, effect: Effect.Effect<A, ChatMoveError>) =>
    whole(effect).pipe(
      Effect.tapError((error) => show(moveId, { waiting: error.reason === "unreachable" })),
      Effect.retry({ schedule: waits, while: (error) => error.reason === "unreachable" }),
      Effect.tap(() => show(moveId, { waiting: false })),
    );

  /** For the steps that must happen, because the chat stays closed on one computer until then. */
  const untilDone = <A>(moveId: string, effect: Effect.Effect<A, ChatMoveError>) =>
    whole(effect).pipe(
      Effect.tapError(() => show(moveId, { waiting: true })),
      Effect.retry({ schedule: waits, while: (error) => error.reason !== "both-changed" }),
      Effect.tap(() => show(moveId, { waiting: false })),
    );

  const withLate = (progress: ChatMoveProgress, notes: ReadonlyArray<ChatMoveLeft>) => {
    const isNew = (known: ReadonlyArray<ChatMoveLeft>) =>
      notes.filter(({ what }) => !known.some((item) => item.what === what));
    const late = progress.late ?? [];
    return {
      left: [...progress.left, ...isNew(progress.left)],
      late: [...late, ...isNew(late)],
    };
  };

  const finish = Effect.fnUntraced(function* (moveId: string, arrival: ChatMoveArrival) {
    const move = moves.get(moveId)!;
    const { threadId, toLabel } = move.progress;
    yield* enter(
      moveId,
      {
        phase: "finishing",
        error: null,
        arrival: {
          environmentId: arrival.environmentId,
          threadId: arrival.threadId,
          projectId: arrival.projectId,
          root: arrival.root,
          replaced: arrival.replaced,
          replacedIn: arrival.replacedIn,
        },
        ...withLate(move.progress, arrival.notes),
      },
      arrival,
    );
    yield* untilDone(moveId, sideOf(move.from).finish({ moveId, arrival })).pipe(
      Effect.catchIf(
        ({ reason }) => reason === "both-changed",
        ({ message }) =>
          Effect.suspend(() =>
            show(
              moveId,
              withLate(moves.get(moveId)!.progress, [
                { what: "The copy on the first computer", why: message },
              ]),
            ),
          ),
      ),
    );
    if (move.from !== null && move.to !== null) {
      yield* sides.here
        .follow({
          moveId,
          threadId,
          to: { environmentId: arrival.environmentId, label: toLabel },
        })
        .pipe(Effect.ignore);
    }
    yield* enter(moveId, { phase: "done" });
  });

  const keptOlder = ({ toLabel, error }: ChatMoveProgress, { keptIn }: ChatMoveStatus) => {
    if (keptIn === undefined || error === null) return {};
    const message = `${error.message} Some files on ${toLabel} could not be put back. Their older versions are in ${keptIn}.`;
    return { error: { ...error, message } };
  };

  /** Opens the chat where it was, unless the other computer says that it already has it. */
  const undo = Effect.fnUntraced(function* (moveId: string) {
    const move = moves.get(moveId)!;
    const there = yield* untilDone(moveId, sideOf(move.to).cancel({ moveId }));
    if (there.state === "committed" && there.arrival !== null) {
      return yield* finish(moveId, there.arrival);
    }
    yield* untilDone(moveId, sideOf(move.from).release({ moveId }));
    yield* enter(moveId, { phase: "failed", ...keptOlder(moves.get(moveId)!.progress, there) });
  });

  /**
   * Opens the chat on this Mac after a short wait for the other computer, which may have it. Used
   * when that computer was not asked to open the chat, or when the owner does not want to wait.
   */
  const openAgain = Effect.fnUntraced(function* (moveId: string, withoutAnswer?: string) {
    const move = moves.get(moveId)!;
    const there = yield* whole(sideOf(move.to).cancel({ moveId })).pipe(
      aFewTimes,
      Effect.timeoutOption(LAST_QUESTION),
      Effect.orElseSucceed(() => Option.none<ChatMoveStatus>()),
      Effect.map(Option.getOrNull),
    );
    if (there?.state === "committed" && there.arrival !== null) {
      return yield* finish(moveId, there.arrival);
    }
    yield* untilDone(moveId, sideOf(move.from).release({ moveId }));
    const { progress } = moves.get(moveId)!;
    yield* enter(moveId, {
      phase: "failed",
      ...(there !== null
        ? keptOlder(progress, there)
        : withoutAnswer === undefined
          ? {}
          : { error: { reason: "unreachable", message: withoutAnswer } }),
    });
    // The other computer may still place the files, so it must hear that nobody waits for it.
    if (there === null) {
      yield* FiberMap.run(
        late,
        moveId,
        whole(sideOf(move.to).cancel({ moveId })).pipe(
          Effect.retry({ schedule: waits, while: ({ reason }) => reason === "unreachable" }),
          Effect.ignore,
        ),
      );
    }
  });

  const openWithoutAnswer = (moveId: string) => {
    const { toLabel } = moves.get(moveId)!.progress;
    return openAgain(
      moveId,
      `${toLabel} did not answer, so the chat opened on this Mac. If ${toLabel} opened it too, both copies stay. Marion never mixes them.`,
    );
  };

  /** From here only the other computer's answer decides where the chat is. */
  const commit = Effect.fnUntraced(function* (moveId: string) {
    const move = moves.get(moveId)!;
    const landed = yield* Effect.gen(function* () {
      yield* untilAnswered(moveId, sideOf(move.from).seal({ moveId }));
      const ask = sideOf(move.to).commit({
        moveId,
        projectId: move.projectId,
        guarded: move.from !== null,
      });
      let arrival = yield* untilAnswered(moveId, ask);
      const since = yield* Clock.currentTimeMillis;
      while (arrival === null) {
        const isStuck = (yield* Clock.currentTimeMillis) - since > LONGEST_PLACING_MS;
        if (isStuck) yield* show(moveId, { waiting: true });
        yield* Effect.sleep("1 second");
        arrival = yield* untilAnswered(moveId, ask);
      }
      return arrival;
    }).pipe(Effect.result);
    if (landed._tag === "Success") return yield* finish(moveId, landed.success);
    const { reason, message } = landed.failure;
    yield* enter(moveId, { phase: "undoing", error: { reason, message } });
    yield* undo(moveId);
  });

  /** The other computer was never asked to open the chat, so the first copy may open at once. */
  const giveBack = Effect.fnUntraced(function* (
    moveId: string,
    end: Pick<ChatMoveProgress, "phase" | "error">,
  ) {
    const move = moves.get(moveId)!;
    yield* show(moveId, { phase: "undoing", error: end.error });
    yield* Effect.all(
      [
        untilDone(moveId, sideOf(move.from).release({ moveId })),
        sideOf(move.to).cancel({ moveId }).pipe(aFewTimes, Effect.ignore),
      ],
      { concurrency: 2, discard: true },
    );
    yield* enter(moveId, end);
  });

  const send = Effect.fnUntraced(function* (moveId: string) {
    const move = moves.get(moveId)!;
    const { threadId } = move.progress;
    const from = sideOf(move.from);
    const to = sideOf(move.to);
    const check = yield* from.check({ threadId });
    const there = yield* to.describe({
      threadId,
      history: check.history,
      project: check.project,
      projectId: move.projectId,
    });
    const blocked = refusal(check, there);
    if (blocked !== null) return yield* refuse(blocked.reason, blocked.message);
    yield* show(moveId, { title: check.title, toLabel: there.place.label });
    const prepare = from.prepare({ moveId, threadId, to: there.place, known: there.known });
    let manifest = yield* prepareAgain(prepare);
    while (manifest === null) manifest = yield* prepareAgain(prepare);
    if (!isWhatWasAsked(moveId, check, manifest)) {
      return yield* refuse("refused", "Another chat came than the one that was asked for.");
    }
    const known = new Set(check.left.map(({ what }) => what));
    yield* enter(moveId, {
      phase: "sending",
      left: manifest.left,
      late: manifest.left.filter(({ what }) => !known.has(what)),
      totalBytes: manifest.parts.reduce((total, { bytes }) => total + bytes, 0),
    });
    yield* aFewTimes(to.begin({ manifest }));
    let sent = 0;
    for (const part of manifest.parts) {
      yield* aFewTimes(
        Effect.suspend(() => {
          let reached = 0;
          return to.writePart(
            moveId,
            part.name,
            from.readPart(moveId, part.name).pipe(
              Stream.tap((chunk) => {
                reached += chunk.byteLength;
                return show(moveId, { sentBytes: sent + reached });
              }),
            ),
          );
        }),
      );
      sent += part.bytes;
      yield* show(moveId, { sentBytes: sent });
    }
  });

  const run = Effect.fnUntraced(function* (moveId: string) {
    const sent = yield* whole(send(moveId)).pipe(Effect.result);
    if (sent._tag === "Failure") {
      const { reason, message } = sent.failure;
      return yield* giveBack(moveId, { phase: "failed", error: { reason, message } });
    }
    if (stopping.has(moveId)) return;
    const asked = yield* enter(moveId, { phase: "committing" }).pipe(Effect.result);
    if (asked._tag === "Failure") {
      const { reason, message } = asked.failure;
      return yield* giveBack(moveId, { phase: "failed", error: { reason, message } });
    }
    yield* commit(moveId);
  });

  const launch = (moveId: string, work: Effect.Effect<void, ChatMoveError>) =>
    FiberMap.run(
      running,
      moveId,
      work.pipe(
        Effect.catch((error) =>
          show(moveId, { error: { reason: error.reason, message: error.message } }),
        ),
        Effect.catchDefect((cause) => Effect.logError("chat-move.broke", { moveId, cause })),
      ),
    );

  const latest = Effect.fnUntraced(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ move_id: string; detail_json: string }>`
      SELECT move_id, detail_json FROM chat_moves
      WHERE thread_id = ${threadId} AND role = 'broker'
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `;
    if (row === undefined) return null;
    return moves.get(row.move_id) ?? (yield* decodeMove(row.detail_json));
  }, stored);

  return ChatMoveBroker.of({
    preview: Effect.fn("ChatMoveBroker.preview")(function* ({ threadId, from, to, projectId }) {
      const check = yield* sideOf(from).check({ threadId });
      const there = yield* sideOf(to).describe({
        threadId,
        history: check.history,
        project: check.project,
        projectId,
      });
      return {
        title: check.title,
        toLabel: there.place.label,
        blocked: refusal(check, there),
        projectTitle: there.project?.title ?? null,
        left: [
          ...check.left,
          ...check.providers
            .filter((provider) => !there.providers.includes(provider))
            .map((provider) => ({
              what: provider,
              why: `${there.place.label} does not have this account. Set it up there before you go on.`,
            })),
        ],
      };
    }),
    begin: Effect.fn("ChatMoveBroker.begin")(function* (request) {
      const { threadId, from, to, projectId } = request;
      if (claimed.has(threadId)) {
        return yield* refuse("busy", "This chat is already being moved.");
      }
      claimed.add(threadId);
      return yield* Effect.gen(function* () {
        const before = yield* latest(threadId);
        if (before !== null && !ENDED.has(before.progress.phase)) {
          return yield* refuse("busy", "This chat is already being moved.");
        }
        const moveId = yield* random.uuidV4().pipe(stored);
        const move: Move = {
          from,
          to,
          projectId,
          arrival: null,
          progress: {
            moveId,
            threadId,
            title: "",
            toLabel: request.toLabel ?? to?.alias ?? "",
            phase: "preparing",
            waiting: false,
            sentBytes: 0,
            totalBytes: 0,
            left: [],
            error: null,
            arrival: null,
          },
        };
        yield* store(move);
        moves.set(moveId, move);
        yield* launch(moveId, run(moveId));
        return move.progress;
      }).pipe(Effect.onError(() => Effect.sync(() => claimed.delete(threadId))));
    }),
    status: Effect.fn("ChatMoveBroker.status")((threadId) =>
      latest(threadId).pipe(
        Effect.map((move) =>
          move === null
            ? null
            : {
                ...move.progress,
                ...(canOpenHere(move) ? { canOpenHere: true } : {}),
                ...(isUntold(move) ? { untold: true } : {}),
              },
        ),
      ),
    ),
    ended: Effect.fn("ChatMoveBroker.ended")(function* () {
      const rows = yield* sql<{ detail_json: string }>`
        SELECT detail_json FROM chat_moves
        WHERE role = 'broker' AND state IN ('done', 'failed')
          AND json_extract(detail_json, '$.told') IS NOT 1
        ORDER BY updated_at DESC, rowid DESC LIMIT 20
      `;
      const untold = yield* Effect.forEach(rows, (row) => decodeMove(row.detail_json));
      return untold.toReversed().map(({ progress }) => ({ ...progress, untold: true }));
    }, stored),
    told: Effect.fn("ChatMoveBroker.told")(function* (moveId) {
      const [row] = yield* sql<{ detail_json: string }>`
        SELECT detail_json FROM chat_moves WHERE role = 'broker' AND move_id = ${moveId}
      `;
      if (row === undefined) return;
      const move = moves.get(moveId) ?? (yield* decodeMove(row.detail_json));
      if (!isUntold(move)) return;
      const next = { ...move, told: true };
      if (moves.has(moveId)) moves.set(moveId, next);
      yield* sql`
        UPDATE chat_moves SET detail_json = ${yield* encodeMove(next)}
        WHERE role = 'broker' AND move_id = ${moveId}
      `;
    }, stored),
    openHere: Effect.fn("ChatMoveBroker.openHere")(function* (moveId) {
      const move = moves.get(moveId);
      if (move === undefined || !canOpenHere(move)) {
        return yield* refuse("refused", "The chat does not wait for another computer now.");
      }
      yield* FiberMap.remove(running, moveId);
      yield* enter(moveId, { phase: "undoing" }, undefined, { opensHere: true });
      yield* launch(moveId, openWithoutAnswer(moveId));
      return moves.get(moveId)!.progress;
    }, Effect.uninterruptible),
    cancel: Effect.fn("ChatMoveBroker.cancel")(function* (moveId) {
      const move = moves.get(moveId);
      if (move === undefined || ENDED.has(move.progress.phase)) {
        return yield* refuse("cancelled", "This move already ended.");
      }
      if (stopping.has(moveId)) return move.progress;
      if (!CAN_CANCEL.has(move.progress.phase)) {
        return yield* refuse(
          "refused",
          "It is too late to cancel: the other computer is opening the chat.",
        );
      }
      stopping.add(moveId);
      yield* FiberMap.remove(running, moveId);
      const stopped = yield* launch(moveId, giveBack(moveId, { phase: "cancelled", error: null }));
      yield* Fiber.await(stopped).pipe(Effect.interruptible, Effect.timeoutOption("5 seconds"));
      return moves.get(moveId)!.progress;
    }, Effect.uninterruptible),
    start: Effect.fn("ChatMoveBroker.start")(
      function* () {
        const goOn = Effect.fnUntraced(function* (moveId: string, detail: string) {
          const move = yield* decodeMove(detail);
          const { threadId, phase } = move.progress;
          moves.set(moveId, move);
          claimed.add(threadId);
          if (phase === "committing") return yield* launch(moveId, commit(moveId));
          if (phase === "finishing" && move.arrival !== null) {
            return yield* launch(moveId, finish(moveId, move.arrival));
          }
          if (phase === "preparing" || phase === "sending") {
            // The disk keeps the old phase: it says that the other computer was never asked to open it.
            yield* show(moveId, {
              phase: "undoing",
              error: {
                reason: "cancelled",
                message: "Marion closed before the chat had left. It stays where it was.",
              },
            });
            return yield* launch(moveId, openAgain(moveId));
          }
          return yield* launch(
            moveId,
            move.opensHere === true ? openWithoutAnswer(moveId) : undo(moveId),
          );
        });
        const rows = yield* sql<{ move_id: string; detail_json: string }>`
          SELECT move_id, detail_json FROM chat_moves
          WHERE role = 'broker' AND state NOT IN ('done', 'failed', 'cancelled')
        `;
        for (const { move_id: moveId, detail_json: detail } of rows) {
          yield* goOn(moveId, detail).pipe(Effect.ignoreCause({ log: true }));
        }
      },
      Effect.ignoreCause({ log: true }),
    ),
  });
});

export const layerWithoutSides = Layer.effect(ChatMoveBroker, make);

export const layerSides = Layer.effect(
  ChatMoveSides,
  Effect.gen(function* () {
    const servers = yield* MarionServers.MarionServers;
    const client = yield* HttpClient.HttpClient;
    const connections = new Map<string, ChatMoveConnection>();
    const remote = new Map<string, ChatMoveSide>();

    const connect =
      (target: DesktopSshEnvironmentTarget) =>
      (fresh: boolean): Effect.Effect<ChatMoveConnection, ChatMoveError> =>
        Effect.gen(function* () {
          const key = targetConnectionKey(target);
          const known = connections.get(key);
          if (known !== undefined && !fresh) return known;
          const { httpBaseUrl, pairingToken } = yield* servers
            .ensure(target, { issuePairingToken: true })
            .pipe(
              Effect.mapError((error) =>
                refuse(
                  error.problem === null ? "unreachable" : "refused",
                  `${target.alias} cannot be reached. ${error.message}`,
                ),
              ),
            );
          if (pairingToken === null) {
            return yield* refuse("unreachable", `${target.alias} did not let this Mac in.`);
          }
          const connection = yield* openConnection(httpBaseUrl, pairingToken).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
          );
          connections.set(key, connection);
          return connection;
        });

    return ChatMoveSides.of({
      here: yield* ChatMove.ChatMove,
      there: (target) => {
        const key = targetConnectionKey(target);
        const known = remote.get(key);
        if (known !== undefined) return known;
        const side = makeRemoteSide(client, connect(target));
        remote.set(key, side);
        return side;
      },
    });
  }),
);

export const layer = layerWithoutSides.pipe(Layer.provide(layerSides));
