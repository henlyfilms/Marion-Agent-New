import { readFile } from "node:fs/promises";
import type { AgentApiKeys } from "../../backend/agent-api-keys";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ApprovalAutomation } from "../approval-automation-store";
import type { BotBelongings, BotKey, MovableBot } from "./move-station";

type Approvals = Pick<ApprovalAutomation, "current" | "set">;

async function ownKeys(agentId: string, apiKeys: AgentApiKeys): Promise<BotKey[]> {
  const keys: BotKey[] = [];
  for (const { name, path, source } of await runCauseEffect(apiKeys.list(agentId)))
    if (source !== "vault") keys.push({ name, value: await readFile(path, "utf8") });
  return keys;
}

export async function readBelongings(
  agentId: string,
  apiKeys: AgentApiKeys,
  approvals: Approvals,
): Promise<BotBelongings> {
  return {
    keys: await ownKeys(agentId, apiKeys),
    complete: apiKeys.readable(),
    autoApprove: approvals.current().autoApproveOverrides[agentId] ?? null,
  };
}

export async function giveBelongings(
  agent: Pick<MovableBot, "id" | "name">,
  { keys, complete, autoApprove }: BotBelongings,
  apiKeys: AgentApiKeys,
  approvals: Approvals,
): Promise<void> {
  const here = new Map((await ownKeys(agent.id, apiKeys)).map(({ name, value }) => [name, value]));
  for (const { name, value } of keys)
    if (here.get(name) !== value) await runCauseEffect(apiKeys.save(agent, name, value));
  const arrived = new Set(keys.map(({ name }) => name));
  if (complete && apiKeys.readable())
    for (const name of here.keys()) if (!arrived.has(name)) await runCauseEffect(apiKeys.remove(agent.id, name));
  if (autoApprove !== null) await runCauseEffect(approvals.set({ agentId: agent.id, autoApprove }));
}
