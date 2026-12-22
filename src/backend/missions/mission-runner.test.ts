import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage, AgentProviderId } from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarionDatabase } from "../marion-database";
import { type MissionDeliveryState, MissionOperationFailed, MissionRunner } from "./mission-runner";
import { MissionStore } from "./mission-store";

const AGENT_ID = "agent-lead";
const TURN_TOKENS = 4_000;

let root: string;
let database: MarionDatabase;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-mission-runner-"));
  database = new MarionDatabase(join(root, "data"));
  await Effect.runPromise(database.initialize());
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function scheduledMission(wait: Effect.Effect<void> = Effect.void) {
  const store = new MissionStore({ database });
  const callbacks: Effect.Effect<void>[] = [];
  const agentId = "agent-1";
  let deliveries = 0;
  const send = vi.fn(() => wait.pipe(Effect.map(() => `delivery-${++deliveries}`)));
  const runner = new MissionRunner({
    clock: { now: Date.now, schedule: () => () => {} },
    store,
    hooks: {
      send,
      delivery: (id) => ({ status: "completed", currentTurnId: null, turnIds: [`turn-${id}`] }),
      withdraw: () => Effect.void,
      expireRequests: vi.fn(),
      turnTokens: () => 10_000,
      agentPlan: () => null,
      agentExists: () => true,
      agentThreadId: () => "thread-1",
      emit: vi.fn(),
      emitError: (_code, error) => {
        throw error;
      },
      run: (effect) => callbacks.push(effect),
    },
  });
  const { id: missionId } = await Effect.runPromise(
    runner.create({
      agentId,
      objective: "Review the report",
      criteria: ["The report is complete"],
      deadline: new Date(Date.now() + 60_000).toISOString(),
      budget: { kind: "tokens", limit: 1000 },
    }),
  );
  const start = () => Effect.runPromise(runner.act({ missionId, action: "start" }));
  const settle = async () => {
    expect(callbacks).toHaveLength(1);
    await Effect.runPromise(Effect.all(callbacks.splice(0)));
  };
  return { start, runner, missionId, agentId, store, send, settle };
}

describe("MissionRunner scheduling", () => {
  it.each(["pause", "stop"] as const)("ignores a delayed completion after %s", async (action) => {
    const { start, runner, missionId, store, send, settle } = await scheduledMission();
    await start();
    const result = await Effect.runPromise(runner.act({ missionId, action }));
    await settle();
    expect(store.get(missionId)?.mission).toEqual(result);
    expect(result.state).toBe(action === "pause" ? "paused" : "stopped");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not recreate a removed mission when its callback runs", async () => {
    const { start, runner, missionId, store, send, settle } = await scheduledMission();
    await start();
    await Effect.runPromise(runner.act({ missionId, action: "stop" }));
    await Effect.runPromise(runner.remove(missionId));
    await settle();
    expect(store.get(missionId)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("serializes a pause and queued tool write with an active send", async () => {
    const started = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const { start, runner, agentId, missionId, store, send, settle } = await scheduledMission(
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
    );
    const sent = start();
    await Effect.runPromise(Deferred.await(started));
    const pause = Effect.runPromise(runner.act({ missionId, action: "pause" }));
    const note = Effect.runPromiseExit(runner.toolProgress(agentId, "Late progress"));
    expect(store.get(missionId)?.mission.state).toBe("running");
    await Effect.runPromise(Deferred.succeed(release, undefined));
    await Promise.all([sent, pause]);
    expect((await note)._tag).toBe("Failure");
    await settle();
    expect(store.get(missionId)?.mission).toMatchObject({ state: "paused", lastNote: null });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("retains new owner edits and progress when a running mission settles", async () => {
    const { start, runner, agentId, missionId, store, send, settle } = await scheduledMission();
    await start();
    await Effect.runPromise(runner.update({ missionId, objective: "Revised report" }));
    await Effect.runPromise(runner.toolProgress(agentId, "Drafted report"));
    await settle();
    expect(store.get(missionId)?.mission).toMatchObject({
      objective: "Revised report",
      lastNote: "Drafted report",
      ending: "out-of-budget",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });
});

async function runningMission() {
  const deliveries = new Map<string, MissionDeliveryState>();
  const running: Promise<void>[] = [];
  const runner = new MissionRunner({
    store: new MissionStore({ database }),
    clock: { now: () => Date.now(), schedule: () => () => undefined },
    hooks: {
      send: (_agentId, _text, idempotencyKey) =>
        Effect.sync(() => {
          const id = `delivery-${deliveries.size + 1}-${idempotencyKey}`;
          deliveries.set(id, { status: "running", turnIds: [], currentTurnId: `turn-${deliveries.size + 1}` });
          return id;
        }),
      delivery: (id) => deliveries.get(id) ?? null,
      withdraw: () => Effect.void,
      expireRequests: () => undefined,
      turnTokens: () => TURN_TOKENS,
      agentPlan: () => null,
      agentExists: () => true,
      agentThreadId: () => null,
      emit: () => undefined,
      emitError: (code, error) => {
        throw new Error(`${code}: ${String(error)}`);
      },
      run: (effect) => {
        running.push(Effect.runPromise(effect));
      },
    },
  });
  const created = await Effect.runPromise(
    runner.create({
      agentId: AGENT_ID,
      objective: "Ship the release.",
      criteria: ["The tests pass."],
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      budget: { kind: "tokens", limit: 1_000_000 },
    }),
  );
  await Effect.runPromise(runner.act({ missionId: created.id, action: "start" }));
  const finishTurn = async () => {
    const [id, delivery] = [...deliveries].at(-1) ?? [];
    if (!id || !delivery?.currentTurnId) throw new Error("No mission turn runs.");
    deliveries.set(id, { status: "completed", turnIds: [delivery.currentTurnId], currentTurnId: null });
    runner.initialize();
    await Promise.all(running.splice(0));
  };
  const mission = () => {
    const [found] = runner.list(AGENT_ID);
    if (!found) throw new Error("The mission is gone.");
    return found;
  };
  return { runner, mission, finishTurn, missionId: created.id };
}

it("counts a turn that blocked the mission when the owner answers", async () => {
  const { runner, mission, finishTurn, missionId } = await runningMission();
  await Effect.runPromise(runner.toolBlock(AGENT_ID, "I need a decision."));
  await finishTurn();
  expect(mission()).toMatchObject({ state: "blocked", turns: 0 });
  await Effect.runPromise(runner.answer(missionId, "Use the first option."));
  expect(mission()).toMatchObject({ state: "running", turns: 1 });
  await finishTurn();
  expect(mission().turns).toBe(2);
  expect(mission().spent.tokens).toBe(2 * TURN_TOKENS);
});

it("counts a turn that ended while the mission was paused, one time", async () => {
  const { runner, mission, finishTurn, missionId } = await runningMission();
  await Effect.runPromise(runner.act({ missionId, action: "pause" }));
  await finishTurn();
  await Effect.runPromise(runner.act({ missionId, action: "resume" }));
  await finishTurn();
  expect(mission().turns).toBe(2);
  expect(mission().spent.tokens).toBe(2 * TURN_TOKENS);
});

const START = Date.parse("2026-12-15T10:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

function testClock() {
  let now = START;
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    clock: {
      now: () => now,
      schedule: (at: number, run: () => void) => {
        const timer = { at, run };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    },
    waits: () => [...timers].map((timer) => timer.at - now),
    advance: (ms: number) => {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

function busyError(message = "The operation timed out."): MissionOperationFailed {
  return new MissionOperationFailed({ cause: new Error(message) });
}

function sendingHost() {
  const time = testClock();
  const failures: MissionOperationFailed[] = [];
  const attempts: string[] = [];
  const delivered = new Map<string, MissionDeliveryState>();
  const running: Promise<void>[] = [];
  const events: string[] = [];
  const withdrawn: string[] = [];
  const kinds: string[] = [];
  const expiries: number[] = [];
  let agentExists = true;
  let plan: { provider: AgentProviderId; accountId?: string } | null = null;
  const newRunner = () =>
    new MissionRunner({
      store: new MissionStore({ database }),
      clock: time.clock,
      hooks: {
        send: (_agentId, _text, idempotencyKey, mark) =>
          Effect.suspend(() => {
            attempts.push(idempotencyKey);
            const failure = failures.shift();
            if (failure) return Effect.fail(failure);
            delivered.set(idempotencyKey, { status: "running", turnIds: [], currentTurnId: `turn-${idempotencyKey}` });
            kinds.push(mark.kind);
            return Effect.succeed(idempotencyKey);
          }),
        delivery: (id) => delivered.get(id) ?? null,
        withdraw: (_agentId, id) =>
          Effect.sync(() => {
            withdrawn.push(id);
            delivered.set(id, { status: "cancelled", turnIds: [], currentTurnId: null });
          }),
        expireRequests: () => {
          expiries.push(time.clock.now() - START);
        },
        turnTokens: () => TURN_TOKENS,
        agentPlan: () => plan,
        agentExists: () => agentExists,
        agentThreadId: () => null,
        emit: (event) => events.push(event.type === "mission-alert" ? `alert:${event.alert.kind}` : event.type),
        emitError: (code, error) => {
          throw new Error(`${code}: ${String(error)}`);
        },
        run: (effect) => {
          running.push(Effect.runPromise(effect));
        },
      },
    });
  return {
    ...time,
    failures,
    attempts,
    delivered,
    events,
    withdrawn,
    kinds,
    expiries,
    newRunner,
    settle: async () => {
      while (running.length > 0) await Promise.all(running.splice(0));
    },
    usePlan: (next: { provider: AgentProviderId; accountId?: string }) => {
      plan = next;
    },
    removeAgent: () => {
      agentExists = false;
    },
  };
}

async function startMission(runner: MissionRunner, hours = 2) {
  const created = await Effect.runPromise(
    runner.create({
      agentId: AGENT_ID,
      objective: "Ship the release.",
      criteria: ["The tests pass."],
      deadline: new Date(START + hours * 3_600_000).toISOString(),
      budget: { kind: "tokens", limit: 1_000_000 },
    }),
  );
  await Effect.runPromise(runner.act({ missionId: created.id, action: "start" }));
  return created.id;
}

it("sends a mission turn again after 15, 45 and 120 seconds, and delivers it once", async () => {
  const host = sendingHost();
  host.failures.push(busyError(), busyError("fetch failed"), busyError("The queue is busy."));
  const runner = host.newRunner();
  await startMission(runner);
  for (const wait of [15, 45, 120]) {
    expect(host.waits()).toEqual([wait * SECOND]);
    expect(runner.list(AGENT_ID)[0]).toMatchObject({ state: "running", blockedReason: null });
    expect(runner.hasRunning()).toBe(true);
    expect(runner.runningAgentIds()).toEqual([AGENT_ID]);
    host.advance(wait * SECOND - 1);
    expect(host.delivered.size).toBe(0);
    host.advance(1);
    await host.settle();
  }
  expect(new Set(host.attempts).size).toBe(1);
  expect(host.attempts).toHaveLength(4);
  expect(host.delivered.size).toBe(1);
  expect(runner.list(AGENT_ID)[0]).toMatchObject({ state: "running", nextTurnAt: null });
  expect(host.waits()).toEqual([2 * HOUR - 180 * SECOND]);
  expect(host.events).not.toContain("alert:blocked");
});

it("blocks the mission after the third retry fails", async () => {
  const host = sendingHost();
  host.failures.push(busyError(), busyError(), busyError(), busyError());
  const runner = host.newRunner();
  const missionId = await startMission(runner);
  for (const wait of [15, 45, 120]) {
    host.advance(wait * SECOND);
    await host.settle();
  }
  expect(runner.list(AGENT_ID)[0]).toMatchObject({ state: "blocked", nextTurnAt: null });
  expect(host.attempts).toHaveLength(4);
  expect(host.events.filter((event) => event === "alert:blocked")).toHaveLength(1);
  await Effect.runPromise(runner.act({ missionId, action: "resume" }));
  expect(host.delivered.size).toBe(1);
});

it("blocks at once when the failure is permanent or the agent is gone", async () => {
  const permanent = sendingHost();
  permanent.failures.push(busyError("The message recipient is invalid."));
  const runner = permanent.newRunner();
  const missionId = await startMission(runner);
  expect(runner.list(AGENT_ID)[0]?.state).toBe("blocked");
  expect(permanent.waits()).toEqual([]);
  await Effect.runPromise(runner.act({ missionId, action: "stop" }));

  const gone = sendingHost();
  gone.failures.push(busyError());
  const other = gone.newRunner();
  const created = await Effect.runPromise(
    other.create({
      agentId: AGENT_ID,
      objective: "Sort the files.",
      criteria: ["Sorted."],
      deadline: new Date(START + 3_600_000).toISOString(),
      budget: { kind: "tokens", limit: 1_000 },
    }),
  );
  gone.removeAgent();
  await Effect.runPromise(other.act({ missionId: created.id, action: "start" }));
  expect(other.list(AGENT_ID).find((mission) => mission.id === created.id)?.state).toBe("blocked");
  expect(gone.waits()).toEqual([]);
});

it("keeps a mission readable when the reason of the block is very long", async () => {
  const host = sendingHost();
  host.failures.push(busyError(`The message recipient is invalid. ${"x".repeat(2_000)}`));
  const runner = host.newRunner();
  const missionId = await startMission(runner);
  const blocked = runner.list(AGENT_ID)[0];
  expect(blocked?.state).toBe("blocked");
  expect(blocked?.blockedReason).toHaveLength(1_000);
  const row = database.connection
    .prepare("SELECT mission_json FROM agent_missions WHERE mission_id = ?")
    .get(missionId);
  expect(JSON.parse(String(row?.mission_json)).blockedReason).toHaveLength(1_000);

  database.connection
    .prepare("UPDATE agent_missions SET mission_json = ? WHERE mission_id = ?")
    .run(JSON.stringify({ ...blocked, blockedReason: "y".repeat(3_000) }), missionId);
  expect(host.newRunner().list(AGENT_ID)[0]?.blockedReason).toBe("y".repeat(1_000));
  await Effect.runPromise(host.newRunner().act({ missionId, action: "stop" }));
});

it("pauses, resumes and stops during the wait without a late or second turn", async () => {
  const host = sendingHost();
  host.failures.push(busyError());
  const runner = host.newRunner();
  const missionId = await startMission(runner);
  await Effect.runPromise(runner.act({ missionId, action: "pause" }));
  expect(host.waits()).toEqual([]);
  host.advance(600 * SECOND);
  await host.settle();
  expect(host.delivered.size).toBe(0);
  await Effect.runPromise(runner.act({ missionId, action: "resume" }));
  expect(host.delivered.size).toBe(1);
  expect(new Set(host.attempts).size).toBe(1);

  const stopped = sendingHost();
  stopped.failures.push(busyError());
  const other = stopped.newRunner();
  await Effect.runPromise(runner.act({ missionId, action: "stop" }));
  const otherId = await startMission(other);
  await Effect.runPromise(other.act({ missionId: otherId, action: "stop" }));
  stopped.advance(600 * SECOND);
  await stopped.settle();
  expect(stopped.delivered.size).toBe(0);
  expect(stopped.waits()).toEqual([]);
});

it("keeps the wait and the same turn over an app restart", async () => {
  const host = sendingHost();
  host.failures.push(busyError());
  const first = host.newRunner();
  await startMission(first);
  first.dispose();
  expect(host.waits()).toEqual([]);
  host.advance(5 * SECOND);
  const second = host.newRunner();
  second.initialize();
  await host.settle();
  expect(host.delivered.size).toBe(0);
  expect(host.waits()).toEqual([10 * SECOND]);
  host.advance(10 * SECOND);
  await host.settle();
  expect(host.delivered.size).toBe(1);
  expect(new Set(host.attempts).size).toBe(1);
});

it("keeps the wait when the owner edits the mission", async () => {
  const host = sendingHost();
  host.failures.push(busyError());
  const runner = host.newRunner();
  const missionId = await startMission(runner);
  await Effect.runPromise(runner.update({ missionId, objective: "Ship the small release." }));
  expect(host.waits()).toEqual([15 * SECOND]);
  host.advance(15 * SECOND);
  await host.settle();
  expect(host.delivered.size).toBe(1);
});

type Host = ReturnType<typeof sendingHost>;

async function endTurn(
  host: Host,
  runner: MissionRunner,
  result: Partial<MissionDeliveryState> & { status: MissionDeliveryState["status"] },
) {
  const [id, delivery] = [...host.delivered].at(-1) ?? [];
  if (!id || !delivery) throw new Error("No mission turn runs.");
  const turnIds = delivery.currentTurnId === null ? delivery.turnIds : [delivery.currentTurnId];
  host.delivered.set(id, { turnIds, currentTurnId: null, ...result });
  runner.observe({ type: "turn-completed", agentId: AGENT_ID, threadId: "thread", turnId: id, status: result.status });
  await host.settle();
}

function only(runner: MissionRunner) {
  const [found] = runner.list(AGENT_ID);
  if (!found) throw new Error("The mission is gone.");
  return found;
}

it("retries temporary failures 30, 60 and 120 seconds apart, without a strike, also over a restart", async () => {
  const host = sendingHost();
  let runner = host.newRunner();
  await startMission(runner);
  await endTurn(host, runner, { status: "failed", error: "fetch failed" });
  expect(only(runner)).toMatchObject({ state: "running", turnsWithoutProgress: 0 });
  expect(host.waits()).toEqual([30 * SECOND]);
  runner.dispose();
  runner = host.newRunner();
  runner.initialize();
  host.advance(30 * SECOND);
  await host.settle();
  await endTurn(host, runner, { status: "failed", error: "503 Service Unavailable" });
  expect(host.waits()).toEqual([60 * SECOND]);
  host.advance(60 * SECOND);
  await host.settle();
  await endTurn(host, runner, { status: "interrupted" });
  expect(host.waits()).toEqual([120 * SECOND]);
  host.advance(120 * SECOND);
  await host.settle();
  const criterion = only(runner).criteria[0]?.id ?? "";
  await Effect.runPromise(runner.toolCloseCriterion(AGENT_ID, criterion, "All tests pass."));
  await endTurn(host, runner, { status: "completed" });
  expect(only(runner)).toMatchObject({ state: "done", turnsWithoutProgress: 0 });
  expect(host.delivered.size).toBe(4);
});

it("blocks with the provider's message when a lasting failure comes back", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  for (const wait of [30, 60]) {
    await endTurn(host, runner, { status: "failed", error: "401 Unauthorized" });
    expect(only(runner).state).toBe("running");
    host.advance(wait * SECOND);
    await host.settle();
  }
  await endTurn(host, runner, { status: "failed", error: "401 Unauthorized" });
  expect(only(runner)).toMatchObject({ state: "blocked", turnsWithoutProgress: 0 });
  expect(only(runner).blockedReason).toContain("401 Unauthorized");
});

it("pauses and never retries when the owner stops a turn, also when the app restarts before the turn ends", async () => {
  const host = sendingHost();
  let runner = host.newRunner();
  await startMission(runner);
  const [deliveryId, delivery] = [...host.delivered][0] ?? [];
  if (!deliveryId || !delivery?.currentTurnId) throw new Error("No mission turn runs.");
  expect(runner.retriesTurn(deliveryId)).toBe(true);
  await Effect.runPromise(runner.noteOwnerStop(AGENT_ID, delivery.currentTurnId));
  runner.dispose();
  runner = host.newRunner();
  runner.initialize();
  expect(runner.retriesTurn(deliveryId)).toBe(false);
  await endTurn(host, runner, { status: "interrupted" });
  expect(only(runner)).toMatchObject({ state: "paused", nextTurnAt: null });
  expect(host.waits()).toEqual([]);
  host.advance(HOUR);
  await host.settle();
  expect(host.delivered.size).toBe(1);
});

it("lets a running turn finish after the deadline, closes its requests, and writes one report", async () => {
  const host = sendingHost();
  let runner = host.newRunner();
  await startMission(runner);
  const turnId = [...host.delivered.values()][0]?.currentTurnId ?? "";
  expect(runner.holdsRequests(AGENT_ID, turnId)).toBe(true);
  host.advance(2 * HOUR);
  await host.settle();
  expect(host.expiries).toEqual([2 * HOUR]);
  expect(host.withdrawn).toEqual([]);
  expect(host.delivered.size).toBe(1);
  expect(only(runner).state).toBe("running");
  expect(runner.requestsClosed(AGENT_ID, turnId)).toBe(true);
  expect(runner.holdsRequests(AGENT_ID, turnId)).toBe(false);
  await endTurn(host, runner, { status: "completed" });
  expect(host.kinds).toEqual(["start", "report"]);
  runner.dispose();
  runner = host.newRunner();
  runner.initialize();
  await host.settle();
  expect(host.delivered.size).toBe(2);
  await endTurn(host, runner, { status: "completed" });
  expect(only(runner)).toMatchObject({ state: "out-of-time", turns: 2 });
  expect(only(runner).reportMissing).toBeUndefined();
  runner.dispose();
  runner = host.newRunner();
  runner.initialize();
  host.advance(HOUR);
  await host.settle();
  expect(host.delivered.size).toBe(2);
});

it("does not send a failed work turn again after the deadline, only the report", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  host.advance(2 * HOUR);
  await host.settle();
  await endTurn(host, runner, { status: "failed", error: "fetch failed" });
  expect(host.kinds).toEqual(["start", "report"]);
});

it("takes back a work turn that still waits in the queue at the deadline", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  const [id] = [...host.delivered.keys()];
  host.delivered.set(id ?? "", { status: "queued", turnIds: [], currentTurnId: null });
  host.advance(2 * HOUR);
  await host.settle();
  expect(host.withdrawn).toEqual([id]);
  expect(host.kinds).toEqual(["start", "report"]);
  expect(only(runner).state).toBe("running");
});

it("closes without a report after two more failed tries, and keeps that fact after a restart", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  host.advance(2 * HOUR);
  await host.settle();
  await endTurn(host, runner, { status: "completed" });
  for (const wait of [30, 120]) {
    await endTurn(host, runner, { status: "failed", error: "fetch failed" });
    expect(only(runner).state).toBe("running");
    expect(host.waits()).toEqual([wait * SECOND]);
    host.advance(wait * SECOND);
    await host.settle();
  }
  await endTurn(host, runner, { status: "failed", error: "fetch failed" });
  expect(host.kinds).toEqual(["start", "report", "report", "report"]);
  expect(only(host.newRunner())).toMatchObject({ state: "out-of-time", reportMissing: true });
  expect(host.waits()).toEqual([]);
});

it("closes without a report when the report cannot start within six hours", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  host.advance(2 * HOUR);
  await host.settle();
  await endTurn(host, runner, { status: "completed" });
  const id = [...host.delivered.keys()].at(-1) ?? "";
  host.delivered.set(id, { status: "queued", turnIds: [], currentTurnId: null });
  host.advance(6 * HOUR);
  await host.settle();
  expect(host.withdrawn).toEqual([id]);
  expect(only(runner)).toMatchObject({ state: "out-of-time", reportMissing: true });
});

it("starts one report, and no work, after a long sleep over the deadline", async () => {
  const host = sendingHost();
  let runner = host.newRunner();
  await startMission(runner);
  await endTurn(host, runner, { status: "completed" });
  expect(host.waits()).toEqual([2 * MINUTE]);
  runner.dispose();
  host.advance(8 * HOUR);
  runner = host.newRunner();
  runner.initialize();
  host.advance(0);
  await host.settle();
  expect(host.kinds).toEqual(["start", "report"]);
  await endTurn(host, runner, { status: "completed" });
  expect(only(runner)).toMatchObject({ state: "out-of-time", turns: 2 });
});

it("asks for a reason and blocks when three turns end without progress", async () => {
  const host = sendingHost();
  const runner = host.newRunner();
  await startMission(runner);
  for (const wait of [2, 10]) {
    await endTurn(host, runner, { status: "completed" });
    host.advance(wait * MINUTE);
    await host.settle();
  }
  await endTurn(host, runner, { status: "completed" });
  expect(host.kinds).toEqual(["start", "continue", "continue", "reason"]);
  await endTurn(host, runner, { status: "completed" });
  expect(only(runner)).toMatchObject({ state: "blocked", turnsWithoutProgress: 4 });
});

describe("a plan-percent budget over a change of account", () => {
  const WORK = { provider: "codex", accountId: "work" } as const;
  const HOME = { provider: "codex", accountId: "home" } as const;

  function plans(work: number, home: number): AccountUsage {
    const limit = (accountId: string, usedPercent: number) => ({
      id: "codex" as const,
      accountId,
      primary: { usedPercent, windowDurationMins: 10_080, resetsAt: null },
      secondary: null,
    });
    return { limits: [limit("work", work), limit("home", home)] };
  }

  async function startedOnWork() {
    const host = sendingHost();
    const runner = host.newRunner();
    const store = new MissionStore({ database });
    host.usePlan(WORK);
    runner.observe({ type: "usage-changed", usage: plans(90, 60) });
    const missionId = await startMission(runner);
    const endTurn = async (usage: AccountUsage) => {
      runner.observe({ type: "usage-changed", usage });
      const deliveryId = host.attempts.at(-1) ?? "";
      host.delivered.set(deliveryId, { status: "completed", turnIds: [`turn-${deliveryId}`], currentTurnId: null });
      runner.observe({
        type: "turn-completed",
        agentId: AGENT_ID,
        threadId: "thread",
        turnId: `turn-${deliveryId}`,
        status: "completed",
      });
      await host.settle();
      host.advance(10 * MINUTE);
      await host.settle();
      return store.get(missionId)?.mission.spent.planPercent;
    };
    return { host, store, missionId, endTurn };
  }

  it("counts the use of each account, not the percentage the new account already had", async () => {
    const { host, endTurn } = await startedOnWork();
    expect(await endTurn(plans(93, 60))).toBe(3);
    host.usePlan(HOME);
    expect(await endTurn(plans(93, 62))).toBe(3);
    expect(await endTurn(plans(93, 66))).toBe(7);
  });

  it("goes on with a mission that an older version saved without the account", async () => {
    const { store, missionId, endTurn } = await startedOnWork();
    database.connection
      .prepare(
        "UPDATE agent_missions SET runtime_json = json_remove(runtime_json, '$.planSource') WHERE mission_id = ?",
      )
      .run(missionId);
    expect(store.get(missionId)?.runtime).toMatchObject({ planBaseline: 90, planSource: null });
    expect(await endTurn(plans(94, 60))).toBe(4);
    expect(store.get(missionId)?.runtime.planSource).not.toBeNull();
  });
});
