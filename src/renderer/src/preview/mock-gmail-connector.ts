import {
  EMPTY_GMAIL_STATUS,
  type GmailAccount,
  type GmailConnectorStatus,
  type MarionDesktopApi,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";

export function createMockGmailConnector(): MarionDesktopApi["gmailConnector"] {
  let status: GmailConnectorStatus = EMPTY_GMAIL_STATUS;
  let nextId = 1;
  const listeners = new Set<(status: GmailConnectorStatus) => void>();
  const change = (next: GmailConnectorStatus) => {
    status = next;
    for (const listener of listeners) listener(status);
    return status;
  };
  return {
    status: async () => status,
    connect: async ({ address, appPassword }) => {
      if (appPassword.replace(/\s+/gu, "").length !== 16)
        throw new Error(sourceText("error.connector.gmailPasswordInvalid"));
      const known = status.accounts.find((account) => account.address === address);
      const account: GmailAccount = {
        id: known?.id ?? `gmail-${nextId++}`,
        address,
        state: "connected",
        checkedAt: new Date().toISOString(),
      };
      return change({
        ...status,
        accounts: [...status.accounts.filter((other) => other.id !== account.id), account],
      });
    },
    disconnect: async ({ accountId }) =>
      change({ ...status, accounts: status.accounts.filter((account) => account.id !== accountId) }),
    check: async ({ accountId }) =>
      change({
        ...status,
        accounts: status.accounts.map((account) =>
          account.id === accountId ? { ...account, state: "connected", checkedAt: new Date().toISOString() } : account,
        ),
      }),
    setAgents: async ({ agentIds }) => change({ ...status, agentIds }),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
