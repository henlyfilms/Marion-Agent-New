import type { MarionMigration } from "./migration";

export const V76_AGENT_MISSIONS_SQL = `
  CREATE TABLE IF NOT EXISTS agent_missions (
    mission_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    state TEXT NOT NULL,
    mission_json TEXT NOT NULL CHECK(json_valid(mission_json)),
    runtime_json TEXT NOT NULL CHECK(json_valid(runtime_json)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_missions_agent ON agent_missions(agent_id, state);
`;

export const migration: MarionMigration = {
  version: 76,
  name: "agent-missions",
  up: (db) => db.exec(V76_AGENT_MISSIONS_SQL),
};
