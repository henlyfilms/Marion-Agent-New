import type { MarionMigration } from "./migration";

export const V73_IMPORTED_STATS_SQL = `
  CREATE TABLE IF NOT EXISTS imported_stat_agents (
    source_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('agent', 'room')),
    avatar_shape TEXT,
    avatar_color TEXT,
    avatar_stem_color TEXT,
    avatar_glow INTEGER NOT NULL CHECK(avatar_glow IN (0, 1)),
    imported_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS imported_stat_messages (
    source_agent_id TEXT NOT NULL,
    chat INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('sent', 'reply', 'other')),
    occurred_at INTEGER NOT NULL,
    usage_json TEXT NOT NULL CHECK(json_valid(usage_json)),
    PRIMARY KEY(source_agent_id, chat, seq)
  );
  CREATE TABLE IF NOT EXISTS imported_stat_runs (
    source_id TEXT PRIMARY KEY,
    source_agent_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    folder_path TEXT,
    folder_label TEXT,
    model TEXT,
    model_label TEXT,
    tokens_in INTEGER NOT NULL,
    tokens_out INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    duration_ms INTEGER NOT NULL
  );
`;

export const migration: MarionMigration = {
  version: 73,
  name: "imported-stats",
  up: (db) => db.exec(V73_IMPORTED_STATS_SQL),
};
