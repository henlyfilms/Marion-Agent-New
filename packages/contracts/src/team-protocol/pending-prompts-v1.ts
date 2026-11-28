import { AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT, type AgentRuntimePrompt } from "../ipc-agent-runtime";

export const PENDING_PROMPTS_CAPABILITY = "pending-prompts-v1";

const PENDING_PROMPTS_LIMIT = 200;

const PENDING_PROMPTS_BYTES_LIMIT = AGENT_RUNTIME_SNAPSHOT_BYTES_LIMIT;

export function pendingPromptsWithinLimits(prompts: readonly AgentRuntimePrompt[]): AgentRuntimePrompt[] {
  const encoder = new TextEncoder();
  const kept: AgentRuntimePrompt[] = [];
  let bytes = 0;
  for (const prompt of prompts.slice(0, PENDING_PROMPTS_LIMIT)) {
    bytes += encoder.encode(JSON.stringify(prompt)).byteLength;
    if (bytes > PENDING_PROMPTS_BYTES_LIMIT) break;
    kept.push(prompt);
  }
  return kept;
}
