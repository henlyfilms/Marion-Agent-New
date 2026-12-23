import type { EnvironmentThreadShell } from "@marion-code/client-runtime/state/models";
import * as ThreadUndo from "@marion-code/client-runtime/state/thread-undo";
import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import { ThreadId, type ScopedThreadRef } from "@marion-code/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { useMemo, useState } from "react";

import { showThreadUndoNotice } from "~/hooks/showThreadUndoNotice";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { useThreadActions } from "~/hooks/useThreadActions";
import { m } from "~/i18n/messages";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { externalSessionList } from "~/lib/externalSessionList";
import type { ExternalSession, ExternalSessionUpdate } from "~/lib/externalSessions";
import { isMarionAgentEmbedded } from "~/lib/marionAgentHostBridge";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { desktopSessionOfThread } from "../desktopSessions/desktopThread.logic";
import { openDesktopSession } from "../desktopSessions/openDesktopSession";
import { reportDesktopSessionFailure } from "../desktopSessions/reportDesktopSessionFailure";
import { useExternalSessionList } from "../desktopSessions/useExternalSessionList";
import { useSidebarVisibility } from "../ui/sidebar";
import type { SidebarDesktopActions } from "./SidebarDesktopRows";
import {
  archivedDesktopThreadIds,
  DESKTOP_ROWS_FIRST,
  DESKTOP_ROWS_MORE,
  sidebarDesktopSessions,
} from "./sidebarDesktopSessions.logic";

const LIST_EVERY_MS = 15_000;
const GROUP_EXPANDED_KEY = "marion-code:sidebar:desktop-expanded";
const ARCHIVED_EXPANDED_KEY = "marion-code:sidebar:desktop-archived-expanded";
const NO_SESSIONS: readonly ExternalSession[] = [];

export function useSidebarDesktopSessions({
  threads,
  routeThreadRef,
  pageSessionId,
  inScope,
}: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly pageSessionId: string | null;
  readonly inScope: (folder: string | null) => boolean;
}) {
  const embedded = isMarionAgentEmbedded();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const desktop = useClientSettings((settings) => settings.sidebarDesktopThreadsShown);
  const terminal = useClientSettings((settings) => settings.sidebarTerminalThreadsShown);
  const placement = useClientSettings((settings) => settings.sidebarDesktopThreadPlacement);
  const sidebarShown = useSidebarVisibility();
  const { content } = useExternalSessionList({
    everyMs: LIST_EVERY_MS,
    enabled: embedded && sidebarShown,
  });
  const { snapshots } = useArchivedThreadSnapshots(
    embedded && localEnvironmentId !== null ? [localEnvironmentId] : [],
  );
  const archivedThreadIds = archivedDesktopThreadIds(snapshots);
  const [groupExpanded, setGroupExpanded] = useLocalStorage(
    GROUP_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  const [archivedExpanded, setArchivedExpanded] = useLocalStorage(
    ARCHIVED_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [listedCount, setListedCount] = useState(DESKTOP_ROWS_FIRST);
  const [archivedCount, setArchivedCount] = useState(DESKTOP_ROWS_FIRST);
  const routeIsLocal = routeThreadRef?.environmentId === localEnvironmentId;
  const routeThreadId = routeIsLocal ? (routeThreadRef?.threadId ?? null) : null;
  const shown = sidebarDesktopSessions<EnvironmentThreadShell>({
    sessions: content?.sessions ?? NO_SESSIONS,
    threads,
    archivedThreadIds,
    localEnvironmentId: embedded ? localEnvironmentId : null,
    routeThreadId,
    choices: { desktop, terminal },
    inScope,
  });
  return {
    ...shown,
    archivedThreadIds,
    localEnvironmentId,
    placement,
    openSessionId:
      pageSessionId ??
      (routeThreadId === null ? null : (desktopSessionOfThread(routeThreadId)?.id ?? null)),
    listedCount,
    showMoreListed: () => setListedCount((count) => count + DESKTOP_ROWS_MORE),
    archivedCount,
    showMoreArchived: () => setArchivedCount((count) => count + DESKTOP_ROWS_MORE),
    groupExpanded,
    toggleGroup: () => setGroupExpanded((expanded) => !expanded),
    archivedExpanded,
    toggleArchived: () => setArchivedExpanded((expanded) => !expanded),
  };
}

export function useSidebarDesktopActions({
  threadIdBySession,
  archivedThreadIds,
  localEnvironmentId,
  threadActions,
  renameThread,
  onOpen,
}: Pick<
  ReturnType<typeof useSidebarDesktopSessions>,
  "threadIdBySession" | "archivedThreadIds" | "localEnvironmentId"
> & {
  readonly threadActions: Pick<
    ReturnType<typeof useThreadActions>,
    "archiveThread" | "unarchiveThread"
  >;
  readonly renameThread: (thread: ScopedThreadRef, title: string) => void;
  readonly onOpen: () => void;
}): SidebarDesktopActions {
  const boundThread = (session: ExternalSession) => {
    const threadId = threadIdBySession.get(session.id);
    return threadId === undefined || localEnvironmentId === null
      ? null
      : {
          ref: scopeThreadRef(localEnvironmentId, ThreadId.make(threadId)),
          archived: archivedThreadIds.has(threadId),
        };
  };
  const change = async (update: ExternalSessionUpdate): Promise<boolean> => {
    try {
      await externalSessionList.update(update);
      return true;
    } catch (failure) {
      reportDesktopSessionFailure(m(msg("Could not save the change of this session")), failure);
      return false;
    }
  };
  const open = useStableCallback((session: ExternalSession) => {
    onOpen();
    void openDesktopSession(session);
  });
  const rename = useStableCallback((session: ExternalSession, title: string) => {
    const bound = boundThread(session);
    if (bound !== null && !bound.archived) renameThread(bound.ref, title);
    else void change({ id: session.id, title });
  });
  const unarchive = async (session: ExternalSession) => {
    const bound = boundThread(session);
    if (bound?.archived) await threadActions.unarchiveThread(bound.ref);
    await change({ id: session.id, archived: false });
  };
  const archive = useStableCallback(async (session: ExternalSession, archived: boolean) => {
    if (!archived) {
      await unarchive(session);
      return;
    }
    const claim = ThreadUndo.begin("desktop-session-archive", session.id);
    if (!(await change({ id: session.id, archived: true }))) {
      claim.finish();
      return;
    }
    showThreadUndoNotice({
      action: "Archived",
      claim,
      undo: async () => {
        await externalSessionList.update({ id: session.id, archived: false });
        return AsyncResult.success(undefined);
      },
      failureTitle: m(msg("Failed to undo archive")),
    });
  });
  const remove = useStableCallback(async (session: ExternalSession) => {
    const bound = boundThread(session);
    const archivedHere = bound !== null && !bound.archived ? bound.ref : null;
    if (archivedHere !== null) {
      const result = await threadActions.archiveThread(archivedHere);
      if (result._tag === "Failure") {
        reportDesktopSessionFailure(
          m(msg("Could not delete this session")),
          m(msg("Its thread is still working. Try again when it is done.")),
        );
        return;
      }
    }
    const claim = ThreadUndo.begin("desktop-session-delete", session.id);
    if (!(await change({ id: session.id, hidden: true }))) {
      claim.finish();
      return;
    }
    showThreadUndoNotice({
      action: "Deleted",
      claim,
      undo: async () => {
        await externalSessionList.update({ id: session.id, hidden: false });
        if (archivedHere !== null) return threadActions.unarchiveThread(archivedHere);
        return AsyncResult.success(undefined);
      },
      failureTitle: m(msg("Failed to undo delete")),
    });
  });
  return useMemo(() => ({ open, rename, archive, remove }), [open, rename, archive, remove]);
}
