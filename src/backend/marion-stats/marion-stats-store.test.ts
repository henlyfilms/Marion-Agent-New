// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateMarionDatabase } from "../marion-database-schema";
import { MarionStatsStore } from "./marion-stats-store";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

interface ThreadSeed {
  thread: string;
  agent: string;
  side?: { origin: "user" | "agent"; branchOf?: string; routine?: string };
  at: string;
}

const THREADS: ThreadSeed[] = [
  { thread: "main", agent: "agent-1", at: "2026-12-01T10:00:00.000Z" },
  { thread: "owner-thread", agent: "agent-1", side: { origin: "user" }, at: "2026-12-01T11:00:00.000Z" },
  { thread: "branch", agent: "agent-1", side: { origin: "user", branchOf: "main" }, at: "2026-12-02T10:00:00.000Z" },
  { thread: "agent-thread", agent: "agent-1", side: { origin: "agent" }, at: "2026-12-02T11:00:00.000Z" },
  { thread: "routine", agent: "agent-1", side: { origin: "user", routine: "r1" }, at: "2026-12-03T10:00:00.000Z" },
  { thread: "other", agent: "agent-2", at: "2026-12-03T11:00:00.000Z" },
];

function seededStore(): MarionStatsStore {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  migrateMarionDatabase(db);
  const thread = db.prepare("INSERT INTO projection_threads VALUES (?, ?, 'Chat', NULL, ?, ?, 1)");
  const side = db.prepare(`INSERT INTO projection_agent_threads
    (thread_id, agent_id, origin, title, title_source, created_at, updated_at, last_event_sequence,
     branch_source_thread_id, routine_id)
    VALUES (?, ?, ?, 'Side', 'auto', ?, ?, 1, ?, ?)`);
  const turn = db.prepare("INSERT INTO projection_turns VALUES (?, ?, NULL, 'completed', ?, ?, 1)");
  const activity = db.prepare("INSERT INTO agent_usage_activity VALUES (?, ?, ?, ?, 'codex', 'gpt-6.2-sol', ?, ?)");
  for (const seed of THREADS) {
    thread.run(seed.thread, seed.agent, seed.at, seed.at);
    if (seed.side)
      side.run(
        seed.thread,
        seed.agent,
        seed.side.origin,
        seed.at,
        seed.at,
        seed.side.branchOf ?? null,
        seed.side.routine ?? null,
      );
    turn.run(`turn-${seed.thread}`, seed.thread, seed.at, seed.at);
    activity.run(seed.agent, `turn-${seed.thread}`, `session-${seed.thread}`, `turn-${seed.thread}`, "turn", seed.at);
    activity.run(seed.agent, `user-${seed.thread}`, `session-${seed.thread}`, `turn-${seed.thread}`, "user", seed.at);
  }
  return new MarionStatsStore({ database: { connection: db } });
}

describe("MarionStatsStore.readLocal", () => {
  it("counts owner threads and branches as chat, and agent or routine threads as Reporter runs", () => {
    const local = seededStore().readLocal();
    const roles = Object.fromEntries(local.turns.map((turn) => [turn.turnId, turn.role]));
    expect(roles).toEqual({
      "turn-main": "chat",
      "turn-owner-thread": "chat",
      "turn-branch": "chat",
      "turn-agent-thread": "reporter",
      "turn-routine": "reporter",
      "turn-other": "chat",
    });
    expect(local.turns.every((turn) => turn.status === "completed")).toBe(true);
    expect(local.messages.filter((message) => message.role === "reporter")).toHaveLength(2);
  });

  it("reads only the rows of one agent or one date window", () => {
    const store = seededStore();
    const agent = store.readLocal({ agentId: "agent-2" });
    expect(agent.turns.map((turn) => turn.turnId)).toEqual(["turn-other"]);
    expect(agent.messages.every((message) => message.agentId === "agent-2")).toBe(true);
    const window = store.readLocal({ from: "2026-12-02T00:00:00.000Z", to: "2026-12-03T00:00:00.000Z" });
    expect(window.turns.map((turn) => turn.turnId).sort()).toEqual(["turn-agent-thread", "turn-branch"]);
  });
});
