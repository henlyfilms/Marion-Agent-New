import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { MarionLifeCallFailed, type MarionLifeValue } from "./marion-life-client";
import {
  ARCHIVE_DELETED_ITEM_TOOL,
  drainOutbox,
  enqueueRow,
  OUTBOX_LIMITS,
  OutboxBreaker,
  type OutboxSend,
  type OutboxState,
  outboxStatus,
  payloadBytes,
  pruneRows,
  retryDelayMs,
  SAVE_AGENT_SESSIONS_TOOL,
  sessionBatches,
} from "./marion-life-outbox";

const NOW = 1_800_000_000_000;
const EMPTY: OutboxState = { rows: [], lastSentAt: null };

function withSessions(count: number, size = 10): OutboxState {
  let state = EMPTY;
  for (let index = 0; index < count; index += 1)
    state = enqueueRow(
      state,
      { id: `session:${index}`, kind: "session", payload: { id: index, text: "x".repeat(size) } },
      NOW - 1000,
    );
  return state;
}

function recorder(answer: (tool: string, args: DynamicRecord) => Effect.Effect<MarionLifeValue, MarionLifeCallFailed>) {
  const calls: { tool: string; args: DynamicRecord }[] = [];
  const send: OutboxSend = (tool, args) => {
    calls.push({ tool, args });
    return answer(tool, args);
  };
  return { calls, send };
}

const ack = () => Effect.succeed({ ok: true });
const fail = (kind: MarionLifeCallFailed["kind"]) => () =>
  Effect.fail(new MarionLifeCallFailed({ kind, message: `failed: ${kind}` }));

describe("sessionBatches", () => {
  it("puts at most 20 records in one call", () => {
    const batches = sessionBatches(withSessions(45).rows);
    expect(batches.map((batch) => batch.length)).toEqual([20, 20, 5]);
  });

  it("keeps each call under the byte limit", () => {
    const batches = sessionBatches(withSessions(10, 20_000).rows);
    for (const batch of batches)
      expect(batch.reduce((total, row) => total + payloadBytes(row.payload), 0)).toBeLessThanOrEqual(
        OUTBOX_LIMITS.batchBytes,
      );
    expect(batches.length).toBeGreaterThan(1);
    expect(OUTBOX_LIMITS.batchBytes).toBeLessThanOrEqual(64 * 1024);
  });
});

describe("retryDelayMs", () => {
  it("backs off from 30 seconds and doubles up to 60 minutes", () => {
    expect(retryDelayMs(0)).toBe(30_000);
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(3)).toBe(240_000);
    expect(retryDelayMs(20)).toBe(60 * 60_000);
  });
});

describe("drainOutbox", () => {
  it("marks records sent only after an explicit ok:true answer", async () => {
    const { calls, send } = recorder(ack);
    const result = await Effect.runPromise(drainOutbox(withSessions(3), send, NOW));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe(SAVE_AGENT_SESSIONS_TOOL);
    expect(result.sent).toBe(3);
    expect(result.state.rows.every((row) => row.sentAt === NOW)).toBe(true);
    expect(result.state.lastSentAt).toBe(NOW);
  });

  it("keeps records when the answer is not an acknowledgement", async () => {
    const { send } = recorder(() => Effect.succeed({ saved: 3 }));
    const result = await Effect.runPromise(drainOutbox(withSessions(3), send, NOW));
    expect(result.sent).toBe(0);
    for (const row of result.state.rows) {
      expect(row.sentAt).toBeNull();
      expect(row.attempts).toBe(1);
      expect(row.nextAttemptAt).toBe(NOW + 30_000);
    }
  });

  it("does not retry a waiting record before its time unless the owner syncs now", async () => {
    const first = await Effect.runPromise(drainOutbox(withSessions(1), recorder(fail("uncertain")).send, NOW));
    const later = recorder(ack);
    await Effect.runPromise(drainOutbox(first.state, later.send, NOW + 1000));
    expect(later.calls).toHaveLength(0);
    const manual = await Effect.runPromise(drainOutbox(first.state, later.send, NOW + 1000, true));
    expect(later.calls).toHaveLength(1);
    expect(manual.sent).toBe(1);
  });

  it("stops at the first network failure", async () => {
    const { calls, send } = recorder(fail("uncertain"));
    await Effect.runPromise(drainOutbox(withSessions(45), send, NOW));
    expect(calls).toHaveLength(1);
  });

  it("drops all sessions once when save_agent_sessions is missing, and still sends deletions", async () => {
    let state = withSessions(25);
    state = enqueueRow(
      state,
      { id: "deleted:a:1", kind: "deleted", payload: { archive_id: "a:1" }, parts: [{ part: 0 }, { part: 1 }] },
      NOW,
    );
    const { calls, send } = recorder((tool) => (tool === SAVE_AGENT_SESSIONS_TOOL ? fail("missing-tool")() : ack()));
    const result = await Effect.runPromise(drainOutbox(state, send, NOW));
    expect(result.state.rows.filter((row) => row.kind === "session")).toHaveLength(0);
    expect(result.dropped).toEqual([{ tool: SAVE_AGENT_SESSIONS_TOOL, count: 25, reason: "failed: missing-tool" }]);
    expect(calls.filter((call) => call.tool === SAVE_AGENT_SESSIONS_TOOL)).toHaveLength(1);
    expect(calls.filter((call) => call.tool === ARCHIVE_DELETED_ITEM_TOOL)).toHaveLength(2);
    expect(result.state.rows.find((row) => row.kind === "deleted")?.sentAt).toBe(NOW);
  });

  it("drops one record that is too large and sends the rest", async () => {
    const state = withSessions(1, OUTBOX_LIMITS.batchBytes + 10);
    const result = await Effect.runPromise(drainOutbox(state, recorder(fail("too-large")).send, NOW));
    expect(result.state.rows).toHaveLength(0);
    expect(result.dropped[0]?.count).toBe(1);
  });

  it("opens a circuit breaker with exponential backoff and makes no call or change while it is open", async () => {
    const breaker = new OutboxBreaker();
    const first = await Effect.runPromise(
      drainOutbox(withSessions(2), recorder(fail("uncertain")).send, NOW, false, breaker),
    );
    expect(breaker.openUntil(SAVE_AGENT_SESSIONS_TOOL)).toBe(NOW + OUTBOX_LIMITS.breakerFirstMs);
    const idle = recorder(ack);
    const held = await Effect.runPromise(drainOutbox(first.state, idle.send, NOW + 45_000, false, breaker));
    expect(idle.calls).toHaveLength(0);
    expect(held.changed).toBe(false);
    const second = await Effect.runPromise(
      drainOutbox(first.state, recorder(fail("uncertain")).send, NOW + 120_000, false, breaker),
    );
    expect(second.changed).toBe(true);
    expect(breaker.openUntil(SAVE_AGENT_SESSIONS_TOOL)).toBe(NOW + 120_000 + 2 * OUTBOX_LIMITS.breakerFirstMs);
    const manual = recorder(ack);
    const synced = await Effect.runPromise(drainOutbox(second.state, manual.send, NOW + 130_000, true, breaker));
    expect(synced.sent).toBe(2);
    expect(breaker.isOpen(SAVE_AGENT_SESSIONS_TOOL, NOW + 130_000)).toBe(false);
  });

  it("reports no change when nothing is due", async () => {
    const sent = await Effect.runPromise(drainOutbox(withSessions(2), recorder(ack).send, NOW));
    const again = recorder(ack);
    const result = await Effect.runPromise(drainOutbox(sent.state, again.send, NOW + 60_000));
    expect(again.calls).toHaveLength(0);
    expect(result.changed).toBe(false);
  });

  it("remembers how many parts of a deletion arrived", async () => {
    const state = enqueueRow(
      EMPTY,
      {
        id: "deleted:a:1",
        kind: "deleted",
        payload: { archive_id: "a:1" },
        parts: [{ part: 0 }, { part: 1 }, { part: 2 }],
      },
      NOW,
    );
    const { send } = recorder((_tool, args) => (args.part === 2 ? fail("uncertain")() : ack()));
    const result = await Effect.runPromise(drainOutbox(state, send, NOW));
    const row = result.state.rows[0];
    expect(row?.nextPart).toBe(2);
    expect(row?.sentAt).toBeNull();
    const resumed = recorder(ack);
    await Effect.runPromise(drainOutbox(result.state, resumed.send, NOW, true));
    expect(resumed.calls.map((call) => call.args.part)).toEqual([2]);
  });

  it("sends a restore notice only after its deletion", async () => {
    let state = enqueueRow(
      EMPTY,
      { id: "deleted:a:1", kind: "deleted", payload: { archive_id: "a:1" }, parts: [{ part: 0 }] },
      NOW,
    );
    state = enqueueRow(
      state,
      { id: "restored:a:1", kind: "restored", payload: { archive_id: "a:1", status: "restored" } },
      NOW,
    );
    const { calls, send } = recorder((_tool, args) => (args.part === 0 ? fail("uncertain")() : ack()));
    await Effect.runPromise(drainOutbox(state, send, NOW));
    expect(calls.some((call) => call.args.status === "restored")).toBe(false);
  });
});

describe("outbox storage rules", () => {
  it("replaces a record with the same id instead of adding a second one", () => {
    let state = enqueueRow(EMPTY, { id: "session:a", kind: "session", payload: { calls: 1 } }, NOW);
    state = enqueueRow(state, { id: "session:a", kind: "session", payload: { calls: 2 } }, NOW + 1);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]?.payload).toEqual({ calls: 2 });
  });

  it("drops unsent sessions after 30 days and keeps unsent deletions", () => {
    let state = enqueueRow(EMPTY, { id: "session:old", kind: "session", payload: {} }, NOW);
    state = enqueueRow(state, { id: "deleted:old", kind: "deleted", payload: {}, parts: [] }, NOW);
    const pruned = pruneRows(state, NOW + 31 * 24 * 60 * 60_000);
    expect(pruned.rows.map((row) => row.id)).toEqual(["deleted:old"]);
  });

  it("counts waiting and sent records for Settings", () => {
    const status = outboxStatus(withSessions(2));
    expect(status).toMatchObject({ pendingSessions: 2, sentSessions: 0, pendingDeleted: 0, lastError: null });
  });
});
