import { T, useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useId } from "react";

import { openLocalThread, openLocalThreadFromArchive } from "~/lib/marionAgentHostBridge";
import type { ExternalSession } from "~/lib/externalSessions";

import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  sendDesktopSessionReply,
  setDesktopSessionDraft,
  useDesktopSessionReply,
} from "./desktopSessionReplies";

export function DesktopSessionComposer({
  session,
  canContinue,
}: {
  readonly session: ExternalSession;
  readonly canContinue: boolean;
}) {
  const gt = useGT();
  const hintId = useId();
  const { draft, sending, error } = useDesktopSessionReply(session.id);
  const { continued } = session;
  const canSend = canContinue && draft.trim() !== "" && !sending;
  const replyHint =
    session.app === "antigravity"
      ? gt`Your reply goes to a copy of this chat. Antigravity can lose messages when another app writes to the same chat.`
      : gt`Your reply goes to this same chat.`;
  const send = async () => {
    if (!canSend) return;
    const thread = await sendDesktopSessionReply(session.id);
    if (thread) openLocalThread(thread.workspaceRoot, thread.threadId);
  };

  return (
    <div className="shrink-0 px-3 pb-3">
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2">
        {continued === null ? null : (
          <div className="flex items-center gap-3 px-1 text-xs text-muted-foreground">
            <p className="min-w-0 flex-1">
              <T>You continued this session in a chat.</T>
            </p>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                openLocalThreadFromArchive(continued.workspaceRoot, continued.threadId)
              }
            >
              <T context="verb, opens the chat">Open the chat</T>
            </Button>
          </div>
        )}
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
                aria-label={gt`Reply`}
                aria-describedby={hintId}
                placeholder={gt`Write a reply`}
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
                  id={hintId}
                  role="status"
                  className="min-w-0 flex-1 ps-1 text-xs text-muted-foreground"
                >
                  {sending ? <T>Marion Code is opening this session…</T> : replyHint}
                </p>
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
