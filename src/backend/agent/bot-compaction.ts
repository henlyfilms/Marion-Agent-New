import {
  AGENT_COMPACTION_CUSTOM_MAX_TOKENS,
  type AgentCompaction,
  type AgentRoleMode,
  agentCompactionTokens,
  resolveAgentCompaction,
} from "@marion/contracts/ipc";

export interface CompactionBot {
  readonly provider: string;
  readonly compaction?: AgentCompaction | undefined;
  readonly roleMode?: AgentRoleMode | undefined;
}

export function claudeCapsCompaction(bot: CompactionBot, claudeCompactWindow: number | null): boolean {
  return bot.provider === "claude" && claudeCompactWindow !== null && resolveAgentCompaction(bot).mode !== "custom";
}

export function botCompactionTokens(
  bot: CompactionBot,
  contextWindowTokens: number | null,
  claudeCompactWindow: number | null,
): number {
  const tokens = agentCompactionTokens(resolveAgentCompaction(bot), contextWindowTokens);
  return claudeCompactWindow !== null && claudeCapsCompaction(bot, claudeCompactWindow)
    ? Math.min(tokens, claudeCompactWindow)
    : tokens;
}

export function claudeSessionCompactionTokens(bot: CompactionBot, claudeCompactWindow: number | null): number {
  return botCompactionTokens(bot, AGENT_COMPACTION_CUSTOM_MAX_TOKENS, claudeCompactWindow);
}

export function builderRunCompactionTokens(
  bot: Pick<CompactionBot, "compaction"> | undefined,
  claudeCompactWindow: number | null,
): number {
  const compaction: AgentCompaction = bot?.compaction?.mode === "custom" ? bot.compaction : { mode: "builder" };
  return claudeSessionCompactionTokens({ provider: "claude", compaction }, claudeCompactWindow);
}

export function sameAgentCompaction(
  left: Pick<CompactionBot, "compaction" | "roleMode">,
  right: Pick<CompactionBot, "compaction" | "roleMode">,
): boolean {
  const first = resolveAgentCompaction(left);
  const second = resolveAgentCompaction(right);
  if (first.mode !== second.mode) return false;
  return first.mode !== "custom" || second.mode !== "custom" || first.tokens === second.tokens;
}
