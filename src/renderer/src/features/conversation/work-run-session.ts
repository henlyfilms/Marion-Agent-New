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
  return agentSessionUsage(usage, USAGE_PROVIDER[provider]);
}

export function agentSessionUsage(
  usage: AccountUsage | null | undefined,
  provider: string | null | undefined,
  providerAccountId?: string | undefined,
): WorkRunSessionUsage | null {
  if (!usage || !provider) return null;
  const normalized = provider === "gemini" ? "antigravity" : provider;
  const limit =
    (providerAccountId
      ? usage.limits.find(
          (candidate) =>
            candidate.id === normalized && candidate.accountId === providerAccountId && !candidate.readFailed,
        )
      : undefined) ??
    usage.limits.find(
      (candidate) => candidate.id === normalized && candidate.accountId === undefined && !candidate.readFailed,
    );
  if (!limit) return null;
  const windows = [limit.primary, limit.secondary].filter((window): window is AccountUsageWindow => window !== null);
  const session =
    windows.find((window) => window.windowDurationMins === SESSION_WINDOW_MINUTES) ?? limit.primary ?? limit.secondary;
  return session ? { usedPercent: session.usedPercent, resetsAt: session.resetsAt } : null;
}
