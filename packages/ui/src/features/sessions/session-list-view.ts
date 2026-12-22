import type { AgentProviderId, SessionRow } from "@marion/contracts/ipc";
import { isLiveSession, workRunTokenTotal } from "@marion/contracts/ipc";

export const SESSION_KIND_FILTERS = ["all", "reporter", "builder", "cloud"] as const;
export type SessionKindFilter = (typeof SESSION_KIND_FILTERS)[number];

export const SESSION_SORTS = ["recent", "longest", "usage", "context"] as const;
export type SessionSort = (typeof SESSION_SORTS)[number];

export const SESSIONS_VIEWS = ["marion", "desktop"] as const;
export type SessionsView = (typeof SESSIONS_VIEWS)[number];

export const ALL = "all";

export interface SessionFilters {
  kind: SessionKindFilter;
  provider: AgentProviderId | typeof ALL;
  agentId: string;
  sort: SessionSort;
}

export const DEFAULT_SESSION_FILTERS: SessionFilters = { kind: ALL, provider: ALL, agentId: ALL, sort: "recent" };

function time(value: string | null, fallback: number): number {
  const parsed = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function sessionDurationMs(row: SessionRow, now: number): number {
  const end = isLiveSession(row.status) ? now : time(row.endedAt, now);
  return Math.max(0, end - time(row.startedAt, now));
}

export function sessionTokens(row: SessionRow): number {
  return row.usage ? workRunTokenTotal(row.usage.tokens) : 0;
}

function sessionContextShare(row: SessionRow): number {
  return row.context ? row.context.used / row.context.window : -1;
}

function matches(row: SessionRow, filters: SessionFilters): boolean {
  return (
    (filters.kind === ALL || row.kind === filters.kind) &&
    (filters.provider === ALL || row.provider === filters.provider) &&
    (filters.agentId === ALL || row.agentId === filters.agentId)
  );
}

function sortKey(sort: SessionSort, now: number): (row: SessionRow) => number {
  switch (sort) {
    case "recent":
      return (row) => time(row.startedAt, 0);
    case "longest":
      return (row) => sessionDurationMs(row, now);
    case "usage":
      return sessionTokens;
    case "context":
      return sessionContextShare;
  }
}

export function visibleSessions(rows: readonly SessionRow[], filters: SessionFilters, now: number): SessionRow[] {
  const key = sortKey(filters.sort, now);
  return rows
    .filter((row) => matches(row, filters))
    .toSorted((left, right) => key(right) - key(left) || right.startedAt.localeCompare(left.startedAt));
}

export function runningSessionCounts(rows: readonly SessionRow[]): Record<SessionKindFilter, number> {
  const counts: Record<SessionKindFilter, number> = { all: 0, reporter: 0, builder: 0, cloud: 0 };
  for (const row of rows) {
    if (row.status !== "running") continue;
    counts.all += 1;
    counts[row.kind] += 1;
  }
  return counts;
}

export function sessionProviders(rows: readonly SessionRow[]): AgentProviderId[] {
  return [...new Set(rows.map((row) => row.provider))];
}

export function sessionAgents(rows: readonly SessionRow[]): string[] {
  return [...new Set(rows.map((row) => row.agentId))];
}
