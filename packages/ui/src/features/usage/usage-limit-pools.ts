import type { AgentProviderId } from "@marion/contracts/ipc";
import {
  type UsagePanelPool,
  type UsagePanelWindow,
  usagePanelElapsedShare,
  usagePanelPool,
} from "@marion/contracts/usage-panel";
import type { AccountUsageProviderRow, AccountUsageWindowRow } from "../account/account-usage-view";

export interface UsageLimitAccount {
  key: string;
  provider: AgentProviderId;
  accountId: string | null;
  name: string;
  credits: number;
}

export interface UsageLimitSegment {
  account: UsageLimitAccount;
  window: AccountUsageWindowRow;
  remainingPercent: number;
  usedPercent: number;
  paceRemainingPercent: number | null;
  refills: boolean;
}

export type UsageLimitColumn = UsageLimitSegment | { account: UsageLimitAccount; window: null };

export interface UsageLimitPoolWindow {
  key: string;
  label: string;
  columns: UsageLimitColumn[];
  pool: UsagePanelPool;
  nextRefill: { percent: number; atMs: number } | null;
}

export interface UsageLimitProviderPool {
  provider: AgentProviderId;
  accounts: UsageLimitAccount[];
  windows: UsageLimitPoolWindow[];
  readFailed: boolean;
}

export function planLimitUsedPercent(remainingPercent: number): number {
  if (!Number.isFinite(remainingPercent)) return 0;
  return Math.max(0, Math.min(100, Math.round((100 - remainingPercent) * 10) / 10));
}

export function visiblePlanLimitRows(rows: readonly AccountUsageProviderRow[]): AccountUsageProviderRow[] {
  return rows.filter((row) => row.reportsUsage && (row.windows.length > 0 || row.readFailed));
}

function usageLimitRemaining(remainingPercent: number): number {
  return Number.isFinite(remainingPercent) ? Math.round(Math.max(0, Math.min(100, remainingPercent))) : 0;
}

function panelWindow(window: AccountUsageWindowRow): UsagePanelWindow {
  return {
    usedPercent: 100 - usageLimitRemaining(window.remainingPercent),
    resetsAtMs: window.resetsAt === null ? null : window.resetsAt * 1_000,
    durationMins: window.durationMins,
  };
}

function windowKey(window: AccountUsageWindowRow): string {
  return window.group ? `${window.group.name}\u0000${window.group.window}` : window.label;
}

export function usageLimitPools(input: {
  rows: readonly AccountUsageProviderRow[];
  accountName: (row: AccountUsageProviderRow) => string;
  credits: (provider: AgentProviderId, accountId: string | null) => number;
  now: number;
}): UsageLimitProviderPool[] {
  const byProvider = new Map<AgentProviderId, AccountUsageProviderRow[]>();
  for (const row of visiblePlanLimitRows(input.rows)) {
    const list = byProvider.get(row.provider) ?? [];
    list.push(row);
    byProvider.set(row.provider, list);
  }
  return [...byProvider].map(([provider, rows]) => {
    const accounts = rows.map((row) => ({
      key: `${row.provider}\u0000${row.accountId ?? ""}`,
      provider: row.provider,
      accountId: row.accountId,
      name: input.accountName(row),
      credits: input.credits(row.provider, row.accountId),
    }));
    const order: string[] = [];
    const labels = new Map<string, string>();
    const segments = new Map<string, Map<string, UsageLimitSegment>>();
    rows.forEach((row, index) => {
      const account = accounts[index];
      if (!account) return;
      for (const window of row.windows) {
        const key = windowKey(window);
        if (!labels.has(key)) {
          order.push(key);
          labels.set(key, window.label);
        }
        const remainingPercent = usageLimitRemaining(window.remainingPercent);
        const elapsed = usagePanelElapsedShare(panelWindow(window), input.now);
        const members = segments.get(key) ?? new Map<string, UsageLimitSegment>();
        members.set(account.key, {
          account,
          window,
          remainingPercent,
          usedPercent: 100 - remainingPercent,
          paceRemainingPercent: elapsed === null ? null : Math.round((1 - elapsed) * 100),
          refills: window.resetsAt !== null && window.resetsAt * 1_000 > input.now && remainingPercent < 100,
        });
        segments.set(key, members);
      }
    });
    const windows = order.flatMap((key) => {
      const members = segments.get(key) ?? new Map<string, UsageLimitSegment>();
      const pool = usagePanelPool(
        [...members.values()].map((segment) => panelWindow(segment.window)),
        input.now,
      );
      if (!pool) return [];
      const refill = [...members.values()]
        .filter((segment) => segment.refills && segment.window.resetsAt !== null)
        .sort((a, b) => (a.window.resetsAt ?? 0) - (b.window.resetsAt ?? 0))[0];
      return [
        {
          key,
          label: labels.get(key) ?? key,
          columns: accounts.map((account) => members.get(account.key) ?? { account, window: null }),
          pool,
          nextRefill:
            refill && refill.window.resetsAt !== null
              ? {
                  percent: Math.round(refill.usedPercent / Math.max(1, accounts.length)),
                  atMs: refill.window.resetsAt * 1_000,
                }
              : null,
        },
      ];
    });
    return { provider, accounts, windows, readFailed: rows.every((row) => row.readFailed) };
  });
}

export function usageLimitBinding(pool: UsageLimitProviderPool): UsageLimitPoolWindow | null {
  return pool.windows.reduce<UsageLimitPoolWindow | null>(
    (lowest, window) =>
      lowest === null || window.pool.remainingPercent < lowest.pool.remainingPercent ? window : lowest,
    null,
  );
}
