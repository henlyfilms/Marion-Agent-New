import type { MarionLifeOutboxStatus } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { Effect, Result } from "effect";
import { isMarionLifeAck, MarionLifeCallFailed, type MarionLifeValue } from "./marion-life-client";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export const MARION_LIFE_OUTBOX_FILE = "marion-life-outbox-v1.json";

export const OUTBOX_LIMITS = {
  sessionsPerCall: 20,
  batchBytes: 60_000,
  partBytes: 600_000,
  firstRetryMs: 30_000,
  longestRetryMs: 60 * 60_000,
  breakerFirstMs: 60_000,
  breakerLongestMs: 6 * 60 * 60_000,
  keepSentMs: 90 * 24 * 60 * 60_000,
  keepUnsentSessionMs: 30 * 24 * 60 * 60_000,
  rows: 1000,
} as const;

export const SAVE_AGENT_SESSIONS_TOOL = "save_agent_sessions";
export const ARCHIVE_DELETED_ITEM_TOOL = "archive_deleted_item";

export type OutboxKind = "session" | "deleted" | "restored";

export interface OutboxRow {
  id: string;
  kind: OutboxKind;
  payload: unknown;
  parts: unknown[];
  nextPart: number;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  nextAttemptAt: number;
  sentAt: number | null;
  lastError: string | null;
}

export interface OutboxState {
  rows: OutboxRow[];
  lastSentAt: number | null;
}

export type OutboxSend = (tool: string, args: DynamicRecord) => Effect.Effect<MarionLifeValue, MarionLifeCallFailed>;

export interface DrainResult {
  state: OutboxState;
  sent: number;
  dropped: DroppedRows[];
  changed: boolean;
}

export interface DroppedRows {
  tool: string;
  count: number;
  reason: string;
}

export function retryDelayMs(attempts: number): number {
  return Math.min(OUTBOX_LIMITS.longestRetryMs, OUTBOX_LIMITS.firstRetryMs * 2 ** Math.min(attempts, 7));
}

export class OutboxBreaker {
  readonly #tools = new Map<string, { failures: number; openUntil: number }>();

  isOpen(tool: string, now: number): boolean {
    return (this.#tools.get(tool)?.openUntil ?? 0) > now;
  }

  openUntil(tool: string): number | null {
    return this.#tools.get(tool)?.openUntil ?? null;
  }

  failed(tool: string, now: number): void {
    const failures = (this.#tools.get(tool)?.failures ?? 0) + 1;
    const wait = Math.min(
      OUTBOX_LIMITS.breakerLongestMs,
      OUTBOX_LIMITS.breakerFirstMs * 2 ** Math.min(failures - 1, 16),
    );
    this.#tools.set(tool, { failures, openUntil: now + wait });
  }

  succeeded(tool: string): void {
    this.#tools.delete(tool);
  }

  reset(): void {
    this.#tools.clear();
  }
}

function permanent(failure: MarionLifeCallFailed, rows: number): boolean {
  return failure.kind === "missing-tool" || (failure.kind === "too-large" && rows === 1);
}

export function payloadBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

export function sessionBatches(rows: readonly OutboxRow[]): OutboxRow[][] {
  const batches: OutboxRow[][] = [];
  let batch: OutboxRow[] = [];
  let size = 0;
  for (const row of rows) {
    const bytes = payloadBytes(row.payload);
    const full = batch.length >= OUTBOX_LIMITS.sessionsPerCall || size + bytes > OUTBOX_LIMITS.batchBytes;
    if (batch.length > 0 && full) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(row);
    size += bytes;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export function enqueueRow(
  state: OutboxState,
  input: { id: string; kind: OutboxKind; payload: unknown; parts?: unknown[] },
  now: number,
): OutboxState {
  const existing = state.rows.find((row) => row.id === input.id);
  const row: OutboxRow = {
    id: input.id,
    kind: input.kind,
    payload: input.payload,
    parts: input.parts ?? [],
    nextPart: 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    attempts: 0,
    nextAttemptAt: 0,
    sentAt: null,
    lastError: null,
  };
  const rows = existing ? state.rows.map((item) => (item.id === input.id ? row : item)) : [...state.rows, row];
  return pruneRows({ ...state, rows }, now);
}

export function pruneRows(state: OutboxState, now: number): OutboxState {
  const kept = state.rows.filter((row) => {
    if (row.sentAt !== null) return now - row.sentAt < OUTBOX_LIMITS.keepSentMs;
    if (row.kind === "session") return now - row.createdAt < OUTBOX_LIMITS.keepUnsentSessionMs;
    return true;
  });
  const overflow = kept.length - OUTBOX_LIMITS.rows;
  if (overflow <= 0) return { ...state, rows: kept };
  const dropped = new Set(
    [...kept]
      .sort(
        (first, second) =>
          Number(first.sentAt === null) - Number(second.sentAt === null) || first.createdAt - second.createdAt,
      )
      .slice(0, overflow)
      .map((row) => row.id),
  );
  return { ...state, rows: kept.filter((row) => !dropped.has(row.id)) };
}

function due(row: OutboxRow, now: number, manual: boolean): boolean {
  return row.sentAt === null && (manual || row.nextAttemptAt <= now);
}

function retried(row: OutboxRow, failure: MarionLifeCallFailed, now: number): OutboxRow {
  return {
    ...row,
    attempts: row.attempts + 1,
    nextAttemptAt: now + retryDelayMs(row.attempts),
    lastError: failure.message,
  };
}

export const drainOutbox = Effect.fn("MarionLifeOutbox.drain")(function* (
  state: OutboxState,
  send: OutboxSend,
  now: number,
  manual = false,
  breaker: OutboxBreaker = new OutboxBreaker(),
) {
  if (manual) breaker.reset();
  const rows = new Map(state.rows.map((row) => [row.id, row]));
  const removed = new Set<string>();
  const dropped: DroppedRows[] = [];
  let sent = 0;
  let changed = false;
  let lastSentAt = state.lastSentAt;
  const update = (row: OutboxRow) => {
    rows.set(row.id, row);
    changed = true;
  };
  const drop = (tool: string, failed: readonly OutboxRow[], failure: MarionLifeCallFailed) => {
    for (const row of failed) removed.add(row.id);
    dropped.push({ tool, count: failed.length, reason: failure.message });
    changed = true;
  };
  const markSent = (row: OutboxRow) => {
    update({ ...row, sentAt: now, lastError: null });
    sent += 1;
    lastSentAt = now;
  };
  const finish = (): DrainResult => ({
    state: {
      rows: state.rows.flatMap((row) => (removed.has(row.id) ? [] : [rows.get(row.id) ?? row])),
      lastSentAt,
    },
    sent,
    dropped,
    changed,
  });
  const call = (tool: string, args: DynamicRecord) =>
    Effect.result(
      send(tool, args).pipe(
        Effect.flatMap((value) =>
          isMarionLifeAck(value)
            ? Effect.void
            : Effect.fail(
                new MarionLifeCallFailed({
                  kind: "uncertain",
                  message: "Marion Life did not confirm the data. Marion Agent sends it again later.",
                }),
              ),
        ),
      ),
    );

  const sessions = state.rows.filter((row) => row.kind === "session" && due(row, now, manual));
  if (!breaker.isOpen(SAVE_AGENT_SESSIONS_TOOL, now))
    for (const batch of sessionBatches(sessions)) {
      const outcome = yield* call(SAVE_AGENT_SESSIONS_TOOL, { sessions: batch.map((row) => row.payload) });
      if (Result.isSuccess(outcome)) {
        breaker.succeeded(SAVE_AGENT_SESSIONS_TOOL);
        for (const row of batch) markSent(row);
        continue;
      }
      if (outcome.failure.kind === "missing-tool") {
        drop(SAVE_AGENT_SESSIONS_TOOL, sessions, outcome.failure);
        breaker.failed(SAVE_AGENT_SESSIONS_TOOL, now);
        break;
      }
      if (permanent(outcome.failure, batch.length)) {
        drop(SAVE_AGENT_SESSIONS_TOOL, batch, outcome.failure);
        continue;
      }
      for (const row of batch) update(retried(row, outcome.failure, now));
      breaker.failed(SAVE_AGENT_SESSIONS_TOOL, now);
      return finish();
    }

  const archive = () => !breaker.isOpen(ARCHIVE_DELETED_ITEM_TOOL, now);
  for (const row of state.rows.filter((item) => item.kind === "deleted" && due(item, now, manual))) {
    if (!archive()) break;
    let current = row;
    let failed = false;
    while (current.nextPart < current.parts.length) {
      const part = current.parts[current.nextPart];
      const outcome = yield* call(ARCHIVE_DELETED_ITEM_TOOL, isDynamicRecord(part) ? part : {});
      if (Result.isFailure(outcome)) {
        failed = true;
        if (permanent(outcome.failure, 1)) {
          drop(ARCHIVE_DELETED_ITEM_TOOL, [current], outcome.failure);
          if (outcome.failure.kind === "missing-tool") breaker.failed(ARCHIVE_DELETED_ITEM_TOOL, now);
          break;
        }
        update(retried(current, outcome.failure, now));
        breaker.failed(ARCHIVE_DELETED_ITEM_TOOL, now);
        return finish();
      }
      breaker.succeeded(ARCHIVE_DELETED_ITEM_TOOL);
      current = { ...current, nextPart: current.nextPart + 1, updatedAt: now };
      update(current);
    }
    if (!failed) markSent(current);
  }

  for (const row of state.rows.filter((item) => item.kind === "restored" && due(item, now, manual))) {
    if (!archive()) break;
    const archiveId = isDynamicRecord(row.payload) && isString(row.payload.archive_id) ? row.payload.archive_id : null;
    const deletion = archiveId === null ? undefined : rows.get(`deleted:${archiveId}`);
    if (deletion && (deletion.sentAt === null || removed.has(deletion.id))) continue;
    const outcome = yield* call(ARCHIVE_DELETED_ITEM_TOOL, isDynamicRecord(row.payload) ? row.payload : {});
    if (Result.isSuccess(outcome)) {
      breaker.succeeded(ARCHIVE_DELETED_ITEM_TOOL);
      markSent(row);
      continue;
    }
    if (permanent(outcome.failure, 1)) {
      drop(ARCHIVE_DELETED_ITEM_TOOL, [row], outcome.failure);
      if (outcome.failure.kind === "missing-tool") breaker.failed(ARCHIVE_DELETED_ITEM_TOOL, now);
      continue;
    }
    update(retried(row, outcome.failure, now));
    breaker.failed(ARCHIVE_DELETED_ITEM_TOOL, now);
    return finish();
  }
  return finish();
});

export function outboxStatus(state: OutboxState): MarionLifeOutboxStatus {
  const count = (kinds: readonly OutboxKind[], sent: boolean) =>
    state.rows.filter((row) => kinds.includes(row.kind) && (row.sentAt !== null) === sent).length;
  const waiting = state.rows
    .filter((row) => row.sentAt === null && row.lastError !== null)
    .sort((first, second) => second.updatedAt - first.updatedAt)[0];
  return {
    pendingSessions: count(["session"], false),
    sentSessions: count(["session"], true),
    pendingDeleted: count(["deleted", "restored"], false),
    sentDeleted: count(["deleted"], true),
    lastError: waiting?.lastError ?? null,
    lastSentAt: state.lastSentAt,
  };
}

function decodeRow(value: unknown): OutboxRow | null {
  if (!isDynamicRecord(value)) return null;
  const { id, kind, createdAt, updatedAt, attempts, nextAttemptAt, nextPart } = value;
  if (!isString(id) || (kind !== "session" && kind !== "deleted" && kind !== "restored")) return null;
  if (![createdAt, updatedAt, attempts, nextAttemptAt, nextPart].every(isNumber)) return null;
  return {
    id,
    kind,
    payload: value.payload,
    parts: Array.isArray(value.parts) ? value.parts : [],
    nextPart: Number(nextPart),
    createdAt: Number(createdAt),
    updatedAt: Number(updatedAt),
    attempts: Number(attempts),
    nextAttemptAt: Number(nextAttemptAt),
    sentAt: isNumber(value.sentAt) ? value.sentAt : null,
    lastError: isString(value.lastError) ? value.lastError : null,
  };
}

function decodeOutboxState(parsed: unknown): OutboxState | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.rows)) return null;
  return {
    rows: parsed.rows.flatMap((row) => decodeRow(row) ?? []),
    lastSentAt: isNumber(parsed.lastSentAt) ? parsed.lastSentAt : null,
  };
}

export class MarionLifeOutboxStore {
  readonly #store: PreferenceStore<OutboxState>;

  constructor(path: string) {
    this.#store = new PreferenceStore<OutboxState>({
      path,
      defaultValue: { rows: [], lastSentAt: null },
      decode: decodeOutboxState,
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): OutboxState {
    return this.#store.get();
  }

  update(change: (state: OutboxState) => OutboxState): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.update(change);
  }
}
