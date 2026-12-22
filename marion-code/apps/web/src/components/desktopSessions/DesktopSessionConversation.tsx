import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import {
  EXTERNAL_MESSAGE_LIMIT,
  openExternalSession,
  type ExternalSession,
} from "~/lib/externalSessions";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { DESKTOP_APP_LABEL, desktopSessionActivity, folderName } from "./desktopSessions.logic";
import {
  DESKTOP_MESSAGE_PAGE,
  desktopSessionSeenAt,
  keptDesktopConversation,
  loadDesktopConversation,
} from "./desktopSessionTranscripts";
import { DesktopSessionComposer } from "./DesktopSessionComposer";
import { DesktopActivityDot, DesktopAppIcon, useDesktopActivityLabel } from "./DesktopSessionMarks";
import { DesktopSessionMessages } from "./DesktopSessionMessages";
import { Working } from "./DesktopSessionTranscript";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";
import { useHostPoll } from "./useHostPoll";

const READ_EVERY_MS = 1_500;

export function DesktopSessionConversation({
  sessionId,
  listed,
  onClose,
  onSelect,
}: {
  readonly sessionId: string;
  readonly listed: ExternalSession | null;
  readonly onClose: () => void;
  readonly onSelect: (sessionId: string) => void;
}) {
  const gt = useGT();
  const [kept] = useState(() => keptDesktopConversation(sessionId));
  const [seenAt] = useState(() => desktopSessionSeenAt(sessionId));
  const [limit, setLimit] = useState(DESKTOP_MESSAGE_PAGE);
  const [opening, setOpening] = useState(false);
  const { data, error, refresh } = useHostPoll({
    load: () => loadDesktopConversation({ sessionId, limit, seenAt }),
    everyMs: READ_EVERY_MS,
    initial: kept,
  });
  const refreshNow = useEffectEvent(refresh);
  useEffect(() => {
    if (limit > DESKTOP_MESSAGE_PAGE) refreshNow();
  }, [limit]);

  const session = listed ?? data?.session ?? null;

  const openApp = async () => {
    setOpening(true);
    try {
      await openExternalSession(sessionId);
    } catch (failure) {
      reportDesktopSessionFailure(gt`The app did not open`, failure);
    }
    setOpening(false);
  };

  return (
    <>
      <ConversationHeader
        session={session}
        opening={opening}
        onClose={onClose}
        onOpenApp={() => void openApp()}
      />
      {data === null || session === null ? (
        error === null ? (
          <MessagesSkeleton />
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Could not read this session</T>
              </EmptyTitle>
              <EmptyDescription>{error}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={refresh}>
                <T>Try again</T>
              </Button>
            </EmptyContent>
          </Empty>
        )
      ) : (
        <>
          <DesktopSessionMessages
            messages={data.messages}
            newFrom={data.newFrom}
            earlier={data.earlier}
            loadingEarlier={data.limit < limit}
            onShowEarlier={() => setLimit(Math.min(limit * 2, EXTERNAL_MESSAGE_LIMIT))}
          >
            {data.messages.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                <T>There are no messages to show. Open the session in its app to read it.</T>
              </p>
            ) : null}
            {session.status === "working" ? (
              <Working since={data.workingSince} messages={data.messages} />
            ) : null}
            {session.status === "waiting" ? (
              <p role="status" className="text-sm text-warning-foreground">
                {gt`This session waits for you in ${{ app: DESKTOP_APP_LABEL[session.app] }}.`}
              </p>
            ) : null}
          </DesktopSessionMessages>
          {error === null ? null : (
            <p
              role="status"
              className="shrink-0 px-4 pb-2 text-center text-xs text-muted-foreground"
            >
              <T>Could not update this session. Marion Code tries again.</T>
            </p>
          )}
          {session.parentId === null ? (
            <DesktopSessionComposer session={session} canContinue={data.messages.length > 0} />
          ) : (
            <HelperNote parentId={session.parentId} onSelect={onSelect} />
          )}
        </>
      )}
    </>
  );
}

function HelperNote({
  parentId,
  onSelect,
}: {
  readonly parentId: string;
  readonly onSelect: (sessionId: string) => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t px-4 py-3 text-sm text-muted-foreground">
      <p>
        <T>A helper works here. Reply in the session that started it.</T>
      </p>
      <Button size="sm" variant="outline" onClick={() => onSelect(parentId)}>
        <T>Open that session</T>
      </Button>
    </div>
  );
}

function ConversationHeader({
  session,
  opening,
  onClose,
  onOpenApp,
}: {
  readonly session: ExternalSession | null;
  readonly opening: boolean;
  readonly onClose: () => void;
  readonly onOpenApp: () => void;
}) {
  const gt = useGT();
  const activityLabel = useDesktopActivityLabel();
  const folder = session === null ? null : folderName(session.folder);
  return (
    <header className="flex shrink-0 items-center gap-2.5 border-b py-2 ps-4 pe-3">
      <Button
        size="icon-sm"
        variant="ghost"
        className="-ms-1.5 @3xl/desktop-sessions:hidden"
        aria-label={gt`Back to the list`}
        onClick={onClose}
      >
        <ArrowLeftIcon aria-hidden />
      </Button>
      {session === null ? (
        <div className="flex h-9 flex-1 flex-col justify-center gap-2">
          <Skeleton className="h-3 w-48 max-w-full" />
        </div>
      ) : (
        <>
          <DesktopAppIcon app={session.app} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm leading-5 font-medium">
              {session.title ?? gt`Untitled session`}
            </h2>
            <p className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
              <span className="shrink-0">
                {session.origin === "terminal"
                  ? gt`${{ app: DESKTOP_APP_LABEL[session.app] }} in the terminal`
                  : DESKTOP_APP_LABEL[session.app]}
              </span>
              {folder === null ? null : (
                <>
                  <span aria-hidden>·</span>
                  <span className="min-w-0 truncate" title={session.folder ?? undefined}>
                    {folder}
                  </span>
                </>
              )}
              <span aria-hidden>·</span>
              <span className="flex shrink-0 items-center gap-1">
                <DesktopActivityDot session={session} />
                {activityLabel(desktopSessionActivity(session))}
              </span>
            </p>
          </div>
          <SharedTooltipTrigger
            render={
              <Button
                size="sm"
                variant="outline"
                disabled={opening}
                aria-label={gt`Open in ${{ app: DESKTOP_APP_LABEL[session.app] }}`}
                onClick={onOpenApp}
              />
            }
            label={gt`Open in ${{ app: DESKTOP_APP_LABEL[session.app] }}`}
            side="bottom"
          >
            <ExternalLinkIcon aria-hidden />
            <span className="hidden @xl/desktop-sessions:inline">
              {gt`Open in ${{ app: DESKTOP_APP_LABEL[session.app] }}`}
            </span>
          </SharedTooltipTrigger>
        </>
      )}
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="hidden @3xl/desktop-sessions:inline-flex"
            aria-label={gt`Close this session`}
            onClick={onClose}
          />
        }
        label={gt`Close this session`}
        side="bottom"
      >
        <XIcon aria-hidden />
      </SharedTooltipTrigger>
    </header>
  );
}

function MessagesSkeleton() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading the conversation`}
      className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-1 flex-col gap-5 px-4 py-5"
    >
      <Skeleton shape="card" className="h-11 w-2/5 self-end" />
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </div>
    </div>
  );
}
