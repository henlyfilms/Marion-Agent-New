import type { DatabaseSync } from "node:sqlite";
import { createMarionLogger } from "@marion/logging";
import type { MarionMigration } from "./migration";
import { type DynamicRecord, isDynamicRecord, isString } from "./runtime-values";

const ROLE_MODES: readonly unknown[] = ["builder", "reporter", "builder_reporter"];
const REPORTER_NAMES: readonly string[] = ["katie", "megan"];
const BUILDING_TITLE = /\b(?:build\w*|engineer\w*|develop\w*|cod(?:e|er|ers|ing)|programm\w*)\b/iu;
const COORDINATOR_TITLE = /\b(?:lead|coordinator|scribe|reporter)\b/iu;
const PURE_COORDINATOR =
  /\bpure(?:ly)?\s+(?:an?\s+)?(?:team\s+)?(?:lead|coordinator|scribe)\b|\b(?:lead|coordinator|scribe)\s+only\b/iu;

const logger = createMarionLogger("marion-database-schema");

function textOf(value: unknown): string {
  return isString(value) ? value : "";
}

function classifiedRoleMode(agent: DynamicRecord): "reporter" | "builder_reporter" {
  const title = textOf(agent.title);
  if (REPORTER_NAMES.includes(textOf(agent.name).trim().toLowerCase())) return "reporter";
  if (BUILDING_TITLE.test(title)) return "builder_reporter";
  if (COORDINATOR_TITLE.test(title)) return "reporter";
  if (PURE_COORDINATOR.test(textOf(agent.description))) return "reporter";
  return "builder_reporter";
}

function parsedAgent(json: string): DynamicRecord | null {
  try {
    const value = JSON.parse(json);
    return isDynamicRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function withRoleMode(json: string, agent: DynamicRecord, roleMode: string): string {
  if (Object.hasOwn(agent, "roleMode")) return JSON.stringify({ ...agent, roleMode });
  const end = json.lastIndexOf("}");
  const separator = Object.keys(agent).length === 0 ? "" : ",";
  return `${json.slice(0, end)}${separator}"roleMode":${JSON.stringify(roleMode)}${json.slice(end)}`;
}

function setAgentRoleModes(db: DatabaseSync): void {
  const rows = db.prepare("SELECT agent_id, agent_json FROM projection_agents WHERE json_valid(agent_json)").all();
  const update = db.prepare("UPDATE projection_agents SET agent_json = ? WHERE agent_id = ?");
  const counts = { reporter: 0, builder_reporter: 0 };
  for (const row of rows) {
    if (!isDynamicRecord(row) || !isString(row.agent_id) || !isString(row.agent_json)) continue;
    const agent = parsedAgent(row.agent_json);
    if (!agent || ROLE_MODES.includes(agent.roleMode)) continue;
    const roleMode = classifiedRoleMode(agent);
    update.run(withRoleMode(row.agent_json, agent, roleMode), row.agent_id);
    counts[roleMode] += 1;
  }
  if (counts.reporter + counts.builder_reporter > 0) logger.info("Agents now have a role.", counts);
}

export const migration: MarionMigration = {
  version: 75,
  name: "agent-role-mode",
  up: setAgentRoleModes,
};
