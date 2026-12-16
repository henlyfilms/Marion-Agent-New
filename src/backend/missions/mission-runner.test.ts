import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MarionDatabase } from "../marion-database";
import { type MissionDeliveryState, MissionRunner } from "./mission-runner";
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
