import type { AccountSessionUsage, ConversationWorkRunTokens, ConversationWorkRunUsage } from "@marion/contracts/ipc";

const TASK_TOKEN_BUDGET = 2_000_000;
const WEIGHTS = { input: 1, cached: 0.1, cacheWrite: 1.25, output: 5 } as const;

function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
}

export function tokenIntensity(tokens: ConversationWorkRunTokens): number {
  const weighted =
    tokens.input * WEIGHTS.input +
    tokens.cached * WEIGHTS.cached +
    tokens.cacheWrite * WEIGHTS.cacheWrite +
    tokens.output * WEIGHTS.output;
  return clampPercent((weighted / TASK_TOKEN_BUDGET) * 100);
}

export function withPlanLimit(
  usage: ConversationWorkRunUsage | null,
  start: AccountSessionUsage | null,
  now: AccountSessionUsage | null,
): ConversationWorkRunUsage | null {
  const current = now ?? start;
  if (!usage || !current) return usage;
  const sameWindow = start !== null && start.resetsAt === current.resetsAt && start.usedPercent <= current.usedPercent;
  const startPercent = sameWindow ? start.usedPercent : current.usedPercent;
  const moved = current.usedPercent - startPercent;
  return {
    ...usage,
    limit: { kind: "five-hour", startPercent, usedPercent: current.usedPercent, resetsAt: current.resetsAt },
    ...(moved > 0 ? { taskPercent: clampPercent(moved), taskBasis: "limit" as const } : {}),
  };
}
