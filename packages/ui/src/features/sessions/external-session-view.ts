import type {
  ExternalSession,
  ExternalSessionApp,
  ExternalSessionMessage,
  ExternalSessionStep,
  ExternalStepKind,
} from "@marion/contracts/ipc";
import { ALL } from "./session-list-view";

export interface ExternalSessionFilters {
  app: ExternalSessionApp | typeof ALL;
  terminal: boolean;
  query: string;
}

export const DEFAULT_EXTERNAL_SESSION_FILTERS: ExternalSessionFilters = { app: ALL, terminal: false, query: "" };

export const STEP_COUNT_KEYS = {
  command: "app.externalSessions.did.command",
  read: "app.externalSessions.did.read",
  edit: "app.externalSessions.did.edit",
  write: "app.externalSessions.did.write",
  search: "app.externalSessions.did.search",
  web: "app.externalSessions.did.web",
  agent: "app.externalSessions.did.agent",
  message: "app.externalSessions.did.message",
  skill: "app.externalSessions.did.skill",
  image: "app.externalSessions.did.image",
  thought: "app.externalSessions.did.thought",
  tool: "app.externalSessions.did.tool",
} as const satisfies Record<ExternalStepKind, string>;

export const STEP_NAME_KEYS = {
  command: null,
  read: "app.externalSessions.step.read",
  edit: "app.externalSessions.step.edit",
  write: "app.externalSessions.step.write",
  search: "app.externalSessions.step.search",
  web: "app.externalSessions.step.web",
  agent: null,
  message: "app.externalSessions.step.message",
  skill: "app.externalSessions.step.skill",
  image: "app.externalSessions.step.image",
  thought: null,
  tool: null,
} as const satisfies Record<ExternalStepKind, string | null>;

const FILE_STEPS: ReadonlySet<ExternalStepKind> = new Set(["read", "edit", "write", "image"]);

export function externalSessionFolder(session: ExternalSession): string | null {
  return session.folder?.split(/[\\/]/u).filter(Boolean).at(-1) ?? null;
}

export function externalSessionIsLive(session: ExternalSession): boolean {
  return session.open || session.status !== "idle";
}

export function stepSubject(step: ExternalSessionStep): string {
  if (!FILE_STEPS.has(step.kind)) return step.title;
  return step.title.split(/[\\/]/u).filter(Boolean).at(-1) ?? step.title;
}

export function stepCounts(steps: readonly ExternalSessionStep[]): { kind: ExternalStepKind; count: number }[] {
  const shown = steps.some(({ kind }) => kind !== "thought") ? steps.filter(({ kind }) => kind !== "thought") : steps;
  const counts = new Map<ExternalStepKind, number>();
  for (const { kind } of shown) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

export function changedLines(steps: readonly ExternalSessionStep[]): { added: number; removed: number } | null {
  const changed = steps.filter((step) => step.added !== null || step.removed !== null);
  if (changed.length === 0) return null;
  const added = changed.reduce((total, step) => total + (step.added ?? 0), 0);
  const removed = changed.reduce((total, step) => total + (step.removed ?? 0), 0);
  return added + removed > 0 ? { added, removed } : null;
}

export function firstNewMessage(messages: readonly ExternalSessionMessage[], seenAt: number | null): string | null {
  if (seenAt === null) return null;
  const index = messages.findIndex((message) => message.at !== null && message.at > seenAt);
  return index > 0 ? (messages[index]?.id ?? null) : null;
}

export function latestMessageAt(messages: readonly ExternalSessionMessage[]): number | null {
  const times = messages.flatMap(({ at }) => at ?? []);
  return times.length > 0 ? Math.max(...times) : null;
}

export interface ExternalSessionRow {
  session: ExternalSession;
  helpers: readonly ExternalSession[];
}

export interface ShownExternalSessions {
  live: ExternalSessionRow[];
  recent: ExternalSessionRow[];
  archived: ExternalSessionRow[];
}

export function externalSessionRows(sessions: readonly ExternalSession[]): ExternalSessionRow[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const helpers = new Map<string, ExternalSession[]>();
  for (const session of sessions) {
    let root = session;
    for (const seen = new Set<string>(); root.parentId !== null && !seen.has(root.id); ) {
      seen.add(root.id);
      root = byId.get(root.parentId) ?? root;
    }
    if (root === session) continue;
    const known = helpers.get(root.id);
    if (known) known.push(session);
    else helpers.set(root.id, [session]);
  }
  return sessions
    .filter(({ parentId }) => parentId === null)
    .map((session) => ({ session, helpers: helpers.get(session.id) ?? [] }));
}

export function shownExternalSessions(
  sessions: readonly ExternalSession[],
  filters: ExternalSessionFilters,
): ShownExternalSessions {
  const words = filters.query.toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = (session: ExternalSession): boolean => {
    const text = `${session.title ?? ""} ${session.folder ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const rows = externalSessionRows(sessions).flatMap(({ session, helpers }): ExternalSessionRow[] => {
    if (filters.app !== ALL && session.app !== filters.app) return [];
    if (!filters.terminal && session.origin === "terminal") return [];
    if (words.length === 0) return [{ session, helpers }];
    const found = helpers.filter(matches);
    return found.length > 0 || matches(session) ? [{ session, helpers: found }] : [];
  });
  return {
    live: rows.filter(({ session }) => !session.archived && externalSessionIsLive(session)),
    recent: rows.filter(({ session }) => !session.archived && !externalSessionIsLive(session)),
    archived: rows.filter(({ session }) => session.archived),
  };
}
