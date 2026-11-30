import type { AgentProviderId } from "@marion/contracts/agent-providers";
import type { AccountUsage, AccountUsageWindow, ConversationWorkRunProvider } from "@marion/contracts/ipc";
import type { WorkRunSessionUsage } from "@marion/ui/features/conversation/WorkRunCard";

const SESSION_WINDOW_MINUTES = 300;

const USAGE_PROVIDER = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
} as const satisfies Record<ConversationWorkRunProvider, AgentProviderId>;

export function workRunSessionUsage(
  usage: AccountUsage | null | undefined,
  provider: ConversationWorkRunProvider,
): WorkRunSessionUsage | null {
  const limit = usage?.limits.find(
    (candidate) =>
      candidate.id === USAGE_PROVIDER[provider] && candidate.accountId === undefined && !candidate.readFailed,
  );
  if (!limit) return null;
  const windows = [limit.primary, limit.secondary].filter((window): window is AccountUsageWindow => window !== null);
  const session = windows.find((window) => window.windowDurationMins === SESSION_WINDOW_MINUTES) ?? limit.primary;
  return session ? { usedPercent: session.usedPercent, resetsAt: session.resetsAt } : null;
}
