import type { ArchivedSnapshotEntry } from "@marion-code/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@marion-code/client-runtime/state/models";
import { activeOrderKeyAt } from "@marion-code/client-runtime/state/thread-sort";
import type { SidebarDesktopThreadPlacement } from "@marion-code/contracts/settings";

import type { ExternalSession } from "~/lib/externalSessions";

import {
  desktopSessionRows,
  matchesText,
  type DesktopSessionRow,
} from "../desktopSessions/desktopSessions.logic";
import { desktopSessionOfThread } from "../desktopSessions/desktopThread.logic";

export const DESKTOP_ROWS_FIRST = 10;
export const DESKTOP_ROWS_MORE = 25;
const SEARCH_LIMIT = 50;
const ORDER_STEP_MS = 10 * 60_000;
const SHARED_THREAD_PREFIX = "desktop-session:";

export interface DesktopThreadChoices {
  readonly desktop: boolean;
  readonly terminal: boolean;
  readonly placement: SidebarDesktopThreadPlacement;
}

type ThreadIdentity = Pick<EnvironmentThreadShell, "environmentId" | "id">;

export interface SidebarDesktopSessionsInput<Thread extends ThreadIdentity> {
  readonly sessions: readonly ExternalSession[];
  readonly threads: readonly Thread[];
  readonly archivedThreadIds: ReadonlySet<string>;
  readonly localEnvironmentId: string | null;
  readonly routeThreadId: string | null;
  readonly choices: Pick<DesktopThreadChoices, "desktop" | "terminal">;
  readonly inScope: (folder: string | null) => boolean;
}

export interface SidebarDesktopSessions<Thread> {
  readonly threads: readonly Thread[];
  readonly rows: readonly DesktopSessionRow[];
  readonly archived: readonly DesktopSessionRow[];
  readonly threadIdBySession: ReadonlyMap<string, string>;
}

function rowTime({ updatedAt }: ExternalSession): number {
  return Math.floor(updatedAt / ORDER_STEP_MS) * ORDER_STEP_MS;
}

function newestFirst(left: DesktopSessionRow, right: DesktopSessionRow): number {
  return (
    rowTime(right.session) - rowTime(left.session) ||
    right.session.createdAt - left.session.createdAt ||
    (left.session.id < right.session.id ? -1 : 1)
  );
}

export function sidebarDesktopSessions<Thread extends ThreadIdentity>({
  sessions,
  threads,
  archivedThreadIds,
  localEnvironmentId,
  routeThreadId,
  choices,
  inScope,
}: SidebarDesktopSessionsInput<Thread>): SidebarDesktopSessions<Thread> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const isShown = (origin: ExternalSession["origin"]) =>
    origin === "terminal" ? choices.terminal : choices.desktop;
  const threadIdBySession = new Map<string, string>();
  const archivedSessions = new Set<string>();
  for (const threadId of archivedThreadIds) {
    const sessionId = desktopSessionOfThread(threadId)?.id;
    if (sessionId === undefined) continue;
    threadIdBySession.set(sessionId, threadId);
    archivedSessions.add(sessionId);
  }
  const listed = threads.filter((thread) => {
    const sessionId =
      thread.environmentId === localEnvironmentId
        ? desktopSessionOfThread(thread.id)?.id
        : undefined;
    if (sessionId === undefined) return true;
    const session = byId.get(sessionId);
    threadIdBySession.set(sessionId, thread.id);
    archivedSessions.delete(sessionId);
    if (session?.archived) return false;
    if (session === undefined && !thread.id.startsWith(SHARED_THREAD_PREFIX)) return true;
    return isShown(session?.origin ?? "desktop") || thread.id === routeThreadId;
  });
  const rows: DesktopSessionRow[] = [];
  const archived: DesktopSessionRow[] = [];
  for (const row of desktopSessionRows(sessions)) {
    const { session } = row;
    if (!isShown(session.origin) || !inScope(session.folder)) continue;
    if (session.archived || archivedSessions.has(session.id)) archived.push(row);
    else if (!threadIdBySession.has(session.id)) rows.push(row);
  }
  return {
    threads: listed.length === threads.length ? threads : listed,
    rows: rows.toSorted(newestFirst),
    archived: archived.toSorted(newestFirst),
    threadIdBySession,
  };
}

export function archivedDesktopThreadIds(
  snapshots: readonly ArchivedSnapshotEntry[],
): ReadonlySet<string> {
  return new Set(
    snapshots.flatMap(({ snapshot }) =>
      snapshot.threads.flatMap(({ id }) => (desktopSessionOfThread(id) === null ? [] : [id])),
    ),
  );
}

export function visibleDesktopRows(
  rows: readonly DesktopSessionRow[],
  count: number,
  openSessionId: string | null,
): readonly DesktopSessionRow[] {
  const open =
    openSessionId === null ? -1 : rows.findIndex((row) => hasSession(row, openSessionId));
  return open < count ? rows.slice(0, count) : [...rows.slice(0, count), rows[open]!];
}

export function hasSession({ session, helpers }: DesktopSessionRow, sessionId: string): boolean {
  return session.id === sessionId || helpers.some(({ id }) => id === sessionId);
}

export function desktopRowOrderKeys(
  rows: readonly DesktopSessionRow[],
): ReadonlyMap<string, string> {
  let last = Number.POSITIVE_INFINITY;
  return new Map(
    rows.map(({ session }) => {
      last = Math.min(rowTime(session), last - 1);
      return [session.id, activeOrderKeyAt(last)];
    }),
  );
}

export function mergeDesktopRows<Item, Row>(input: {
  readonly items: readonly Item[];
  readonly rows: readonly Row[];
  readonly goesBefore: (row: Row, item: Item, index: number) => boolean;
}): readonly (Item | Row)[] {
  const { items, rows, goesBefore } = input;
  if (rows.length === 0) return items;
  const merged: (Item | Row)[] = [];
  let next = 0;
  for (const [index, item] of items.entries()) {
    while (next < rows.length && goesBefore(rows[next]!, item, index)) merged.push(rows[next++]!);
    merged.push(item);
  }
  return [...merged, ...rows.slice(next)];
}

export function desktopRowTime({ session }: DesktopSessionRow): number {
  return rowTime(session);
}

export function isInFolder(folder: string, root: string): boolean {
  const base = root.length > 1 && root.endsWith("/") ? root.slice(0, -1) : root;
  return folder === base || folder.startsWith(base === "/" ? base : `${base}/`);
}

export function projectOfFolder(
  folder: string | null,
  projects: readonly { readonly key: string; readonly root: string }[],
): string | null {
  if (folder === null) return null;
  let best: { readonly key: string; readonly root: string } | null = null;
  for (const project of projects) {
    if (isInFolder(folder, project.root) && project.root.length > (best?.root.length ?? 0)) {
      best = project;
    }
  }
  return best?.key ?? null;
}

export function searchDesktopSessions(
  rows: readonly DesktopSessionRow[],
  query: string,
): readonly ExternalSession[] {
  const text = query.trim();
  if (text === "") return [];
  return rows
    .flatMap(({ session, helpers }) => [session, ...helpers])
    .filter((session) => matchesText(session, text))
    .slice(0, SEARCH_LIMIT);
}
