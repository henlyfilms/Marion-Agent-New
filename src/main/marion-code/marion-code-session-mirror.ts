import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import type { CoderSessionObserver, ObservedCoderSession } from "../coder-relay";
import type { MarionCodeConnection } from "./marion-code-service";

const logger = createMarionLogger("marion-code-mirror");

export const OBSERVED_SESSIONS_PATH = "/api/marion-agent/observed-sessions";
const SYNC_INTERVAL_MS = 3_000;
const REQUEST_TIMEOUT_MS = 10_000;
const SESSION_LIMIT = 50;
const FINISHED_ATTEMPT_LIMIT = 20;
const TITLE_LIMIT = 120;

type MirrorState = "running" | "finished";
type MirrorReply = "observed" | "pending" | "owned-elsewhere" | "dismissed";

interface MirroredSession {
  readonly provider: ObservedCoderSession["provider"];
  readonly sessionId: string;
  readonly folder: string;
  readonly title: string;
  readonly runs: Set<string>;
  sentState: MirrorState | null;
  settled: boolean;
  finishedAttempts: number;
  failing: boolean;
}

export interface MarionCodeSessionMirrorOptions {
  readonly connection: () => Effect.Effect<MarionCodeConnection | null>;
  readonly title?: ((session: ObservedCoderSession) => string) | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly intervalMs?: number | undefined;
}

export function observedSessionTitle(agentName: string | null, prompt: string): string {
  const firstLine =
    prompt
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const title = agentName ? `${agentName}: ${firstLine}` : firstLine;
  return (title.length > TITLE_LIMIT ? `${title.slice(0, TITLE_LIMIT - 1)}…` : title).trim();
}

function decodeReply(value: unknown): MirrorReply | null {
  if (!isDynamicRecord(value) || !isString(value.status)) return null;
  switch (value.status) {
    case "observed":
    case "pending":
    case "owned-elsewhere":
    case "dismissed":
      return value.status;
    default:
      return null;
  }
}

export class MarionCodeSessionMirror implements CoderSessionObserver {
  readonly #options: MarionCodeSessionMirrorOptions;
  readonly #fetch: typeof fetch;
  readonly #intervalMs: number;
  readonly #sessions = new Map<string, MirroredSession>();
  readonly #runSessions = new Map<string, string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #syncing: Promise<void> | null = null;
  #again = false;
  #disposed = false;

  constructor(options: MarionCodeSessionMirrorOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  }

  started(session: ObservedCoderSession): void {
    if (this.#disposed) return;
    const key = `${session.provider}:${session.sessionId}`;
    const existing = this.#sessions.get(key);
    if (existing) {
      existing.runs.add(session.runId);
      existing.settled = false;
      existing.finishedAttempts = 0;
    } else {
      this.#evict();
      this.#sessions.set(key, {
        provider: session.provider,
        sessionId: session.sessionId,
        folder: session.folder,
        title: this.#options.title?.(session) ?? observedSessionTitle(null, session.prompt),
        runs: new Set([session.runId]),
        sentState: null,
        settled: false,
        finishedAttempts: 0,
        failing: false,
      });
    }
    this.#runSessions.set(session.runId, key);
    this.#schedule();
  }

  finished(runId: string): void {
    const key = this.#runSessions.get(runId);
    this.#runSessions.delete(runId);
    if (key === undefined) return;
    this.#sessions.get(key)?.runs.delete(runId);
    this.#schedule();
  }

  ready(): void {
    if (this.#sessions.size > 0) this.#schedule();
  }

  sessions(): ReadonlyArray<{ readonly sessionId: string; readonly state: MirrorState; readonly settled: boolean }> {
    return [...this.#sessions.values()].map((session) => ({
      sessionId: session.sessionId,
      state: session.runs.size > 0 ? "running" : "finished",
      settled: session.settled,
    }));
  }

  sync(): Effect.Effect<void> {
    return Effect.promise(() => this.#syncOnce());
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    this.#sessions.clear();
    this.#runSessions.clear();
  }

  #evict(): void {
    while (this.#sessions.size >= SESSION_LIMIT) {
      const finished = [...this.#sessions.entries()].find(([, session]) => session.runs.size === 0);
      const oldest = finished ?? this.#sessions.entries().next().value;
      if (!oldest) return;
      this.#sessions.delete(oldest[0]);
    }
  }

  #schedule(): void {
    if (this.#disposed) return;
    void this.#syncOnce();
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => void this.#syncOnce(), this.#intervalMs);
    this.#timer.unref?.();
  }

  #syncOnce(): Promise<void> {
    if (this.#syncing) {
      this.#again = true;
      return this.#syncing;
    }
    const run = Effect.runPromise(this.#syncAll()).finally(() => {
      this.#syncing = null;
      if (this.#again && !this.#disposed) {
        this.#again = false;
        void this.#syncOnce();
      }
    });
    this.#syncing = run;
    return run;
  }

  #syncAll(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (this.#sessions.size === 0) {
        this.#stopTimer();
        return;
      }
      const connection = yield* this.#options.connection();
      if (connection === null) return;
      for (const [key, session] of [...this.#sessions.entries()]) {
        const state: MirrorState = session.runs.size > 0 ? "running" : "finished";
        if (session.settled && state === session.sentState) {
          if (state === "finished") this.#sessions.delete(key);
          continue;
        }
        const reply = yield* this.#post(connection, session, state);
        if (reply === null) {
          if (state === "finished") this.#giveUpLater(key, session);
          continue;
        }
        if (reply === "pending") {
          if (state === "finished") this.#giveUpLater(key, session);
          continue;
        }
        session.sentState = state;
        if (reply !== "observed") session.settled = true;
        if (state === "finished") this.#sessions.delete(key);
      }
      if (this.#sessions.size === 0) this.#stopTimer();
    });
  }

  #giveUpLater(key: string, session: MirroredSession): void {
    session.finishedAttempts += 1;
    if (session.finishedAttempts < FINISHED_ATTEMPT_LIMIT) return;
    logger.warn("Marion Code did not take a finished coder session.", { provider: session.provider });
    this.#sessions.delete(key);
  }

  #stopTimer(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  #post(
    connection: MarionCodeConnection,
    session: MirroredSession,
    state: MirrorState,
  ): Effect.Effect<MirrorReply | null> {
    const body = JSON.stringify({
      provider: session.provider === "claude" ? "claudeAgent" : "codex",
      providerSessionId: session.sessionId,
      cwd: session.folder,
      ...(session.title ? { title: session.title } : {}),
      state,
    });
    return Effect.tryPromise({
      try: async (signal) => {
        const response = await this.#fetch(`${connection.baseUrl}${OBSERVED_SESSIONS_PATH}`, {
          method: "POST",
          headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        if (!response.ok) throw new Error(`Marion Code answered ${response.status}.`);
        return decodeReply(await response.json());
      },
      catch: (error) => error,
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          session.failing = false;
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          if (!session.failing)
            logger.warn("Could not send a coder session to Marion Code.", {
              provider: session.provider,
              error: toLogValue(error),
            });
          session.failing = true;
          return null;
        }),
      ),
    );
  }
}
