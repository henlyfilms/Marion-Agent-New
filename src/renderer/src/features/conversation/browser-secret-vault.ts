import type { ServerSummary } from "@marion/contracts/ipc";
import type { BrowserSecretVault } from "@marion/ui/features/conversation/BrowserSecretCard";

export function browserSecretVault(server: ServerSummary | undefined): BrowserSecretVault | undefined {
  return server ? { server: null } : undefined;
}
