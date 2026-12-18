import {
  type AgentAnalytics,
  type AgentAnalyticsInput,
  type AnalyticsAgent,
  AnalyticsInputError,
  type AnalyticsProviderDay,
  decodeAnalyticsAgents,
  decodeAnalyticsProviderDays,
  decodeAnalyticsReport,
  parseAnalyticsRange,
} from "./ipc-agent-analytics";
import { decodeUsageSpend, type UsageSpend } from "./ipc-usage-spend";
import { isDynamicRecord, isString } from "./runtime-values";

export interface HostAnalyticsInput extends Omit<AgentAnalyticsInput, "agentId"> {
  agentId?: string | undefined;
  since?: string | undefined;
}
export interface HostAnalytics extends Omit<AgentAnalytics, "agentId"> {
  agentId?: string | undefined;
  since?: string | undefined;
  agents: AnalyticsAgent[];
  providerDaily: AnalyticsProviderDay[];
  skills?: AnalyticsSkill[] | undefined;
  spend?: UsageSpend | undefined;
}
export interface AnalyticsSkill {
  skill: string;
  loads: number;
  tokens: number;
  estimatedCostUsd: number | null;
  agents: number;
  share: number;
}
const SKILL_NAME_LIMIT = 128;
function decodeAnalyticsSkills(value: unknown): AnalyticsSkill[] {
  if (!Array.isArray(value)) throw new Error("Invalid skill analytics rows.");
  return value.map((row) => {
    if (
      !isDynamicRecord(row) ||
      !isString(row.skill) ||
      !row.skill ||
      row.skill.length > SKILL_NAME_LIMIT ||
      !count(row.loads) ||
      !count(row.tokens) ||
      !count(row.agents) ||
      !(row.estimatedCostUsd === null || (typeof row.estimatedCostUsd === "number" && row.estimatedCostUsd >= 0)) ||
      typeof row.share !== "number" ||
      !(row.share >= 0 && row.share <= 1)
    )
      throw new Error("Invalid skill analytics row.");
    return {
      skill: row.skill,
      loads: row.loads,
      tokens: row.tokens,
      estimatedCostUsd: row.estimatedCostUsd,
      agents: row.agents,
      share: row.share,
    };
  });
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
const SINCE_SLACK_MS = 2 * 86_400_000;

function sinceOf(value: unknown, startDate: string, endDate: string): string {
  if (!isString(value) || value.length > 40) throw new AnalyticsInputError("Invalid analytics start time.");
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    time < Date.parse(startDate) - SINCE_SLACK_MS ||
    time > Date.parse(endDate) + SINCE_SLACK_MS
  )
    throw new AnalyticsInputError("Invalid analytics start time.");
  return new Date(time).toISOString();
}

export function parseHostAnalyticsInput(value: unknown): HostAnalyticsInput {
  const range = parseAnalyticsRange(value);
  if (!isDynamicRecord(value)) throw new AnalyticsInputError("Invalid analytics request.");
  const since = value.since === undefined ? {} : { since: sinceOf(value.since, range.startDate, range.endDate) };
  if (value.agentId === undefined) return { ...range, ...since };
  if (!isString(value.agentId) || !value.agentId || value.agentId.length > 256)
    throw new AnalyticsInputError("Invalid analytics agent filter.");
  return { ...range, ...since, agentId: value.agentId };
}
export function decodeHostAnalytics(value: unknown): HostAnalytics {
  if (!isDynamicRecord(value)) throw new AnalyticsInputError("Invalid analytics request.");
  return {
    ...decodeAnalyticsReport(value),
    ...parseHostAnalyticsInput(value),
    agents: decodeAnalyticsAgents(value.agents),
    providerDaily: decodeAnalyticsProviderDays(value.providerDaily),
    ...(value.skills === undefined ? {} : { skills: decodeAnalyticsSkills(value.skills) }),
    ...(value.spend === undefined ? {} : { spend: decodeUsageSpend(value.spend) }),
  };
}
export function decodeOptionalHostAnalytics(value: unknown): HostAnalytics | null {
  return value === null ? null : decodeHostAnalytics(value);
}
