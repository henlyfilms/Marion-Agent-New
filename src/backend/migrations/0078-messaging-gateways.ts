import type { MarionMigration } from "./migration";

export const MESSAGING_GATEWAYS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS messaging_gateway_state (
    connection_id TEXT PRIMARY KEY REFERENCES projection_messaging_connections(connection_id),
    cursor TEXT,
    channel_id TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messaging_gateway_inbox (
    connection_id TEXT NOT NULL REFERENCES projection_messaging_connections(connection_id),
    message_key TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    thread_key TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('received', 'queued', 'answered', 'sending', 'sent', 'failed', 'skipped')),
    delivery_id TEXT,
    sent_parts INTEGER NOT NULL DEFAULT 0 CHECK(sent_parts >= 0),
    error TEXT,
    received_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (connection_id, message_key)
  );
  CREATE INDEX IF NOT EXISTS messaging_gateway_inbox_open
    ON messaging_gateway_inbox(status) WHERE status IN ('received', 'queued', 'answered', 'sending');
  CREATE TABLE IF NOT EXISTS messaging_gateway_blocked (
    connection_id TEXT NOT NULL REFERENCES projection_messaging_connections(connection_id),
    sender_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    name TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1 CHECK(attempts >= 1),
    last_at TEXT NOT NULL,
    reason TEXT CHECK(reason IS NULL OR reason IN ('unverified')),
    PRIMARY KEY (connection_id, sender_id)
  );
`;

export const MESSAGING_GATEWAY_TABLES_AFTER_MIGRATION: Record<string, never[]> = {
  messaging_gateway_state: [],
  messaging_gateway_inbox: [],
  messaging_gateway_blocked: [],
};

export const migration: MarionMigration = {
  version: 78,
  name: "messaging-gateways",
  up: (db) => db.exec(MESSAGING_GATEWAYS_SCHEMA_SQL),
};
