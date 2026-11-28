import { isProviderAccountId } from "../ipc-agent-status";
import { isDynamicRecord } from "../runtime-values";

export function decodeLiveVoiceAccount(value: unknown): string | null {
  if (!isDynamicRecord(value) || (value.accountId !== null && !isProviderAccountId(value.accountId)))
    throw new Error("Invalid live voice account.");
  return value.accountId;
}
