import type { DatabaseSync } from "node:sqlite";
import {
  decodeUsageTokens,
  emptyMarionStatsSpend,
  isConversationWorkRun,
  type MarionStatsImportCounts,
  type MarionStatsSpend,
  type UsageTokens,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { type AssumedUsageBilling, usageTokenBreakdown } from "@marion/contracts/usage-pricing";
import { NO_USAGE_PRICE_SOURCES, type UsagePriceSources } from "../agent/usage-price-catalog";
import {
  databaseRow,
  databaseRows,
  optionalNumberColumn,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import { recordedBilling, recordPrice, workRunUsageRow } from "../database/usage-report";
import {
  MARION_STATS_AGENT_KINDS,
  MARION_STATS_MESSAGE_KINDS,
  type MarionStatsExport,
  type MarionStatsExportAgent,
  type MarionStatsExportMessage,
  type MarionStatsExportRun,
  type MarionStatsExportUsage,
} from "./marion-stats-export";

export interface MarionStatsStoreOptions {
  database: { readonly connection: DatabaseSync };
  prices?: () => UsagePriceSources;
  assumedBilling?: () => AssumedUsageBilling;
}

export interface ImportedStatsRows {
  agents: MarionStatsExportAgent[];
  messages: MarionStatsExportMessage[];
  runs: MarionStatsExportRun[];
  importedAt: string | null;
}

type LocalStatsTurnRole = "chat" | "reporter";

interface LocalStatsMessage {
  agentId: string;
  at: number;
  kind: "user" | "assistant";
  provider: string;
  model: string;
  role: LocalStatsTurnRole;
}

interface LocalStatsTurn {
  agentId: string;
  sessionId: string;
  turnId: string;
  provider: string;
  model: string;
  at: number;
  input: number;
  output: number;
  role: LocalStatsTurnRole;
  status: string | null;
  durationMs: number | null;
  spend: MarionStatsSpend;
}

interface LocalStatsSkillLoad {
  agentId: string;
  at: number;
  provider: string;
  model: string;
  role: LocalStatsTurnRole;
}

interface LocalTurnFacts {
  role: LocalStatsTurnRole;
  status: string | null;
  durationMs: number | null;
}

interface LocalStatsWorkRun {
  agentId: string;
  provider: string;
  kind: string;
  status: string;
  folder: string | null;
  model: string | null;
  startedAt: number;
  endedAt: number | null;
  input: number;
  output: number;
  spend: MarionStatsSpend;
}

export interface LocalStatsRows {
  messages: LocalStatsMessage[];
  turns: LocalStatsTurn[];
  workRuns: LocalStatsWorkRun[];
  skillLoads: LocalStatsSkillLoad[];
  since: string | null;
}

export interface MarionStatsImportOutcome {
  read: MarionStatsImportCounts;
  added: MarionStatsImportCounts;
}

export interface LocalStatsScope {
  agentId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

interface ScopedWhere {
  sql: string;
  params: string[];
}

function usageWhere(scope: LocalStatsScope): ScopedWhere {
  const terms: string[] = [];
  const params: string[] = [];
  if (scope.agentId !== undefined) {
    terms.push("agent_id = ?");
    params.push(scope.agentId);
  }
  if (scope.from !== undefined) {
    terms.push("occurred_at >= ?");
    params.push(scope.from);
  }
  if (scope.to !== undefined) {
    terms.push("occurred_at < ?");
    params.push(scope.to);
  }
  return { sql: terms.length > 0 ? `WHERE ${terms.join(" AND ")}` : "", params };
}

const USAGE_TABLES = ["agent_usage_activity", "agent_usage_records", "agent_usage_skill_loads"] as const;

function referencedIds(column: "turn_id" | "session_id", where: ScopedWhere): ScopedWhere {
  return {
    sql: USAGE_TABLES.map((table) => `SELECT ${column} FROM ${table} ${where.sql}`).join(" UNION "),
    params: USAGE_TABLES.flatMap(() => where.params),
  };
}

const THREAD_ROLE_SQL =
  "CASE WHEN side.origin = 'agent' OR side.routine_id IS NOT NULL THEN 'reporter' ELSE 'chat' END AS role";

function turnFactsQuery(where: ScopedWhere): ScopedWhere {
  const turns = referencedIds("turn_id", where);
  return {
    sql: `
      SELECT turn.turn_id, turn.status, turn.started_at, turn.completed_at, ${THREAD_ROLE_SQL}
      FROM projection_turns AS turn
      LEFT JOIN projection_agent_threads AS side ON side.thread_id = turn.thread_id
      WHERE turn.turn_id IN (${turns.sql})`,
    params: turns.params,
  };
}

function sessionRolesQuery(where: ScopedWhere): ScopedWhere {
  const sessions = referencedIds("session_id", where);
  return {
    sql: `
      SELECT session.id, ${THREAD_ROLE_SQL}
      FROM projection_provider_sessions AS session
      LEFT JOIN projection_agent_threads AS side ON side.thread_id = session.thread_id
      WHERE session.id IN (${sessions.sql})`,
    params: sessions.params,
  };
}

function workRunsQuery(scope: LocalStatsScope): ScopedWhere {
  const agentId = scope.agentId;
  return {
    sql: `
      SELECT thread.agent_id, message.message_json
      FROM projection_threads AS thread
      JOIN projection_thread_messages AS message ON message.thread_id = thread.thread_id
      WHERE message.item_type = 'work_run'
        AND json_extract(message.message_json, '$.workRun.kind') <> 'council'${agentId === undefined ? "" : " AND thread.agent_id = ?"}`,
    params: agentId === undefined ? [] : [agentId],
  };
}

function roleOf(row: DynamicRecord): LocalStatsTurnRole {
  return requiredStringColumn(row, "role") === "reporter" ? "reporter" : "chat";
}

function turnFacts(row: DynamicRecord): LocalTurnFacts {
  const started = Date.parse(requiredStringColumn(row, "started_at"));
  const completedAt = optionalStringColumn(row, "completed_at");
  const completed = completedAt === null ? Number.NaN : Date.parse(completedAt);
  return {
    role: roleOf(row),
    status: requiredStringColumn(row, "status"),
    durationMs: Number.isFinite(started) && Number.isFinite(completed) ? Math.max(0, completed - started) : null,
  };
}

const WORK_RUN_PROVIDERS: Readonly<Record<string, string>> = { gemini: "antigravity" };

function workRun(
  row: DynamicRecord,
  sources: UsagePriceSources,
  assumed: AssumedUsageBilling,
): LocalStatsWorkRun | null {
  const run = JSON.parse(requiredStringColumn(row, "message_json"))?.workRun;
  if (!isConversationWorkRun(run)) return null;
  const startedAt = Date.parse(run.startedAt);
  if (!Number.isFinite(startedAt)) return null;
  const endedAt = run.endedAt === null ? null : Date.parse(run.endedAt);
  const agentId = requiredStringColumn(row, "agent_id");
  const usage = workRunUsageRow(agentId, run);
  const tokens = usage ? turnTokens(requiredStringColumn(usage, "tokens_json")) : null;
  const spend = emptyMarionStatsSpend();
  if (usage && tokens) addRecordSpend(spend, usage, tokens, sources, assumed);
  return {
    agentId,
    provider: WORK_RUN_PROVIDERS[run.provider] ?? run.provider,
    kind: run.kind,
    status: run.status,
    folder: run.folder,
    model: run.model,
    startedAt,
    endedAt: endedAt !== null && Number.isFinite(endedAt) ? endedAt : null,
    input: tokens?.input ?? 0,
    output: tokens?.output ?? 0,
    spend,
  };
}

const TABLES = {
  agents: "imported_stat_agents",
  messages: "imported_stat_messages",
  runs: "imported_stat_runs",
} as const;

function oneOf<const T extends readonly string[]>(values: T, value: string, column: string): T[number] {
  const found = values.find((candidate) => candidate === value);
  if (found === undefined) throw new Error(`Invalid SQLite column ${column}.`);
  return found;
}

function usageList(raw: string): MarionStatsExportUsage[] {
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Invalid SQLite column usage_json.");
  return parsed.map((entry: unknown) => {
    const row = databaseRow(entry);
    if (!row) throw new Error("Invalid SQLite column usage_json.");
    return {
      provider: requiredStringColumn(row, "provider"),
      model: requiredStringColumn(row, "model"),
      label: requiredStringColumn(row, "label"),
      input: requiredNumberColumn(row, "input"),
      output: requiredNumberColumn(row, "output"),
    };
  });
}

interface RecordTokens {
  input: number;
  output: number;
  cached: number;
  usage: UsageTokens;
}

function turnTokens(raw: string): RecordTokens {
  const tokens = decodeUsageTokens(JSON.parse(raw));
  const breakdown = usageTokenBreakdown({
    uncachedInputTokens: tokens.uncachedInput ?? 0,
    cachedInputTokens: tokens.cachedInput ?? 0,
    cacheCreationTokens: tokens.cacheCreation ?? 0,
    outputTokens: tokens.output ?? 0,
  });
  const output = tokens.output ?? 0;
  return { input: breakdown.processed - output, output, cached: breakdown.cached, usage: tokens };
}

function addRecordSpend(
  spend: MarionStatsSpend,
  row: DynamicRecord,
  tokens: RecordTokens,
  sources: UsagePriceSources,
  assumed: AssumedUsageBilling,
) {
  const billing = recordedBilling(row, assumed);
  const price = recordPrice(row, tokens.usage, sources, assumed);
  spend.cachedTokens += tokens.cached;
  if (billing === "free") spend.freeTokens += tokens.input + tokens.output;
  if (price.costUsd === null) {
    spend.unpricedTokens += tokens.input + tokens.output;
    return;
  }
  if (billing === "api") spend.apiCostUsd += price.costUsd;
  else if (billing === "subscription") spend.subscriptionValueUsd += price.costUsd;
  else if (billing === "unknown") spend.unknownCostUsd += price.costUsd;
  if (price.estimated) spend.estimatedCostUsd += price.costUsd;
}

export class MarionStatsStore {
  readonly #options: MarionStatsStoreOptions;

  constructor(options: MarionStatsStoreOptions) {
    this.#options = options;
  }

  #counts(db: DatabaseSync): MarionStatsImportCounts {
    const count = (table: string) =>
      requiredNumberColumn(databaseRow(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()) ?? {}, "count");
    return { agents: count(TABLES.agents), messages: count(TABLES.messages), runs: count(TABLES.runs) };
  }

  importStats(exported: MarionStatsExport, importedAt: string): MarionStatsImportOutcome {
    const db = this.#options.database.connection;
    return withTransaction(db, () => {
      const before = this.#counts(db);
      const agent = db.prepare(`INSERT INTO imported_stat_agents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET name = excluded.name, label = excluded.label, kind = excluded.kind,
          avatar_shape = excluded.avatar_shape, avatar_color = excluded.avatar_color,
          avatar_stem_color = excluded.avatar_stem_color, avatar_glow = excluded.avatar_glow,
          imported_at = excluded.imported_at`);
      for (const row of exported.agents)
        agent.run(
          row.id,
          row.name,
          row.label,
          row.kind,
          row.avatar.shape,
          row.avatar.color,
          row.avatar.stemColor,
          row.avatar.glow ? 1 : 0,
          importedAt,
        );
      const message = db.prepare(`INSERT INTO imported_stat_messages VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_agent_id, chat, seq) DO UPDATE SET kind = excluded.kind,
          occurred_at = excluded.occurred_at, usage_json = excluded.usage_json`);
      for (const row of exported.messages)
        message.run(row.agentId, row.chat, row.seq, row.kind, row.at, JSON.stringify(row.usage));
      const run = db.prepare(`INSERT INTO imported_stat_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET source_agent_id = excluded.source_agent_id, provider = excluded.provider,
          kind = excluded.kind, status = excluded.status, folder_path = excluded.folder_path,
          folder_label = excluded.folder_label, model = excluded.model, model_label = excluded.model_label,
          tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out, started_at = excluded.started_at,
          ended_at = excluded.ended_at, duration_ms = excluded.duration_ms`);
      for (const row of exported.runs)
        run.run(
          row.id,
          row.agentId,
          row.provider,
          row.kind,
          row.status,
          row.folderPath,
          row.folderLabel,
          row.model,
          row.modelLabel,
          row.tokensIn,
          row.tokensOut,
          row.startedAt,
          row.endedAt,
          row.durationMs,
        );
      const after = this.#counts(db);
      return {
        read: { agents: exported.agents.length, messages: exported.messages.length, runs: exported.runs.length },
        added: {
          agents: after.agents - before.agents,
          messages: after.messages - before.messages,
          runs: after.runs - before.runs,
        },
      };
    });
  }

  readImported(): ImportedStatsRows {
    const db = this.#options.database.connection;
    let importedAt: string | null = null;
    const agents = databaseRows(db.prepare("SELECT * FROM imported_stat_agents ORDER BY source_id").all()).map(
      (row): MarionStatsExportAgent => {
        const at = requiredStringColumn(row, "imported_at");
        if (!importedAt || at > importedAt) importedAt = at;
        return {
          id: requiredStringColumn(row, "source_id"),
          name: requiredStringColumn(row, "name"),
          label: requiredStringColumn(row, "label"),
          kind: oneOf(MARION_STATS_AGENT_KINDS, requiredStringColumn(row, "kind"), "kind"),
          avatar: {
            shape: optionalStringColumn(row, "avatar_shape"),
            color: optionalStringColumn(row, "avatar_color"),
            stemColor: optionalStringColumn(row, "avatar_stem_color"),
            glow: requiredNumberColumn(row, "avatar_glow") === 1,
          },
        };
      },
    );
    const messages = databaseRows(db.prepare("SELECT * FROM imported_stat_messages").all()).map(
      (row): MarionStatsExportMessage => ({
        agentId: requiredStringColumn(row, "source_agent_id"),
        chat: requiredNumberColumn(row, "chat"),
        seq: requiredNumberColumn(row, "seq"),
        at: requiredNumberColumn(row, "occurred_at"),
        kind: oneOf(MARION_STATS_MESSAGE_KINDS, requiredStringColumn(row, "kind"), "kind"),
        usage: usageList(requiredStringColumn(row, "usage_json")),
      }),
    );
    const runs = databaseRows(db.prepare("SELECT * FROM imported_stat_runs").all()).map(
      (row): MarionStatsExportRun => ({
        id: requiredStringColumn(row, "source_id"),
        agentId: requiredStringColumn(row, "source_agent_id"),
        provider: requiredStringColumn(row, "provider"),
        kind: requiredStringColumn(row, "kind"),
        status: requiredStringColumn(row, "status"),
        folderPath: optionalStringColumn(row, "folder_path"),
        folderLabel: optionalStringColumn(row, "folder_label"),
        model: optionalStringColumn(row, "model"),
        modelLabel: optionalStringColumn(row, "model_label"),
        tokensIn: requiredNumberColumn(row, "tokens_in"),
        tokensOut: requiredNumberColumn(row, "tokens_out"),
        startedAt: requiredNumberColumn(row, "started_at"),
        endedAt: optionalNumberColumn(row, "ended_at"),
        durationMs: requiredNumberColumn(row, "duration_ms"),
      }),
    );
    return { agents, messages, runs, importedAt };
  }

  readLocal(scope: LocalStatsScope = {}): LocalStatsRows {
    const db = this.#options.database.connection;
    const since = databaseRow(db.prepare("SELECT applied_at FROM schema_migrations WHERE version = 15").get());
    const where = usageWhere(scope);
    const all = (query: ScopedWhere) => databaseRows(db.prepare(query.sql).all(...query.params));
    const facts = new Map<string, LocalTurnFacts>();
    for (const row of all(turnFactsQuery(where))) facts.set(requiredStringColumn(row, "turn_id"), turnFacts(row));
    const sessionRoles = new Map<string, LocalStatsTurnRole>();
    for (const row of all(sessionRolesQuery(where))) sessionRoles.set(requiredStringColumn(row, "id"), roleOf(row));
    const roleFor = (sessionId: string, turnId: string): LocalStatsTurnRole =>
      facts.get(turnId)?.role ?? sessionRoles.get(sessionId) ?? "chat";
    const messages: LocalStatsMessage[] = [];
    const turns = new Map<string, LocalStatsTurn>();
    const turnFor = (row: DynamicRecord, at: number) => {
      const agentId = requiredStringColumn(row, "agent_id");
      const sessionId = requiredStringColumn(row, "session_id");
      const turnId = requiredStringColumn(row, "turn_id");
      const provider = requiredStringColumn(row, "provider");
      const model = requiredStringColumn(row, "model");
      const key = JSON.stringify([agentId, sessionId, turnId, provider, model]);
      let turn = turns.get(key);
      if (!turn) {
        const known = facts.get(turnId);
        turn = {
          agentId,
          sessionId,
          turnId,
          provider,
          model,
          at,
          input: 0,
          output: 0,
          role: roleFor(sessionId, turnId),
          status: known?.status ?? null,
          durationMs: known?.durationMs ?? null,
          spend: emptyMarionStatsSpend(),
        };
        turns.set(key, turn);
      } else if (at < turn.at) turn.at = at;
      return turn;
    };
    for (const row of all({
      sql: `SELECT agent_id, session_id, turn_id, provider, model, kind, occurred_at FROM agent_usage_activity ${where.sql}`,
      params: where.params,
    })) {
      const at = Date.parse(requiredStringColumn(row, "occurred_at"));
      if (!Number.isFinite(at)) continue;
      const kind = requiredStringColumn(row, "kind");
      if (kind === "turn") turnFor(row, at);
      else if (kind === "user" || kind === "assistant")
        messages.push({
          agentId: requiredStringColumn(row, "agent_id"),
          at,
          kind,
          provider: requiredStringColumn(row, "provider"),
          model: requiredStringColumn(row, "model"),
          role: roleFor(requiredStringColumn(row, "session_id"), requiredStringColumn(row, "turn_id")),
        });
    }
    const sources = this.#options.prices?.() ?? NO_USAGE_PRICE_SOURCES;
    const assumed = this.#options.assumedBilling?.() ?? {};
    for (const row of all({
      sql: `SELECT agent_id, session_id, turn_id, provider, model, occurred_at, tokens_json, estimated_cost_usd, rate_basis, billing_mode FROM agent_usage_records ${where.sql}`,
      params: where.params,
    })) {
      const at = Date.parse(requiredStringColumn(row, "occurred_at"));
      if (!Number.isFinite(at)) continue;
      const tokens = turnTokens(requiredStringColumn(row, "tokens_json"));
      const turn = turnFor(row, at);
      turn.input += tokens.input;
      turn.output += tokens.output;
      addRecordSpend(turn.spend, row, tokens, sources, assumed);
    }
    const workRuns = all(workRunsQuery(scope))
      .map((row) => workRun(row, sources, assumed))
      .filter((run): run is LocalStatsWorkRun => run !== null);
    const skillLoads = all({
      sql: `SELECT agent_id, session_id, turn_id, provider, model, occurred_at FROM agent_usage_skill_loads ${where.sql}`,
      params: where.params,
    }).flatMap((row): LocalStatsSkillLoad[] => {
      const at = Date.parse(requiredStringColumn(row, "occurred_at"));
      if (!Number.isFinite(at)) return [];
      return [
        {
          agentId: requiredStringColumn(row, "agent_id"),
          at,
          provider: requiredStringColumn(row, "provider"),
          model: requiredStringColumn(row, "model"),
          role: roleFor(requiredStringColumn(row, "session_id"), requiredStringColumn(row, "turn_id")),
        },
      ];
    });
    return {
      messages,
      turns: [...turns.values()],
      workRuns,
      skillLoads,
      since: since ? requiredStringColumn(since, "applied_at") : null,
    };
  }
}
