import { type AgentProviderId, isAgentProvider } from "@marion/contracts/agent-providers";
import {
  type ConversationWorkRun,
  type ConversationWorkRunProvider,
  type ConversationWorkRunTokens,
  isConversationWorkRun,
  isReasoningEffort,
  SESSION_LIST_LIMIT,
  type SessionList,
  type SessionRow,
  type SessionStatus,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { tokenIntensity } from "../agent/coder-usage-meter";
import type { DatabaseCore } from "./database-core";
import {
  databaseRows,
  decodeConversationMessageJson,
  optionalNumberColumn,
  optionalStringColumn,
  requiredStringColumn,
} from "./database-rows";

const WORK_RUN_PROVIDER = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
} as const satisfies Record<ConversationWorkRunProvider, AgentProviderId>;

const PROVIDER_SESSION_STATUS: Readonly<Record<string, SessionStatus>> = {
  active: "active",
  inactive: "inactive",
  failed: "failed",
};

const WORK_RUNS_SQL = `
  SELECT message.message_id, message.thread_id, message.message_json, thread.agent_id,
         CASE WHEN side.thread_id IS NULL THEN NULL ELSE COALESCE(side.legacy_task_id, side.thread_id) END AS task_id
  FROM projection_thread_messages AS message
  JOIN projection_threads AS thread ON thread.thread_id = message.thread_id
  LEFT JOIN projection_agent_threads AS side ON side.thread_id = message.thread_id
  WHERE message.item_type = 'work_run'
  ORDER BY message.created_at DESC
  LIMIT ?`;

const PROVIDER_SESSIONS_SQL = `
  SELECT session.id, session.thread_id, session.provider, session.model, session.effort, session.state,
         session.created_at, session.updated_at, thread.agent_id,
         CASE WHEN side.thread_id IS NULL THEN NULL ELSE COALESCE(side.legacy_task_id, side.thread_id) END AS task_id,
         side.title AS task_title
  FROM projection_provider_sessions AS session
  JOIN projection_threads AS thread ON thread.thread_id = session.thread_id
  LEFT JOIN projection_agent_threads AS side ON side.thread_id = session.thread_id
  ORDER BY session.created_at DESC
  LIMIT ?`;

const SESSION_USAGE_SQL = `
  SELECT session_id,
         SUM(COALESCE(json_extract(tokens_json, '$.uncachedInput'), 0)) AS input,
         SUM(COALESCE(json_extract(tokens_json, '$.cachedInput'), 0)) AS cached,
         SUM(COALESCE(json_extract(tokens_json, '$.cacheCreation'), 0)) AS cache_write,
         SUM(COALESCE(json_extract(tokens_json, '$.output'), 0)) AS output,
         SUM(estimated_cost_usd) AS cost
  FROM agent_usage_records
  WHERE agent_id = ? AND occurred_at >= ?
  GROUP BY session_id`;

interface ReporterUsage {
  tokens: ConversationWorkRunTokens;
  cost: number | null;
}

function count(value: number | null): number {
  return value !== null && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function workRunRow(row: DynamicRecord, run: ConversationWorkRun): SessionRow {
  const cloud = run.kind === "cloud";
  return {
    id: `work-run:${run.id}`,
    kind: cloud ? "cloud" : "builder",
    agentId: requiredStringColumn(row, "agent_id"),
    threadId: requiredStringColumn(row, "thread_id"),
    taskId: optionalStringColumn(row, "task_id"),
    messageId: requiredStringColumn(row, "message_id"),
    provider: WORK_RUN_PROVIDER[run.provider],
    model: run.model,
    effort: run.effort,
    title: run.title,
    folder: run.folder,
    url: run.url,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    context: run.context ?? null,
    usage: run.usage ?? null,
    costEstimated: false,
  };
}

function normalizeSessionProvider(value: unknown): AgentProviderId | null {
  if (value === "gemini") return "antigravity";
  return isAgentProvider(value) ? value : null;
}

function parsedWorkRun(json: string): ConversationWorkRun | null {
  try {
    const raw = decodeConversationMessageJson(json).workRun;
    if (!raw || typeof raw !== "object") return null;
    const normalized =
      "provider" in raw && String(raw.provider) === "antigravity" ? { ...raw, provider: "gemini" as const } : raw;
    return isConversationWorkRun(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

export class SessionListQueries {
  readonly #core: DatabaseCore;

  constructor(core: DatabaseCore) {
    this.#core = core;
  }

  list(): SessionList {
    const builders = this.#workRuns();
    const reporters = this.#reporters();
    const sessions = [...builders.rows, ...reporters.rows].toSorted((left, right) =>
      right.startedAt.localeCompare(left.startedAt),
    );
    return { sessions, truncated: builders.truncated || reporters.truncated };
  }

  #workRuns(): { rows: SessionRow[]; truncated: boolean } {
    const rows = databaseRows(this.#core.connection.prepare(WORK_RUNS_SQL).all(SESSION_LIST_LIMIT + 1));
    return {
      truncated: rows.length > SESSION_LIST_LIMIT,
      rows: rows.slice(0, SESSION_LIST_LIMIT).flatMap((row) => {
        const run = parsedWorkRun(requiredStringColumn(row, "message_json"));
        return run ? [workRunRow(row, run)] : [];
      }),
    };
  }

  #reporters(): { rows: SessionRow[]; truncated: boolean } {
    const rows = databaseRows(this.#core.connection.prepare(PROVIDER_SESSIONS_SQL).all(SESSION_LIST_LIMIT + 1));
    const kept = rows.slice(0, SESSION_LIST_LIMIT).filter((row) => normalizeSessionProvider(row.provider) !== null);
    const usage = this.#reporterUsage(kept);
    return {
      truncated: rows.length > SESSION_LIST_LIMIT,
      rows: kept.flatMap((row): SessionRow[] => {
        const provider = normalizeSessionProvider(row.provider);
        if (!provider) return [];
        const id = requiredStringColumn(row, "id");
        const status = PROVIDER_SESSION_STATUS[requiredStringColumn(row, "state")] ?? "inactive";
        const effort = row.effort;
        const spent = usage.get(id);
        const tokens = spent?.tokens;
        return [
          {
            id: `provider:${id}`,
            kind: "reporter",
            agentId: requiredStringColumn(row, "agent_id"),
            threadId: requiredStringColumn(row, "thread_id"),
            taskId: optionalStringColumn(row, "task_id"),
            messageId: null,
            provider,
            model: optionalStringColumn(row, "model"),
            effort: isReasoningEffort(effort) ? effort : null,
            title: optionalStringColumn(row, "task_title"),
            folder: null,
            url: null,
            status,
            startedAt: requiredStringColumn(row, "created_at"),
            endedAt: status === "active" ? null : requiredStringColumn(row, "updated_at"),
            context: null,
            usage: tokens
              ? {
                  tokens,
                  costUsd: spent.cost,
                  limit: null,
                  taskPercent: tokenIntensity(tokens),
                  taskBasis: "tokens",
                  sessions: 1,
                  contextTokens: null,
                }
              : null,
            costEstimated: spent?.cost !== null && spent?.cost !== undefined,
          },
        ];
      }),
    };
  }

  #reporterUsage(rows: readonly DynamicRecord[]): Map<string, ReporterUsage> {
    const since = new Map<string, string>();
    for (const row of rows) {
      const agentId = requiredStringColumn(row, "agent_id");
      const createdAt = requiredStringColumn(row, "created_at");
      const earliest = since.get(agentId);
      if (earliest === undefined || createdAt < earliest) since.set(agentId, createdAt);
    }
    const wanted = new Set(rows.map((row) => requiredStringColumn(row, "id")));
    const usage = new Map<string, ReporterUsage>();
    const statement = this.#core.connection.prepare(SESSION_USAGE_SQL);
    for (const [agentId, from] of since) {
      for (const row of databaseRows(statement.all(agentId, from))) {
        const sessionId = requiredStringColumn(row, "session_id");
        if (!wanted.has(sessionId)) continue;
        const tokens = {
          input: count(optionalNumberColumn(row, "input")),
          cached: count(optionalNumberColumn(row, "cached")),
          cacheWrite: count(optionalNumberColumn(row, "cache_write")),
          output: count(optionalNumberColumn(row, "output")),
          reasoning: 0,
        };
        if (tokens.input + tokens.cached + tokens.cacheWrite + tokens.output === 0) continue;
        const cost = optionalNumberColumn(row, "cost");
        usage.set(sessionId, { tokens, cost: cost !== null && Number.isFinite(cost) && cost >= 0 ? cost : null });
      }
    }
    return usage;
  }
}
