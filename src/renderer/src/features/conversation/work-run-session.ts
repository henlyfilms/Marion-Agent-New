import { type AgentProviderId, isAgentProvider } from "@marion/contracts/agent-providers";
import { type AccountUsage, accountSessionUsage, type ConversationWorkRunProvider } from "@marion/contracts/ipc";
import type { WorkRunSessionUsage } from "@marion/ui/features/conversation/WorkRunCard";

const USAGE_PROVIDER = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
  antigravity: "antigravity",
  opencode: "opencode",
  ollama: "ollama",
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
  const normalized = provider === "gemini" ? "antigravity" : provider;
  return isAgentProvider(normalized) ? accountSessionUsage(usage, normalized, providerAccountId) : null;
}
