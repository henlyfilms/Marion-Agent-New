import {
  GATEWAY_LIMITS,
  GATEWAY_SENDER_KINDS,
  GATEWAY_SENDER_MODES,
  type GatewayAllowedSender,
  type GatewayBlockedSender,
  type GatewayBlockReason,
  type GatewayPlatform,
  gatewayConnectionId,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";

import {
  checkedColumn,
  databaseRow,
  databaseRows,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "../database/database-rows";
import type { MarionDatabase } from "../marion-database";

const INBOX_STATUSES = ["received", "queued", "answered", "sending", "sent", "failed", "skipped"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export interface GatewayConnectionRecord {
  connectionId: string;
  platform: GatewayPlatform;
  enabled: boolean;
  agentId: string | null;
  channelId: string | null;
  accountName: string | null;
  cursor: string | null;
}

export interface InboxRecord {
  connectionId: string;
  key: string;
  chatId: string;
  threadKey: string;
  senderId: string;
  status: InboxStatus;
  deliveryId: string | null;
  sentParts: number;
  error: string | null;
}

export interface InboxEntry {
  key: string;
  chatId: string;
  threadKey: string;
  senderId: string;
}

function inboxRecord(row: DynamicRecord): InboxRecord {
  return {
    connectionId: requiredStringColumn(row, "connection_id"),
    key: requiredStringColumn(row, "message_key"),
    chatId: requiredStringColumn(row, "chat_id"),
    threadKey: requiredStringColumn(row, "thread_key"),
    senderId: requiredStringColumn(row, "sender_id"),
    status: checkedColumn(row, "status", INBOX_STATUSES),
    deliveryId: optionalStringColumn(row, "delivery_id"),
    sentParts: requiredNumberColumn(row, "sent_parts"),
    error: optionalStringColumn(row, "error"),
  };
}

export class GatewayStore {
  readonly #database: MarionDatabase;

  constructor(database: MarionDatabase) {
    this.#database = database;
  }

  ensure(platform: GatewayPlatform, now: string): void {
    const db = this.#database.connection;
    const connectionId = gatewayConnectionId(platform);
    db.prepare(
      `INSERT OR IGNORE INTO projection_messaging_connections
        (connection_id, platform, workspace_id, workspace_name, enabled, created_at, updated_at)
        VALUES (?, ?, 'local', '', 0, ?, ?)`,
    ).run(connectionId, `gateway-${platform}`, now, now);
    db.prepare(
      "INSERT OR IGNORE INTO messaging_gateway_state (connection_id, cursor, channel_id, updated_at) VALUES (?, NULL, NULL, ?)",
    ).run(connectionId, now);
  }

  connection(platform: GatewayPlatform): GatewayConnectionRecord {
    const connectionId = gatewayConnectionId(platform);
    const row = databaseRow(
      this.#database.connection
        .prepare(
          `SELECT c.enabled, c.orchestrator_agent_id, c.workspace_name, s.cursor, s.channel_id
           FROM projection_messaging_connections c
           LEFT JOIN messaging_gateway_state s ON s.connection_id = c.connection_id
           WHERE c.connection_id = ?`,
        )
        .get(connectionId),
    );
    if (!row)
      return {
        connectionId,
        platform,
        enabled: false,
        agentId: null,
        channelId: null,
        accountName: null,
        cursor: null,
      };
    const accountName = optionalStringColumn(row, "workspace_name");
    return {
      connectionId,
      platform,
      enabled: requiredNumberColumn(row, "enabled") === 1,
      agentId: optionalStringColumn(row, "orchestrator_agent_id"),
      channelId: optionalStringColumn(row, "channel_id"),
      accountName: accountName ? accountName : null,
      cursor: optionalStringColumn(row, "cursor"),
    };
  }

  setEnabled(platform: GatewayPlatform, enabled: boolean, now: string): void {
    this.#database.connection
      .prepare("UPDATE projection_messaging_connections SET enabled = ?, updated_at = ? WHERE connection_id = ?")
      .run(enabled ? 1 : 0, now, gatewayConnectionId(platform));
  }

  setTarget(platform: GatewayPlatform, agentId: string | null, channelId: string | null, now: string): void {
    const db = this.#database.connection;
    const connectionId = gatewayConnectionId(platform);
    db.prepare(
      "UPDATE projection_messaging_connections SET orchestrator_agent_id = ?, updated_at = ? WHERE connection_id = ?",
    ).run(agentId, now, connectionId);
    db.prepare("UPDATE messaging_gateway_state SET channel_id = ?, updated_at = ? WHERE connection_id = ?").run(
      channelId,
      now,
      connectionId,
    );
  }

  setAccountName(platform: GatewayPlatform, name: string | null, now: string): void {
    this.#database.connection
      .prepare("UPDATE projection_messaging_connections SET workspace_name = ?, updated_at = ? WHERE connection_id = ?")
      .run((name ?? "").slice(0, GATEWAY_LIMITS.senderName), now, gatewayConnectionId(platform));
  }

  setCursor(platform: GatewayPlatform, cursor: string | null, now: string): void {
    this.#database.connection
      .prepare("UPDATE messaging_gateway_state SET cursor = ?, updated_at = ? WHERE connection_id = ?")
      .run(cursor, now, gatewayConnectionId(platform));
  }

  allowed(platform: GatewayPlatform): GatewayAllowedSender[] {
    return databaseRows(
      this.#database.connection
        .prepare(
          "SELECT sender_id, kind, name, mode FROM projection_messaging_allowed_senders WHERE connection_id = ? ORDER BY created_at, sender_id",
        )
        .all(gatewayConnectionId(platform)),
    ).map((row) => ({
      id: requiredStringColumn(row, "sender_id"),
      kind: checkedColumn(row, "kind", GATEWAY_SENDER_KINDS),
      name: requiredStringColumn(row, "name"),
      mode: checkedColumn(row, "mode", GATEWAY_SENDER_MODES),
    }));
  }

  allow(platform: GatewayPlatform, sender: GatewayAllowedSender, now: string): void {
    const db = this.#database.connection;
    const connectionId = gatewayConnectionId(platform);
    db.prepare(
      `INSERT INTO projection_messaging_allowed_senders (connection_id, sender_id, kind, name, created_at, mode)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(connection_id, sender_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, mode = excluded.mode`,
    ).run(connectionId, sender.id, sender.kind, sender.name, now, sender.mode);
    db.prepare("DELETE FROM messaging_gateway_blocked WHERE connection_id = ? AND (sender_id = ? OR chat_id = ?)").run(
      connectionId,
      sender.id,
      sender.id,
    );
  }

  removeSender(platform: GatewayPlatform, senderId: string): void {
    const db = this.#database.connection;
    const connectionId = gatewayConnectionId(platform);
    db.prepare("DELETE FROM projection_messaging_allowed_senders WHERE connection_id = ? AND sender_id = ?").run(
      connectionId,
      senderId,
    );
    db.prepare("DELETE FROM messaging_gateway_blocked WHERE connection_id = ? AND sender_id = ?").run(
      connectionId,
      senderId,
    );
  }

  blocked(platform: GatewayPlatform): GatewayBlockedSender[] {
    return databaseRows(
      this.#database.connection
        .prepare(
          `SELECT sender_id, chat_id, name, attempts, last_at, reason FROM messaging_gateway_blocked
           WHERE connection_id = ? ORDER BY last_at DESC LIMIT ?`,
        )
        .all(gatewayConnectionId(platform), GATEWAY_LIMITS.blocked),
    ).map((row) => ({
      id: requiredStringColumn(row, "sender_id"),
      chatId: requiredStringColumn(row, "chat_id"),
      name: requiredStringColumn(row, "name"),
      attempts: requiredNumberColumn(row, "attempts"),
      lastAt: requiredStringColumn(row, "last_at"),
      reason: row.reason === "unverified" ? "unverified" : null,
    }));
  }

  block(
    platform: GatewayPlatform,
    entry: { senderId: string; chatId: string; name: string; reason: GatewayBlockReason | null },
    now: string,
  ): void {
    const db = this.#database.connection;
    const connectionId = gatewayConnectionId(platform);
    db.prepare(
      `INSERT INTO messaging_gateway_blocked (connection_id, sender_id, chat_id, name, attempts, last_at, reason)
       VALUES (?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(connection_id, sender_id) DO UPDATE SET
         chat_id = excluded.chat_id, name = excluded.name, attempts = attempts + 1, last_at = excluded.last_at,
         reason = excluded.reason`,
    ).run(
      connectionId,
      entry.senderId.slice(0, GATEWAY_LIMITS.senderId),
      entry.chatId.slice(0, GATEWAY_LIMITS.senderId),
      entry.name.slice(0, GATEWAY_LIMITS.senderName),
      now,
      entry.reason,
    );
    db.prepare(
      `DELETE FROM messaging_gateway_blocked WHERE connection_id = ? AND sender_id NOT IN (
         SELECT sender_id FROM messaging_gateway_blocked WHERE connection_id = ? ORDER BY last_at DESC LIMIT ?)`,
    ).run(connectionId, connectionId, GATEWAY_LIMITS.blocked);
  }

  inbox(connectionId: string, key: string): InboxRecord | null {
    const row = databaseRow(
      this.#database.connection
        .prepare("SELECT * FROM messaging_gateway_inbox WHERE connection_id = ? AND message_key = ?")
        .get(connectionId, key),
    );
    return row ? inboxRecord(row) : null;
  }

  receive(connectionId: string, entry: InboxEntry, now: string): void {
    this.#database.connection
      .prepare(
        `INSERT OR IGNORE INTO messaging_gateway_inbox
          (connection_id, message_key, chat_id, thread_key, sender_id, status, received_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'received', ?, ?)`,
      )
      .run(connectionId, entry.key, entry.chatId, entry.threadKey, entry.senderId, now, now);
  }

  update(
    connectionId: string,
    key: string,
    change: { status: InboxStatus; deliveryId?: string; sentParts?: number; error?: string | null },
    now: string,
  ): void {
    const current = this.inbox(connectionId, key);
    if (!current) return;
    this.#database.connection
      .prepare(
        `UPDATE messaging_gateway_inbox SET status = ?, delivery_id = ?, sent_parts = ?, error = ?, updated_at = ?
         WHERE connection_id = ? AND message_key = ?`,
      )
      .run(
        change.status,
        change.deliveryId ?? current.deliveryId,
        change.sentParts ?? current.sentParts,
        change.error === undefined ? current.error : change.error,
        now,
        connectionId,
        key,
      );
  }

  open(): InboxRecord[] {
    return databaseRows(
      this.#database.connection
        .prepare(
          "SELECT * FROM messaging_gateway_inbox WHERE status IN ('received', 'queued', 'answered', 'sending') ORDER BY received_at, message_key",
        )
        .all(),
    ).map(inboxRecord);
  }
}
