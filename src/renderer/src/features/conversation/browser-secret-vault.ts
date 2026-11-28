import type { ServerSummary } from "@openbot/contracts/ipc";
import type { BrowserSecretVault } from "@openbot/ui/features/conversation/BrowserSecretCard";

export function browserSecretVault(server: ServerSummary | undefined): BrowserSecretVault | undefined {
  return server ? { server: null } : undefined;
}
