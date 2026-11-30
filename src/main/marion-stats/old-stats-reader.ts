import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { databaseRow, databaseRows } from "../../backend/database/database-rows";
import {
  MARION_STATS_EXPORT_FORMAT,
  MARION_STATS_EXPORT_VERSION,
  type MarionStatsExport,
  type MarionStatsExportAgent,
  type MarionStatsExportMessage,
  type MarionStatsExportRun,
  type MarionStatsExportUsage,
} from "../../backend/marion-stats/marion-stats-export";

export const OLD_MARION_DATABASE_FOLDER = ["Library", "Application Support", "Marion Agent"] as const;
export const OLD_MARION_DATABASE_FILE = "marion-agent.db";

const TEXT_LIMIT = 300;
const PATH_LIMIT = 4096;
const ID_LIMIT = 200;
const USAGE_LIMIT = 32;

export class OldStatsDatabaseError extends Error {
  readonly reason: "not-marion" | "unreadable";

  constructor(reason: "not-marion" | "unreadable", cause?: unknown) {
    super(reason, { cause });
    this.reason = reason;
  }
}

function text(value: unknown, limit = TEXT_LIMIT): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

function nullableText(value: unknown, limit = TEXT_LIMIT): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, limit) : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function id(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= ID_LIMIT ? value : null;
}

export function parseOldUsage(raw: unknown): MarionStatsExportUsage[] {
  if (typeof raw !== "string" || !raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is DynamicRecord => typeof item === "object" && item !== null && !Array.isArray(item))
    .slice(0, USAGE_LIMIT)
    .map((item) => {
      const model = typeof item.model === "string" ? text(item.model) : "unknown";
      return {
        provider: typeof item.provider === "string" ? text(item.provider) : "local",
        model,
        label: typeof item.label === "string" && item.label ? text(item.label) : model,
        input: count(item.input),
        output: count(item.output),
      };
    });
}

function columns(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    databaseRows(db.prepare(`PRAGMA table_info(${table})`).all())
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return (
    databaseRow(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name=?").get(table)) !== null
  );
}

function workspaceUser(db: DatabaseSync): string | null {
  if (!hasTable(db, "desktop_workspace")) return null;
  const row = databaseRow(db.prepare("SELECT user_id FROM desktop_workspace WHERE slot = 1").get());
  return row && typeof row.user_id === "string" ? row.user_id : null;
}

interface BotFilter {
  sql: string;
  params: string[];
}

function botFilter(db: DatabaseSync, botColumns: Set<string>): BotFilter {
  const conditions: string[] = [];
  const params: string[] = [];
  const user = workspaceUser(db);
  if (user) {
    conditions.push("b.user_id = ?");
    params.push(user);
  }
  if (botColumns.has("hidden")) conditions.push("COALESCE(b.hidden, 0) = 0");
  if (botColumns.has("deleted_at")) conditions.push("b.deleted_at IS NULL");
  return { sql: conditions.length ? conditions.join(" AND ") : "1", params };
}

function readAgents(db: DatabaseSync, filter: BotFilter, botColumns: Set<string>): MarionStatsExportAgent[] {
  const optional = (column: string, fallback: string) => (botColumns.has(column) ? `b.${column}` : fallback);
  const rows = databaseRows(
    db
      .prepare(
        `SELECT b.id, b.name, b.label, ${optional("kind", "'agent'")} AS kind, b.avatar_shape, b.avatar_color,
          ${optional("avatar_stem_color", "NULL")} AS avatar_stem_color, ${optional("avatar_glow", "0")} AS avatar_glow
         FROM bots b WHERE ${filter.sql} ORDER BY b.created_at, b.id`,
      )
      .all(...filter.params),
  );
  const agents: MarionStatsExportAgent[] = [];
  for (const row of rows) {
    const botId = id(row.id);
    if (!botId) continue;
    agents.push({
      id: botId,
      name: text(row.name),
      label: text(row.label),
      kind: row.kind === "room" ? "room" : "agent",
      avatar: {
        shape: nullableText(row.avatar_shape),
        color: nullableText(row.avatar_color),
        stemColor: nullableText(row.avatar_stem_color),
        glow: row.avatar_glow === 1,
      },
    });
  }
  return agents;
}

function messageKind(role: unknown, fromKind: unknown): MarionStatsExportMessage["kind"] {
  if (role === "user" && fromKind !== "bot" && fromKind !== "routine") return "sent";
  return role === "assistant" ? "reply" : "other";
}

function readMessages(db: DatabaseSync, filter: BotFilter): MarionStatsExportMessage[] {
  const rows = databaseRows(
    db
      .prepare(
        `SELECT r.bot_id, r.generation, r.seq, r.created_at,
          CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.role') END AS role,
          CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.from.kind') END AS from_kind,
          CASE WHEN json_valid(r.body) THEN json_extract(r.body, '$.usage') END AS usage
         FROM rows r JOIN bots b ON b.id = r.bot_id
         WHERE ${filter.sql} AND r.kind = 'message'`,
      )
      .all(...filter.params),
  );
  const messages: MarionStatsExportMessage[] = [];
  for (const row of rows) {
    const agentId = id(row.bot_id);
    if (!agentId || typeof row.created_at !== "number" || !Number.isFinite(row.created_at)) continue;
    const kind = messageKind(row.role, row.from_kind);
    messages.push({
      agentId,
      chat: count(row.generation),
      seq: count(row.seq),
      at: Math.max(0, Math.floor(row.created_at)),
      kind,
      usage: kind === "reply" ? parseOldUsage(row.usage) : [],
    });
  }
  return messages;
}

function readRuns(db: DatabaseSync, filter: BotFilter): MarionStatsExportRun[] {
  if (!hasTable(db, "agent_sessions")) return [];
  const rows = databaseRows(
    db
      .prepare(
        `SELECT s.id, s.bot_id, s.provider, s.kind, s.status, s.folder_path, s.folder_label, s.model, s.model_label,
          s.tokens_in, s.tokens_out, s.started_at, s.ended_at, s.duration_ms
         FROM agent_sessions s JOIN bots b ON b.id = s.bot_id
         WHERE ${filter.sql}`,
      )
      .all(...filter.params),
  );
  const runs: MarionStatsExportRun[] = [];
  for (const row of rows) {
    const runId = id(row.id);
    const agentId = id(row.bot_id);
    if (!runId || !agentId || typeof row.started_at !== "number" || !Number.isFinite(row.started_at)) continue;
    runs.push({
      id: runId,
      agentId,
      provider: text(row.provider),
      kind: text(row.kind),
      status: text(row.status),
      folderPath: nullableText(row.folder_path, PATH_LIMIT),
      folderLabel: nullableText(row.folder_label),
      model: nullableText(row.model),
      modelLabel: nullableText(row.model_label),
      tokensIn: count(row.tokens_in),
      tokensOut: count(row.tokens_out),
      startedAt: Math.max(0, Math.floor(row.started_at)),
      endedAt:
        typeof row.ended_at === "number" && Number.isFinite(row.ended_at)
          ? Math.max(0, Math.floor(row.ended_at))
          : null,
      durationMs: count(row.duration_ms),
    });
  }
  return runs;
}

function hasPendingLog(path: string): boolean {
  try {
    return statSync(`${path}-wal`).size > 0;
  } catch {
    return false;
  }
}

function openReadOnly(path: string): DatabaseSync {
  if (hasPendingLog(path)) return new DatabaseSync(path, { readOnly: true });
  const url = pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

export function readOldMarionStats(path: string, exportedAt: Date): MarionStatsExport {
  let db: DatabaseSync;
  try {
    db = openReadOnly(path);
  } catch (cause) {
    throw new OldStatsDatabaseError("unreadable", cause);
  }
  try {
    let botColumns: Set<string>;
    try {
      if (!hasTable(db, "bots") || !hasTable(db, "rows")) throw new OldStatsDatabaseError("not-marion");
      botColumns = columns(db, "bots");
    } catch (cause) {
      throw cause instanceof OldStatsDatabaseError ? cause : new OldStatsDatabaseError("not-marion", cause);
    }
    for (const column of ["id", "name", "label", "avatar_shape", "avatar_color", "user_id"])
      if (!botColumns.has(column)) throw new OldStatsDatabaseError("not-marion");
    const filter = botFilter(db, botColumns);
    try {
      return {
        format: MARION_STATS_EXPORT_FORMAT,
        version: MARION_STATS_EXPORT_VERSION,
        exportedAt: exportedAt.toISOString(),
        agents: readAgents(db, filter, botColumns),
        messages: readMessages(db, filter),
        runs: readRuns(db, filter),
      };
    } catch (cause) {
      throw new OldStatsDatabaseError("unreadable", cause);
    }
  } finally {
    db.close();
  }
}
