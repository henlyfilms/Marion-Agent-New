import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import {
  EXTERNAL_MESSAGE_LIMIT,
  openExternalSession,
  readExternalSession,
  type ExternalSession,
  type ExternalSessionReplyResult,
} from "~/lib/externalSessions";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { DESKTOP_APP_LABEL, desktopSessionActivity, folderName } from "./desktopSessions.logic";
import { settleDesktopSessionReplies, useDesktopSessionReplies } from "./desktopSessionReplies";
import { DesktopSessionComposer } from "./DesktopSessionComposer";
import { DesktopActivityDot, DesktopAppIcon, useDesktopActivityLabel } from "./DesktopSessionMarks";
import { DesktopSessionMessages } from "./DesktopSessionMessages";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";
import { useHostPoll } from "./useHostPoll";

const READ_EVERY_MS = 1_500;
const MESSAGE_STEP = 100;
const COPY_START_FAILURES = 12;

export function DesktopSessionConversation({
  sessionId,
  listed,
  changingClaudeReplies,
  onBack,
  onSent,
  onTurnOnClaudeReplies,
}: {
  readonly sessionId: string;
  readonly listed: ExternalSession | null;
  readonly changingClaudeReplies: boolean;
  readonly onBack: () => void;
  readonly onSent: (result: ExternalSessionReplyResult) => void;
  readonly onTurnOnClaudeReplies: () => void;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(MESSAGE_STEP);
  const [opening, setOpening] = useState(false);
  const { pending } = useDesktopSessionReplies(sessionId);
  const { data, error, failures, refresh } = useHostPoll({
    load: async () => ({ limit, transcript: await readExternalSession({ id: sessionId, limit }) }),
    everyMs: READ_EVERY_MS,
    onValue: ({ transcript }, startedAt) => settleDesktopSessionReplies(transcript, startedAt),
  });
  const refreshNow = useEffectEvent(refresh);
  useEffect(() => {
    if (limit > MESSAGE_STEP) refreshNow();
  }, [limit]);

  const transcript = data?.transcript ?? null;
  const session = transcript?.session ?? listed;
  const copyStarts = transcript === null && pending.length > 0 && failures < COPY_START_FAILURES;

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
        onBack={onBack}
        onOpenApp={() => void openApp()}
      />
      {transcript === null ? (
        error === null || copyStarts ? (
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
            messages={transcript.messages}
            pending={pending}
            earlier={transcript.earlier}
            loadingEarlier={data !== null && data.limit < limit}
            onShowEarlier={() => setLimit(Math.min(limit + MESSAGE_STEP, EXTERNAL_MESSAGE_LIMIT))}
          >
            {transcript.messages.length === 0 && pending.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                <T>There are no messages to show. Open the session in its app to read it.</T>
              </p>
            ) : null}
            {transcript.session.status === "working" ? (
              <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner size="sm" aria-hidden />
                {gt`${{ app: DESKTOP_APP_LABEL[transcript.session.app] }} is working`}
              </p>
            ) : null}
            {transcript.session.status === "waiting" ? (
              <p role="status" className="text-xs text-warning-foreground">
                {gt`This session waits for you in ${{ app: DESKTOP_APP_LABEL[transcript.session.app] }}.`}
              </p>
            ) : null}
            {transcript.error === null ? null : (
              <div
                role="alert"
                className="rounded-[10px] border border-error/32 bg-error-surface px-3 py-2.5 text-sm wrap-anywhere text-error-foreground"
              >
                <p className="font-medium">
                  <T>The last reply failed</T>
                </p>
                <p className="mt-0.5 text-error-foreground/80">{transcript.error}</p>
              </div>
            )}
          </DesktopSessionMessages>
          {error === null ? null : (
            <p
              role="status"
              className="shrink-0 px-4 pb-2 text-center text-xs text-muted-foreground"
            >
              <T>Could not update this session. Marion Code tries again.</T>
            </p>
          )}
          <DesktopSessionComposer
            session={transcript.session}
            messages={transcript.messages}
            opening={opening}
            changingClaudeReplies={changingClaudeReplies}
            onSent={(result) => {
              refresh();
              onSent(result);
            }}
            onOpenApp={() => void openApp()}
            onTurnOnClaudeReplies={onTurnOnClaudeReplies}
          />
        </>
      )}
    </>
  );
}

function ConversationHeader({
  session,
  opening,
  onBack,
  onOpenApp,
}: {
  readonly session: ExternalSession | null;
  readonly opening: boolean;
  readonly onBack: () => void;
  readonly onOpenApp: () => void;
}) {
  const gt = useGT();
  const activityLabel = useDesktopActivityLabel();
  const folder = session === null ? null : folderName(session.folder);
  return (
    <header className="flex shrink-0 items-center gap-2.5 border-b px-4 py-2">
      <Button
        size="icon-sm"
        variant="ghost"
        className="-ms-1.5 @3xl/desktop-sessions:hidden"
        aria-label={gt`Back to the list`}
        onClick={onBack}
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
