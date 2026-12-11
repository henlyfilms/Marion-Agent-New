import type { DatabaseSync } from "node:sqlite";
import { createMarionLogger } from "@marion/logging";
import type { MarionMigration } from "./migration";
import { type DynamicRecord, isDynamicRecord, isString } from "./runtime-values";

const REMOVED_PROVIDER = "cursor";
const REPLACEMENT_RUNTIME = { provider: "codex", model: "gpt-6.2-sol", reasoningEffort: "medium" } as const;
const NESTED_RUNTIMES = ["pendingRuntime", "usageLimitReturn"] as const;
const PROVIDER_ACCOUNTS = ["providerAccountId", "pinnedAccountId"] as const;

const logger = createMarionLogger("marion-database-schema");

function usesRemovedProvider(value: unknown): boolean {
  return isDynamicRecord(value) && value.provider === REMOVED_PROVIDER;
}

function withoutKeys(record: DynamicRecord, keys: readonly string[]): DynamicRecord {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
}

function agentWithoutRemovedProvider(agent: DynamicRecord): DynamicRecord | null {
  const moved = agent.provider === REMOVED_PROVIDER;
  const dropped = [
    ...(moved ? PROVIDER_ACCOUNTS : []),
    ...NESTED_RUNTIMES.filter((key) => usesRemovedProvider(agent[key])),
  ];
  const backups = agent.backupModels;
  const order =
    isDynamicRecord(backups) && Array.isArray(backups.order) && backups.order.some(usesRemovedProvider)
      ? backups.order.filter((choice) => !usesRemovedProvider(choice))
      : null;
  if (!moved && dropped.length === 0 && order === null) return null;
  return {
    ...withoutKeys(agent, dropped),
    ...(moved ? { ...REPLACEMENT_RUNTIME, followsDefaultModel: true, followsDefaultEffort: true } : {}),
    ...(order === null || !isDynamicRecord(backups) ? {} : { backupModels: { ...backups, order } }),
  };
}

function parsedAgent(json: string): DynamicRecord | null {
  try {
    const value = JSON.parse(json);
    return isDynamicRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function moveAgentsOffRemovedProvider(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT agent_id, agent_json FROM projection_agents
       WHERE json_valid(agent_json) AND instr(agent_json, '"cursor"') > 0`,
    )
    .all();
  const update = db.prepare("UPDATE projection_agents SET agent_json = ?, model = ? WHERE agent_id = ?");
  let moved = 0;
  for (const row of rows) {
    if (!isDynamicRecord(row) || !isString(row.agent_id) || !isString(row.agent_json)) continue;
    const agent = parsedAgent(row.agent_json);
    const next = agent ? agentWithoutRemovedProvider(agent) : null;
    if (!next) continue;
    update.run(JSON.stringify(next), isString(next.model) ? next.model : REPLACEMENT_RUNTIME.model, row.agent_id);
    if (agent?.provider === REMOVED_PROVIDER) moved += 1;
  }
  return moved;
}

function removeCursorProvider(db: DatabaseSync, appliedAt: string): void {
  const moved = moveAgentsOffRemovedProvider(db);
  db.prepare(
    `UPDATE projection_provider_sessions SET state = 'inactive', updated_at = ?
     WHERE provider = ? AND state = 'active'`,
  ).run(appliedAt, REMOVED_PROVIDER);
  if (moved > 0)
    logger.info("Agents that used Cursor now use the default provider.", {
      count: moved,
      provider: REPLACEMENT_RUNTIME.provider,
      model: REPLACEMENT_RUNTIME.model,
    });
}

export const migration: MarionMigration = {
  version: 74,
  name: "remove-cursor-provider",
  up: removeCursorProvider,
};
