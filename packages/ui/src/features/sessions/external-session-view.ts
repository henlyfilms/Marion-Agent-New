import type { ExternalSession, ExternalSessionApp } from "@marion/contracts/ipc";
import { ALL } from "./session-list-view";

export interface ExternalSessionFilters {
  app: ExternalSessionApp | typeof ALL;
  terminal: boolean;
  query: string;
}

export const DEFAULT_EXTERNAL_SESSION_FILTERS: ExternalSessionFilters = { app: ALL, terminal: false, query: "" };

export function externalSessionFolder(session: ExternalSession): string | null {
  return session.folder?.split(/[\\/]/u).filter(Boolean).at(-1) ?? null;
}

export function externalSessionIsLive(session: ExternalSession): boolean {
  return session.open || session.replying || session.status !== "idle";
}

export function shownExternalSessions(
  sessions: readonly ExternalSession[],
  filters: ExternalSessionFilters,
): { live: ExternalSession[]; recent: ExternalSession[] } {
  const words = filters.query.toLowerCase().split(/\s+/u).filter(Boolean);
  const shown = sessions.filter((session) => {
    if (filters.app !== ALL && session.app !== filters.app) return false;
    if (!filters.terminal && session.origin === "terminal") return false;
    const text = `${session.title ?? ""} ${session.folder ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return {
    live: shown.filter(externalSessionIsLive),
    recent: shown.filter((session) => !externalSessionIsLive(session)),
  };
}
