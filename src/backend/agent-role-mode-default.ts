import type { AgentRoleMode } from "@marion/contracts/ipc";

const REPORTER_NAMES: readonly string[] = ["katie", "megan"];
const BUILDING_TITLE = /\b(?:build\w*|engineer\w*|develop\w*|cod(?:e|er|ers|ing)|programm\w*)\b/iu;
const COORDINATOR_TITLE = /\b(?:lead|coordinator|scribe|reporter)\b/iu;
const PURE_COORDINATOR =
  /\bpure(?:ly)?\s+(?:an?\s+)?(?:team\s+)?(?:lead|coordinator|scribe)\b|\b(?:lead|coordinator|scribe)\s+only\b/iu;

export interface AgentRoleModeProfile {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

export function classifiedAgentRoleMode(agent: AgentRoleModeProfile): AgentRoleMode {
  if (REPORTER_NAMES.includes(agent.name.trim().toLowerCase())) return "reporter";
  if (BUILDING_TITLE.test(agent.title)) return "builder_reporter";
  if (COORDINATOR_TITLE.test(agent.title)) return "reporter";
  if (PURE_COORDINATOR.test(agent.description)) return "reporter";
  return "builder_reporter";
}
