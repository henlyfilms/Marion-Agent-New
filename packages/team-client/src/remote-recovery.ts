import { sourceText } from "@openbot/i18n/source";
import { errorReference } from "@openbot/user-errors/reference";
import { Effect, Result, Schema } from "effect";
import { runTeamEffect } from "./effect-boundary";

class RemoteRecoveryError extends Schema.TaggedError<RemoteRecoveryError>()("RemoteRecoveryError", {
  message: Schema.String,
  reference: Schema.optional(Schema.NullOr(Schema.String)),
}) {}

const recoveryCall = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (error) =>
      new RemoteRecoveryError({
        message: error instanceof Error ? error.message : sourceText("error.remote.operationFailed"),
        reference: errorReference(error),
      }),
  });

const REMOTE_RETRY_DELAYS_MS = [500, 1_200, 2_700, 4_800] as const;
const REMOTE_RETRY_LIMIT = REMOTE_RETRY_DELAYS_MS.length + 1;
const REMOTE_RETRY_COOLDOWN_MS = 15_000;
const REMOTE_RETRY_COOLDOWN_MAX_MS = 5 * 60_000;
const REMOTE_RETRY_JITTER = 0.2;

function remoteCooldown(cooldowns: number): number {
  return Math.min(REMOTE_RETRY_COOLDOWN_MS * 2 ** cooldowns, REMOTE_RETRY_COOLDOWN_MAX_MS);
}

function remoteRetryDelay(attempt: number, cooldowns = 0): number {
  const delay = REMOTE_RETRY_DELAYS_MS[Math.max(0, attempt - 1)] ?? remoteCooldown(cooldowns);
  return Math.round(delay * (1 + REMOTE_RETRY_JITTER * Math.random()));
}

export interface RemoteRecoveryStatus {
  phase: "connecting" | "waiting" | "cooldown" | "online" | "suspended";
  attempt: number;
  remainingSeconds: number;
}

export function createRemoteConnectionRecovery(
  connect: (check: boolean) => Promise<void>,
  onError: (error: unknown) => void,
  onStatus: (status: RemoteRecoveryStatus) => void = () => {},
  startingRetryDelay: () => number | null = () => null,
) {
  let active = false;
  let disposed = false;
  let running = false;
  let online = false;
  let suspended = false;
  let retryRequested = false;
  let refreshRequested = false;
  let interrupted = false;
  let checking = false;
  let checkOnReturn = false;
  let attempt = 0;
  let cooldowns = 0;
  let retryAt: number | null = null;
  let retryDelay: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancelTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function startRun() {
    void runTeamEffect(run());
  }

  function scheduleRetry(start: () => void = startRun) {
    if (disposed || suspended) return;
    const startingDelay = startingRetryDelay();
    retryAt ??= Date.now() + (startingDelay ?? retryDelay ?? remoteRetryDelay(attempt, cooldowns));
    if (startingDelay !== null) retryAt = Math.min(retryAt, Date.now() + startingDelay);
    retryDelay = null;
    if (!active) return;
    const remaining = Math.max(0, retryAt - Date.now());
    if (remaining === 0 && !running) {
      retryAt = null;
      if (attempt >= REMOTE_RETRY_LIMIT) {
        attempt = 0;
        cooldowns += 1;
      }
      start();
      return;
    }
    onStatus({
      phase: attempt >= REMOTE_RETRY_LIMIT ? "cooldown" : "waiting",
      attempt,
      remainingSeconds: Math.ceil(remaining / 1000),
    });
    if (timer !== null || remaining === 0) return;
    timer = setTimeout(
      () => {
        timer = null;
        scheduleRetry();
      },
      Math.min(1000, remaining),
    );
  }

  const run = Effect.fn("RemoteRecovery.run")(function* () {
    while (yield* attemptOnce()) {}
  });

  const attemptOnce = Effect.fn("RemoteRecovery.attempt")(function* () {
    if (!active || disposed || running || suspended) return false;
    let again = false;
    cancelTimer();
    running = true;
    const checkingConnection = online;
    checking = checkingConnection;
    const check = checkOnReturn && checkingConnection;
    checkOnReturn = false;
    retryRequested = false;
    refreshRequested = false;
    interrupted = false;
    attempt += 1;
    retryDelay = remoteRetryDelay(attempt, cooldowns);
    if (!online) onStatus({ phase: "connecting", attempt, remainingSeconds: Math.ceil(retryDelay / 1000) });
    yield* Effect.gen(function* () {
      const result = yield* recoveryCall(() => connect(check)).pipe(Effect.result);
      if (Result.isFailure(result)) {
        const error = result.failure;
        if (error instanceof Error && error.message === sourceText("error.remote.appInBackground")) {
          interrupted = true;
          retryRequested = false;
          retryAt = null;
          return;
        }
        if (active) {
          online = false;
          if (!disposed) onError(error);
        }
        retryRequested = true;
        if (checkingConnection) {
          attempt = 0;
          cooldowns = 0;
          retryAt = Date.now();
        }
        scheduleRetry();
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          running = false;
          if (!disposed && !suspended && active) {
            if (refreshRequested) {
              retryAt = null;
              again = true;
            } else if (retryRequested)
              scheduleRetry(() => {
                again = true;
              });
            else if (interrupted) again = true;
            else {
              online = true;
              attempt = 0;
              cooldowns = 0;
              retryAt = null;
              onStatus({ phase: "online", attempt: 0, remainingSeconds: 0 });
            }
          }
        }),
      ),
    );
    return again;
  });

  return {
    setActive(value: boolean) {
      if (active === value || disposed) return;
      active = value;
      cancelTimer();
      if (!active && running) {
        interrupted = true;
      }
      if (active) {
        suspended = false;
        if (running) return;
        else if (retryAt !== null) scheduleRetry();
        else {
          checkOnReturn = online && !refreshRequested;
          startRun();
        }
      }
    },
    offline(error?: unknown) {
      if (disposed) return;
      online = false;
      checkOnReturn = false;
      if (error !== undefined) onError(error);
      retryRequested = true;
      if (retryAt === null && (!running || checking)) {
        if (running) attempt = 0;
        retryAt = Date.now();
      }
      scheduleRetry();
    },
    networkRestored() {
      if (disposed || suspended || online || running || retryAt === null) return;
      retryAt = null;
      attempt = 0;
      cooldowns = 0;
      cancelTimer();
      if (active) startRun();
    },
    suspend(error?: unknown) {
      if (disposed) return;
      online = false;
      suspended = true;
      retryRequested = false;
      retryAt = null;
      cancelTimer();
      if (error !== undefined) onError(error);
      onStatus({ phase: "suspended", attempt: 0, remainingSeconds: 0 });
    },
    refresh() {
      if (disposed) return;
      checkOnReturn = false;
      suspended = false;
      retryAt = null;
      attempt = 0;
      cooldowns = 0;
      cancelTimer();
      if (running || !active) refreshRequested = true;
      else startRun();
    },
    resetBackoff() {
      if (disposed || suspended) return;
      attempt = 0;
      cooldowns = 0;
      retryDelay = null;
      if (retryAt === null) return;
      if (running) {
        retryAt = Math.min(retryAt, Date.now() + remoteRetryDelay(0));
        return;
      }
      retryAt = null;
      cancelTimer();
      if (active) startRun();
    },
    dispose() {
      disposed = true;
      cancelTimer();
    },
  };
}
