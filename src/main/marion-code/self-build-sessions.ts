import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { AGENT_REASONING_EFFORTS } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { MARION_CODE_PROVIDERS } from "../../backend/agent/coder-relay-rules";
import {
  SELF_BUILD_PROVIDERS,
  type SelfBuildMove,
  type SelfBuildProvider,
  type SelfBuildSession,
  type SelfBuildSessionSink,
  type SelfBuildTranscriptMessage,
  type SelfBuildTurn,
} from "../../backend/agent/self-build-runs";
import type { MarionCodeConnection } from "./marion-code-service";

const logger = createMarionLogger("self-build-sessions");

const OBSERVED_SESSIONS_PATH = "/api/marion-agent/observed-sessions";
export const SELF_BUILD_SESSIONS_FILE = "marion-code-self-build-sessions-v1.json";
const OBSERVED_THREAD_PREFIX = "marion-agent:";
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/u;
const HEARTBEAT_MS = 10_000;
const PROGRESS_MIN_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;
const SESSION_LIMIT = 50;
const FINISHED_ATTEMPT_LIMIT = 20;
const TITLE_LIMIT = 200;

type RegistrationState = "running" | "finished";
type RegistrationReply = "observed" | "pending" | "owned-elsewhere" | "dismissed" | "continued";

interface Registration {
  session: SelfBuildSession;
  messages: readonly SelfBuildTranscriptMessage[];
  state: RegistrationState;
  attempts: number;
}

interface SelfBuildSessionsOptions {
  readonly connection: () => Effect.Effect<MarionCodeConnection | null>;
  readonly path: string;
  readonly fetch?: typeof fetch | undefined;
  readonly heartbeatMs?: number | undefined;
}

function observedSessionId(sessionId: string): string {
  return SESSION_ID_PATTERN.test(sessionId)
    ? sessionId
    : createHash("sha256").update(sessionId).digest("hex").slice(0, 40);
}

function selfBuildThreadId(provider: SelfBuildProvider, sessionId: string): string {
  return `${OBSERVED_THREAD_PREFIX}${MARION_CODE_PROVIDERS[provider].instanceId}:${observedSessionId(sessionId)}`;
}

function decodeReply(value: unknown): RegistrationReply | null {
  if (!isDynamicRecord(value) || !isString(value.status)) return null;
  switch (value.status) {
    case "observed":
    case "pending":
    case "owned-elsewhere":
    case "dismissed":
    case "continued":
      return value.status;
    default:
      return null;
  }
}

function decodeMessage(value: unknown): SelfBuildTranscriptMessage | null {
  if (!isDynamicRecord(value) || !isString(value.text) || !isString(value.createdAt)) return null;
  if (value.role !== "user" && value.role !== "assistant") return null;
  return { role: value.role, text: value.text, createdAt: value.createdAt };
}

function decodeTurn(value: unknown): SelfBuildTurn | null {
  if (
    !isDynamicRecord(value) ||
    !isString(value.agentId) ||
    !isString(value.publicThreadId) ||
    !isString(value.turnId) ||
    !isString(value.startedAt)
  )
    return null;
  return {
    agentId: value.agentId,
    publicThreadId: value.publicThreadId,
    turnId: value.turnId,
    startedAt: value.startedAt,
  };
}

function turnMessages(
  messages: readonly SelfBuildTranscriptMessage[],
  turn: SelfBuildTurn,
): SelfBuildTranscriptMessage[] {
  return messages.filter((message) => message.createdAt >= turn.startedAt);
}

function decodeRegistration(value: unknown): Registration | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.session) || !Array.isArray(value.messages)) return null;
  const session = value.session;
  const provider = SELF_BUILD_PROVIDERS.find((candidate) => candidate === session.provider);
  if (
    provider === undefined ||
    !isString(session.runId) ||
    !isString(session.sessionId) ||
    !isString(session.cwd) ||
    !isString(session.repository) ||
    !isString(session.title) ||
    (session.model !== null && !isString(session.model))
  )
    return null;
  return {
    session: {
      runId: session.runId,
      provider,
      sessionId: session.sessionId,
      turn: decodeTurn(session.turn),
      cwd: session.cwd,
      repository: session.repository,
      title: session.title,
      model: session.model,
      effort: AGENT_REASONING_EFFORTS.find((effort) => effort === session.effort) ?? null,
    },
    messages: value.messages.flatMap((message) => {
      const decoded = decodeMessage(message);
      return decoded === null ? [] : [decoded];
    }),
    state: "finished",
    attempts: 0,
  };
}

function parseEntries(text: string): unknown[] {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    logger.warn("The self-build sessions file for Marion Code is not valid.", toLogValue(error));
    return [];
  }
}

export class SelfBuildSessions implements SelfBuildSessionSink {
  readonly #options: SelfBuildSessionsOptions;
  readonly #fetch: typeof fetch;
  readonly #registrations = new Map<string, Registration>();
  readonly #heartbeats = new Map<string, ReturnType<typeof setInterval>>();
  readonly #waitingSends = new Set<string>();
  readonly #lastSent = new Map<string, number>();
  readonly #moveListeners: Array<(move: SelfBuildMove) => void> = [];
  #queue: Promise<void> = Promise.resolve();
  #failing = false;
  #disposed = false;

  constructor(options: SelfBuildSessionsOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
  }

  async load(): Promise<void> {
    const text = await readFile(this.#options.path, "utf8").catch((error: unknown) => {
      if (isDynamicRecord(error) && error.code === "ENOENT") return null;
      logger.warn("Could not read the self-build sessions for Marion Code.", toLogValue(error));
      return null;
    });
    if (text === null) return;
    for (const entry of parseEntries(text)) {
      const registration = decodeRegistration(entry);
      if (registration) this.#registrations.set(registration.session.runId, registration);
    }
  }

  threadIdFor(provider: SelfBuildProvider, sessionId: string): string {
    return selfBuildThreadId(provider, sessionId);
  }

  onMoved(listener: (move: SelfBuildMove) => void): void {
    this.#moveListeners.push(listener);
  }

  started(session: SelfBuildSession, messages: readonly SelfBuildTranscriptMessage[]): void {
    if (this.#disposed) return;
    this.#evict();
    this.#registrations.set(session.runId, { session, messages, state: "running", attempts: 0 });
    this.#keepSending(session.runId);
    this.#persist();
    this.#send(session.runId);
  }

  progress(runId: string, messages: readonly SelfBuildTranscriptMessage[]): void {
    const registration = this.#registrations.get(runId);
    if (registration?.state !== "running") return;
    registration.messages = this.#own(registration, messages);
    if (Date.now() - (this.#lastSent.get(runId) ?? 0) >= PROGRESS_MIN_MS) this.#send(runId);
  }

  finished(runId: string, messages: readonly SelfBuildTranscriptMessage[]): void {
    const registration = this.#registrations.get(runId);
    if (!registration) return;
    registration.messages = this.#own(registration, messages);
    registration.state = "finished";
    this.#keepSending(runId);
    this.#persist();
    this.#send(runId);
  }

  ready(): void {
    for (const runId of this.#registrations.keys()) {
      this.#keepSending(runId);
      this.#send(runId);
    }
  }

  pending(): ReadonlyArray<{ readonly runId: string; readonly state: RegistrationState }> {
    return [...this.#registrations.values()].map(({ session, state }) => ({ runId: session.runId, state }));
  }

  idle(): Promise<void> {
    return this.#queue;
  }

  dispose(): void {
    this.#disposed = true;
    for (const runId of [...this.#heartbeats.keys()]) this.#stopHeartbeat(runId);
  }

  #own(
    registration: Registration,
    messages: readonly SelfBuildTranscriptMessage[],
  ): readonly SelfBuildTranscriptMessage[] {
    const { turn } = registration.session;
    return turn !== null && this.#movedSession(registration.session, turn) ? turnMessages(messages, turn) : messages;
  }

  #movedSession(session: SelfBuildSession, turn: SelfBuildTurn): boolean {
    return session.sessionId.endsWith(`:${turn.turnId}`);
  }

  #move(runId: string, registration: Registration): void {
    const { session } = registration;
    const { turn } = session;
    if (turn === null || this.#movedSession(session, turn)) {
      logger.warn("Marion Code refused a self-build turn that cannot move to its own thread.", {
        provider: session.provider,
      });
      this.#forget(runId);
      this.#persist();
      return;
    }
    const moved: SelfBuildSession = { ...session, sessionId: `${session.sessionId}:${turn.turnId}` };
    registration.session = moved;
    registration.messages = turnMessages(registration.messages, turn);
    registration.attempts = 0;
    this.#persist();
    const move: SelfBuildMove = {
      session: moved,
      turn,
      threadId: selfBuildThreadId(moved.provider, moved.sessionId),
    };
    if (this.#moveListeners.length === 0)
      logger.warn("No work card follows a self-build turn that moved to its own thread.", {
        provider: session.provider,
      });
    for (const listener of this.#moveListeners) listener(move);
    this.#send(runId);
  }

  #keepSending(runId: string): void {
    if (this.#disposed || this.#heartbeats.has(runId)) return;
    const heartbeat = setInterval(() => this.#send(runId), this.#options.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref?.();
    this.#heartbeats.set(runId, heartbeat);
  }

  #stopHeartbeat(runId: string): void {
    const heartbeat = this.#heartbeats.get(runId);
    if (heartbeat !== undefined) clearInterval(heartbeat);
    this.#heartbeats.delete(runId);
  }

  #evict(): void {
    while (this.#registrations.size >= SESSION_LIMIT) {
      const finished = [...this.#registrations.values()].find((entry) => entry.state === "finished");
      const oldest = finished ?? this.#registrations.values().next().value;
      if (!oldest) return;
      logger.warn("Marion Code did not take an old self-build session.", { provider: oldest.session.provider });
      this.#forget(oldest.session.runId);
    }
  }

  #forget(runId: string): void {
    this.#stopHeartbeat(runId);
    this.#registrations.delete(runId);
    this.#lastSent.delete(runId);
  }

  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch((error: unknown) => {
      logger.warn("A self-build session update for Marion Code failed.", toLogValue(error));
    });
  }

  #persist(): void {
    this.#enqueue(async () => {
      const entries = [...this.#registrations.values()].map(({ session, messages }) => ({ session, messages }));
      await mkdir(dirname(this.#options.path), { recursive: true });
      const temporary = `${this.#options.path}.tmp`;
      await writeFile(temporary, JSON.stringify(entries), { mode: 0o600 });
      await rename(temporary, this.#options.path);
    });
  }

  #send(runId: string): void {
    if (this.#waitingSends.has(runId)) return;
    this.#waitingSends.add(runId);
    this.#enqueue(async () => {
      this.#waitingSends.delete(runId);
      const registration = this.#registrations.get(runId);
      if (!registration || this.#disposed) return;
      const state = registration.state;
      const connection = await Effect.runPromise(this.#options.connection());
      if (connection === null) return;
      this.#lastSent.set(runId, Date.now());
      const reply = await this.#post(connection, registration, state);
      if (this.#registrations.get(runId) !== registration) return;
      if (reply === "continued") {
        this.#move(runId, registration);
        return;
      }
      if (reply === "owned-elsewhere" || reply === "dismissed") {
        this.#forget(runId);
        this.#persist();
        return;
      }
      if (state !== "finished" || registration.state !== "finished") return;
      if (reply === "observed") {
        this.#forget(runId);
        this.#persist();
        return;
      }
      registration.attempts += 1;
      if (registration.attempts < FINISHED_ATTEMPT_LIMIT) return;
      logger.warn("Marion Code did not take a finished self-build session.", {
        provider: registration.session.provider,
      });
      this.#forget(runId);
      this.#persist();
    });
  }

  async #post(
    connection: MarionCodeConnection,
    registration: Registration,
    state: RegistrationState,
  ): Promise<RegistrationReply | null> {
    const { session } = registration;
    const { effortOption, instanceId } = MARION_CODE_PROVIDERS[session.provider];
    const body = JSON.stringify({
      provider: instanceId,
      providerSessionId: observedSessionId(session.sessionId),
      cwd: session.cwd,
      projectRoot: session.repository,
      ...(session.model ? { model: session.model.slice(0, TITLE_LIMIT) } : {}),
      ...(effortOption !== null && session.effort !== null
        ? { modelOptions: [{ id: effortOption, value: session.effort }] }
        : {}),
      ...(session.title.trim() ? { title: session.title.trim().slice(0, TITLE_LIMIT) } : {}),
      messages: registration.messages,
      state,
      ...(session.turn === null ? {} : { turnStartedAt: session.turn.startedAt }),
    });
    try {
      const response = await this.#fetch(`${connection.baseUrl}${OBSERVED_SESSIONS_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Marion Code answered ${response.status}.`);
      const reply = decodeReply(await response.json());
      this.#failing = false;
      return reply;
    } catch (error) {
      if (!this.#failing)
        logger.warn("Could not send a self-build session to Marion Code.", {
          provider: session.provider,
          error: toLogValue(error),
        });
      this.#failing = true;
      return null;
    }
  }
}
