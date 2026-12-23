import { readFile } from "node:fs/promises";
import type { AgentApiKeys } from "../../backend/agent-api-keys";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ApprovalAutomation } from "../approval-automation-store";
import type { BotBelongings, BotKey, MovableBot } from "./move-station";

type Approvals = Pick<ApprovalAutomation, "current" | "set">;

export async function readBelongings(
  agentId: string,
  apiKeys: AgentApiKeys,
  approvals: Approvals,
): Promise<BotBelongings> {
  const saved = await runCauseEffect(apiKeys.list(agentId));
  const keys: BotKey[] = [];
  for (const { name, path, source } of saved)
    if (source !== "vault") keys.push({ name, value: await readFile(path, "utf8") });
  return { keys, autoApprove: approvals.current().autoApproveOverrides[agentId] ?? null };
}

export async function giveBelongings(
  agent: MovableBot,
  { keys, autoApprove }: BotBelongings,
  apiKeys: AgentApiKeys,
  approvals: Approvals,
): Promise<void> {
  for (const { name, value } of keys)
    if (!(await runCauseEffect(apiKeys.has(agent.id, name)))) await runCauseEffect(apiKeys.save(agent, name, value));
  if (autoApprove !== null) await runCauseEffect(approvals.set({ agentId: agent.id, autoApprove }));
}
