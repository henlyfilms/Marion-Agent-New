import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { EXTERNAL_MESSAGE_LIMIT, type ExternalSessionMessage } from "~/lib/externalSessions";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { NewDivider, TranscriptMessage } from "./DesktopSessionTranscript";

const END_SLACK_PX = 48;

function layoutKey(box: HTMLElement): string {
  return `${box.scrollHeight}:${box.clientHeight}`;
}

function messageElement(content: HTMLElement, messageId: string): HTMLElement | null {
  return content.querySelector<HTMLElement>(`[data-desktop-message-id="${CSS.escape(messageId)}"]`);
}

export function DesktopSessionMessages({
  messages,
  newFrom,
  earlier,
  loadingEarlier,
  children,
  onShowEarlier,
}: {
  readonly messages: readonly ExternalSessionMessage[];
  readonly newFrom: string | null;
  readonly earlier: boolean;
  readonly loadingEarlier: boolean;
  readonly children?: ReactNode;
  readonly onShowEarlier: () => void;
}) {
  const gt = useGT();
  const scroller = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const atEndNow = useRef(true);
  const pinnedLayout = useRef("");
  const readingPlace = useRef<{ readonly messageId: string; readonly top: number } | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  const firstMessageId = messages[0]?.id ?? null;

  const scrollToEnd = () => {
    const box = scroller.current;
    if (!box) return;
    atEndNow.current = true;
    setAtEnd(true);
    box.scrollTop = box.scrollHeight;
    pinnedLayout.current = layoutKey(box);
  };

  useLayoutEffect(() => {
    const box = scroller.current;
    const body = content.current;
    if (!box || !body) return;
    const keepEnd = () => {
      if (!atEndNow.current) return;
      box.scrollTop = box.scrollHeight;
      pinnedLayout.current = layoutKey(box);
    };
    keepEnd();
    return observeResize([box, body], keepEnd);
  }, []);

  useLayoutEffect(() => {
    const box = scroller.current;
    const body = content.current;
    const place = readingPlace.current;
    if (!box || !body || !place || firstMessageId === place.messageId) return;
    const element = messageElement(body, place.messageId);
    if (!element) return;
    readingPlace.current = null;
    box.scrollTop += element.offsetTop - place.top;
  }, [firstMessageId]);

  const showEarlier = () => {
    const element =
      content.current && firstMessageId ? messageElement(content.current, firstMessageId) : null;
    if (element && firstMessageId) {
      readingPlace.current = { messageId: firstMessageId, top: element.offsetTop };
      atEndNow.current = false;
    }
    onShowEarlier();
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        role="region"
        aria-label={gt`Conversation`}
        tabIndex={0}
        onScroll={(event) => {
          const box = event.currentTarget;
          const end = box.scrollHeight - box.scrollTop - box.clientHeight < END_SLACK_PX;
          const layoutChanged = layoutKey(box) !== pinnedLayout.current;
          if (!end && atEndNow.current && layoutChanged) return;
          atEndNow.current = end;
          setAtEnd(end);
        }}
        className={cn(
          "relative size-full overflow-y-auto overscroll-y-contain outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          loadingEarlier && "[overflow-anchor:none]",
        )}
      >
        <div
          ref={content}
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-4 py-5"
        >
          {!earlier ? null : messages.length < EXTERNAL_MESSAGE_LIMIT ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="self-center"
              disabled={loadingEarlier}
              onClick={showEarlier}
            >
              {loadingEarlier ? <Spinner aria-hidden /> : null}
              <T>Show earlier messages</T>
            </Button>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              <T>Open the session in its app to see earlier messages.</T>
            </p>
          )}
          {messages.map((message) => (
            <Fragment key={message.id}>
              {newFrom === message.id ? <NewDivider /> : null}
              <div data-desktop-message-id={message.id} className="min-w-0">
                <TranscriptMessage message={message} />
              </div>
            </Fragment>
          ))}
          {children}
        </div>
      </div>
      <div
        inert={atEnd}
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 flex justify-center py-2 transition-opacity duration-150 motion-reduce:transition-none",
          atEnd ? "opacity-0" : "opacity-100",
        )}
      >
        <Button
          size="xs"
          variant="glass"
          className="pointer-events-auto"
          onPointerDown={(event) => event.preventDefault()}
          onClick={scrollToEnd}
        >
          <ChevronDownIcon aria-hidden />
          <T>Scroll to end</T>
        </Button>
      </div>
    </div>
  );
}
