import { isAgentPendingRuntime } from "../ipc-agents";
import { isDynamicRecord, isString } from "../runtime-values";
import { TEAM_API_ROUTES } from "../team-api-routes";
import { type AdminDecoder, fields, string } from "./admin-wire";
import { OPEN_PROVIDER_ID } from "./provider-aware-codec";
import type { TeamProtocolV8BaseJsonValue } from "./v8-base";

export const AGENT_PENDING_RUNTIME_CAPABILITY = "agent-pending-runtime-v1";

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\],=-]{0,159}$/u;
const ACCOUNT_ID = /^(?:default|a[0-9a-f]{16})$/u;

const pattern =
  (expression: RegExp): AdminDecoder =>
  (value) => {
    if (!isString(value) || !expression.test(value)) throw new Error("Invalid pending runtime.");
    return value;
  };
const runtimeFields = {
  provider: pattern(OPEN_PROVIDER_ID),
  model: pattern(MODEL),
  reasoningEffort: string(32),
};
const account = { providerAccountId: pattern(ACCOUNT_ID) };
const runtime = fields(runtimeFields, account);

export function isAgentListRoute(method: string, path: string): boolean {
  return method === "GET" && new URL(path, "http://openbot.invalid").pathname === TEAM_API_ROUTES.agents.all;
}

export function withAgentPendingRuntimes(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
  sending = false,
): TeamProtocolV8BaseJsonValue {
  if (!Array.isArray(projected) || !Array.isArray(source)) return projected;
  const sourceAgents: unknown[] = source;
  return projected.map((agent, index) => {
    const from = sourceAgents[index];
    if (!isDynamicRecord(agent) || !isDynamicRecord(from) || from.id !== agent.id) return agent;
    if (from.pendingRuntime === undefined) return agent;
    let pendingRuntime: TeamProtocolV8BaseJsonValue;
    try {
      pendingRuntime = runtime(from.pendingRuntime);
    } catch (error) {
      if (sending) return agent;
      throw error;
    }
    return sending || isAgentPendingRuntime(pendingRuntime) ? { ...agent, pendingRuntime } : agent;
  });
}

export function withEventAgentPendingRuntimes(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
  sending = false,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || !isDynamicRecord(source)) return projected;
  const key = projected.type === "bots-changed" ? "bots" : projected.type === "agents-changed" ? "agents" : null;
  if (!key || projected[key] === undefined) return projected;
  const from = source.bots ?? source.agents;
  return { ...projected, [key]: withAgentPendingRuntimes(projected[key], from, sending) };
}
