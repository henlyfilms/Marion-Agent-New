import { EMPTY_GMAIL_STATUS, type GmailConnectorStatus, parseGmailConnectorStatus } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { PreferenceStore } from "./preference-file";

export function createGmailPreferenceStore(path: string): PreferenceStore<GmailConnectorStatus> {
  return new PreferenceStore({
    path,
    defaultValue: EMPTY_GMAIL_STATUS,
    decode: (parsed) => (isDynamicRecord(parsed) && parsed.version === 1 ? parseGmailConnectorStatus(parsed) : null),
  });
}
