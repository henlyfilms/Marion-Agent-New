import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";
import { openExternalSessionThread, type ExternalSession } from "~/lib/externalSessions";
import { openLocalThreadFromArchive } from "~/lib/marionAgentHostBridge";
import type { AppRouter } from "~/router";

import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";

let router: AppRouter | null = null;
let opening: string | null = null;
const listeners = new Set<() => void>();

function setOpening(next: string | null): void {
  opening = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setDesktopSessionRouter(next: AppRouter): void {
  router = next;
}

export function useIsOpeningDesktopSession(sessionId: string): boolean {
  const read = () => opening === sessionId;
  return useSyncExternalStore(subscribe, read, read);
}

export async function openDesktopSession(session: ExternalSession): Promise<void> {
  const openPage = () =>
    router?.navigate({ to: "/desktop-sessions", search: { session: session.id } });
  if (session.parentId !== null) {
    setOpening(null);
    await openPage();
    return;
  }
  if (opening === session.id) return;
  setOpening(session.id);
  const hrefBefore = router?.state.location.href;
  const isWanted = () => opening === session.id && router?.state.location.href === hrefBefore;
  try {
    const { thread } = await openExternalSessionThread(session.id);
    if (!isWanted()) return;
    if (thread === null) await openPage();
    else openLocalThreadFromArchive(thread.workspaceRoot, thread.threadId);
  } catch (failure) {
    if (!isWanted()) return;
    reportDesktopSessionFailure(m(msg("Could not open this session as a thread")), failure);
    await openPage();
  } finally {
    if (opening === session.id) setOpening(null);
  }
}
