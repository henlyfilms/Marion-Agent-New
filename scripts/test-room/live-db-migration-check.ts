import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isAgentRoleMode } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { migrateMarionDatabase } from "../../src/backend/marion-database-schema";

const logger = createMarionLogger("live-db-migration-check");
const OUT = resolve(import.meta.dirname, "../../.marion-build/test-room");
const LIVE_FOLDER = "Library/Application Support/Marion Agent Next";

function sourcePath(): string {
  const argument = process.argv.find((value) => value.startsWith("--db="));
  if (!argument) throw new Error("Give --db=<path to a COPY of marion.db>. Never give the live file.");
  const path = resolve(argument.slice("--db=".length));
  if (path.includes(LIVE_FOLDER)) throw new Error("This check refuses the live data folder. Give a backup copy.");
  if (!existsSync(path)) throw new Error(`${path} does not exist.`);
  return path;
}

function tableCounts(db: DatabaseSync): Map<string, number> {
  const counts = new Map<string, number>();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  for (const table of tables) {
    const name = String(table.name);
    if (name.includes("_fts") && !name.endsWith("_fts")) continue;
    const row = db.prepare(`SELECT count(*) AS total FROM "${name.replaceAll('"', '""')}"`).get();
    counts.set(name, Number(row?.total ?? 0));
  }
  return counts;
}

function agents(db: DatabaseSync): Map<string, string> {
  const rows = db.prepare("SELECT agent_id, agent_json FROM projection_agents ORDER BY agent_id").all();
  return new Map(rows.map((row) => [String(row.agent_id), String(row.agent_json)]));
}

function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT max(version) AS version FROM schema_migrations").get();
  return Number(row?.version ?? 0);
}

function withoutRoleMode(json: string): string {
  const value = JSON.parse(json);
  assert.ok(isDynamicRecord(value), "An agent row is not a JSON object.");
  const { roleMode: _roleMode, ...rest } = value;
  return JSON.stringify(rest);
}

const source = sourcePath();
const folder = mkdtempSync(join(tmpdir(), "marion-live-db-check-"));
const copy = join(folder, "marion.db");
copyFileSync(source, copy);
for (const suffix of ["-wal", "-shm"]) {
  if (existsSync(`${source}${suffix}`)) copyFileSync(`${source}${suffix}`, `${copy}${suffix}`);
}

const checks: string[] = [];
try {
  const db = new DatabaseSync(copy);
  try {
    const versionBefore = schemaVersion(db);
    const countsBefore = tableCounts(db);
    const agentsBefore = agents(db);

    migrateMarionDatabase(db);

    const versionAfter = schemaVersion(db);
    const countsAfter = tableCounts(db);
    const agentsAfter = agents(db);

    assert.ok(versionAfter >= versionBefore, "The schema version went down.");
    checks.push(`schema version ${versionBefore} -> ${versionAfter}`);

    for (const [table, before] of countsBefore) {
      if (table === "schema_migrations") continue;
      assert.equal(countsAfter.get(table), before, `Row count changed in ${table}.`);
    }
    checks.push(`${countsBefore.size} tables keep their row counts`);

    assert.deepEqual([...agentsAfter.keys()], [...agentsBefore.keys()], "The set of agents changed.");
    const roles: Record<string, number> = {};
    const roleByAgent: { name: string; title: string; roleMode: string }[] = [];
    for (const [agentId, before] of agentsBefore) {
      const after = agentsAfter.get(agentId);
      assert.ok(after, `Agent ${agentId} is gone.`);
      assert.equal(withoutRoleMode(after), withoutRoleMode(before), `Another field of agent ${agentId} changed.`);
      const parsed = JSON.parse(after);
      assert.ok(isDynamicRecord(parsed) && isAgentRoleMode(parsed.roleMode), `Agent ${agentId} has no valid role.`);
      roles[parsed.roleMode] = (roles[parsed.roleMode] ?? 0) + 1;
      roleByAgent.push({ name: String(parsed.name), title: String(parsed.title), roleMode: parsed.roleMode });
    }
    checks.push(`${agentsBefore.size} agents keep every other field; roles ${JSON.stringify(roles)}`);

    const integrity = db.prepare("PRAGMA integrity_check").all();
    assert.deepEqual(
      integrity.map((row) => String(row.integrity_check)),
      ["ok"],
      "The integrity check failed.",
    );
    const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
    assert.equal(foreignKeys.length, 0, "The foreign key check failed.");
    checks.push("integrity_check ok, foreign_key_check clean");

    migrateMarionDatabase(db);
    assert.deepEqual([...agents(db).values()], [...agentsAfter.values()], "A second run changed the agents.");
    checks.push("a second migration run changes nothing");

    mkdirSync(OUT, { recursive: true });
    writeFileSync(
      join(OUT, "live-db-migration-check.json"),
      `${JSON.stringify({ source, checks, agents: roleByAgent }, null, 2)}\n`,
      "utf8",
    );
    for (const check of checks) logger.info(`PASS ${check}`);
    for (const agent of roleByAgent) logger.info(`${agent.roleMode.padEnd(16)} ${agent.name} (${agent.title})`);
  } finally {
    db.close();
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
