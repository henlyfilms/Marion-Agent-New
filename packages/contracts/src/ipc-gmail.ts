import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const GMAIL_LIMITS = {
  accounts: 5,
  agents: 500,
  address: 254,
  appPassword: 64,
  query: 500,
  results: 50,
  text: 40_000,
} as const;

const GMAIL_ACCOUNT_STATES = ["connected", "refused", "unreachable", "no-password", "unread"] as const;
export type GmailAccountState = (typeof GMAIL_ACCOUNT_STATES)[number];

export interface GmailAccount {
  id: string;
  address: string;
  state: GmailAccountState;
  checkedAt: string | null;
  inboxOnly?: boolean;
}

export interface GmailConnectorStatus {
  accounts: GmailAccount[];
  agentIds: string[];
}

export interface GmailConnectInput {
  address: string;
  appPassword: string;
}

export interface GmailAccountReference {
  accountId: string;
}

export interface GmailAgentsInput {
  agentIds: string[];
}

const GMAIL_ADDRESS = /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9-]{1,63}){1,8}$/u;

export function gmailAddress(typed: string): string | null {
  const address = typed.trim().toLowerCase();
  return address.length <= GMAIL_LIMITS.address && GMAIL_ADDRESS.test(address) ? address : null;
}

export const EMPTY_GMAIL_STATUS: GmailConnectorStatus = { accounts: [], agentIds: [] };

function parseGmailAccount(value: unknown): GmailAccount | null {
  if (
    !isDynamicRecord(value) ||
    !isString(value.id) ||
    !isString(value.address) ||
    !isOneOf(GMAIL_ACCOUNT_STATES, value.state) ||
    !(value.checkedAt === null || isString(value.checkedAt))
  )
    return null;
  return {
    id: value.id,
    address: value.address,
    state: value.state,
    checkedAt: value.checkedAt,
    ...(value.inboxOnly === true ? { inboxOnly: true } : {}),
  };
}

export function parseGmailConnectorStatus(value: unknown): GmailConnectorStatus | null {
  if (!isDynamicRecord(value) || !Array.isArray(value.accounts) || !Array.isArray(value.agentIds)) return null;
  const accounts = value.accounts.flatMap((item) => parseGmailAccount(item) ?? []);
  if (accounts.length !== value.accounts.length || !value.agentIds.every(isString)) return null;
  return { accounts, agentIds: [...value.agentIds] };
}
