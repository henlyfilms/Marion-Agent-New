import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import {
  stopExternalSessionReply,
  type ExternalSession,
  type ExternalSessionMessage,
  type ExternalSessionReplyResult,
} from "~/lib/externalSessions";

import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { DESKTOP_APP_LABEL, desktopReplyHint, desktopReplyMode } from "./desktopSessions.logic";
import {
  sendDesktopSessionReply,
  setDesktopSessionDraft,
  useDesktopSessionReplies,
} from "./desktopSessionReplies";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";

export function DesktopSessionComposer({
  session,
  messages,
  opening,
  changingClaudeReplies,
  onSent,
  onOpenApp,
  onTurnOnClaudeReplies,
}: {
  readonly session: ExternalSession;
  readonly messages: readonly ExternalSessionMessage[];
  readonly opening: boolean;
  readonly changingClaudeReplies: boolean;
  readonly onSent: (result: ExternalSessionReplyResult) => void;
  readonly onOpenApp: () => void;
  readonly onTurnOnClaudeReplies: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { draft, sending, error } = useDesktopSessionReplies(session.id);
  const [stopping, setStopping] = useState(false);
  const mode = desktopReplyMode(session);
  const hint = desktopReplyHint(session, resolve);
  const app = DESKTOP_APP_LABEL[session.app];

  if (mode === "app") {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-t px-4 py-4">
        <p className="text-sm text-muted-foreground">{hint}</p>
        <Button size="sm" variant="outline" disabled={opening} onClick={onOpenApp}>
          {gt`Open in ${{ app }}`}
        </Button>
      </div>
    );
  }

  const canSend = draft.trim() !== "" && !sending;
  const send = async () => {
    const result = await sendDesktopSessionReply({
      sessionId: session.id,
      copy: mode === "copy",
      messages,
    });
    if (result) onSent(result);
  };
  const stop = async () => {
    setStopping(true);
    try {
      await stopExternalSessionReply(session.id);
    } catch (failure) {
      reportDesktopSessionFailure(gt`The reply did not stop`, failure);
    }
    setStopping(false);
  };

  return (
    <div className="shrink-0 px-3 pb-3">
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2">
        {session.reply === "connect" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border px-3 py-2.5 text-sm">
            <p className="min-w-48 flex-1 text-muted-foreground">
              <T>
                Turn on replies to answer open Claude sessions here. This adds a small Marion Agent
                plugin to Claude on this Mac, and you can turn it off at any time.
              </T>
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={changingClaudeReplies}
              onClick={onTurnOnClaudeReplies}
            >
              {changingClaudeReplies ? <Spinner aria-hidden /> : null}
              <T>Turn on replies</T>
            </Button>
          </div>
        ) : null}
        {session.reply === "restart" ? (
          <p className="rounded-[10px] border px-3 py-2.5 text-sm text-muted-foreground">
            <T>
              Close this session in Claude and open it again one time. Then you can answer it here.
            </T>
          </p>
        ) : null}
        <ComposerSurface.Shell>
          <ComposerSurface.Host>
            <form
              className="relative z-10 flex flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <textarea
                rows={1}
                className="field-sizing-content max-h-64 min-h-[calc(1lh+1rem)] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-foreground outline-none wrap-anywhere placeholder:text-muted-foreground/70 read-only:opacity-64 sm:text-sm"
                aria-label={gt`Reply to ${{ app }}`}
                aria-describedby="desktop-session-reply-hint"
                placeholder={gt`Reply to ${{ app }}`}
                value={draft}
                readOnly={sending}
                onChange={(event) => setDesktopSessionDraft(session.id, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat) void send();
                }}
              />
              <div className="flex items-center justify-end gap-2 px-2.5 pb-2.5">
                <p
                  id="desktop-session-reply-hint"
                  className="min-w-0 flex-1 truncate ps-1 text-xs text-muted-foreground"
                  title={hint}
                >
                  {hint}
                </p>
                {session.replying ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={stopping}
                    onClick={() => void stop()}
                  >
                    <SquareIcon aria-hidden className="fill-current" />
                    <T context="verb, stops the running reply">Stop</T>
                  </Button>
                ) : null}
                {mode === "copy" ? (
                  <Button size="sm" type="submit" disabled={!canSend}>
                    {sending ? <Spinner aria-hidden /> : null}
                    <T>Continue in a copy</T>
                  </Button>
                ) : (
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="submit"
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs outline-none transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-message-action-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none motion-reduce:transition-none"
                        disabled={!canSend}
                        aria-label={sending ? gt`Sending` : gt`Send`}
                      />
                    }
                    label={gt`Send`}
                  >
                    {sending ? (
                      <Spinner size="sm" aria-hidden />
                    ) : (
                      <ArrowUpIcon aria-hidden className="size-4" />
                    )}
                  </SharedTooltipTrigger>
                )}
              </div>
            </form>
          </ComposerSurface.Host>
        </ComposerSurface.Shell>
        {error === null ? null : (
          <p role="alert" className="px-1 text-xs text-destructive-foreground">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
