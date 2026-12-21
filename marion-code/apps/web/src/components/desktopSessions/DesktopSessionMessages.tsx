import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { memo, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { EXTERNAL_MESSAGE_LIMIT, type ExternalSessionMessage } from "~/lib/externalSessions";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { desktopTranscriptRows, type PendingReply } from "./desktopSessions.logic";

const END_SLACK_PX = 48;

function layoutKey(box: HTMLElement): string {
  return `${box.scrollHeight}:${box.clientHeight}`;
}

function messageElement(content: HTMLElement, messageId: string): HTMLElement | null {
  return content.querySelector<HTMLElement>(`[data-desktop-message-id="${CSS.escape(messageId)}"]`);
}

export function DesktopSessionMessages({
  messages,
  pending,
  earlier,
  loadingEarlier,
  children,
  onShowEarlier,
}: {
  readonly messages: readonly ExternalSessionMessage[];
  readonly pending: readonly PendingReply[];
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
  const rows = desktopTranscriptRows(messages);
  const firstMessageId = messages.find((message) => message.role !== "tool")?.id ?? null;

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

  const showNewReply = useEffectEvent(scrollToEnd);
  const newestReplyKey = pending.at(-1)?.key ?? null;
  useLayoutEffect(() => {
    if (newestReplyKey !== null) showNewReply();
  }, [newestReplyKey]);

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
          {rows.map((row) =>
            row.kind === "steps" ? (
              <StepsRow key={`steps:${row.id}`} steps={row.steps} />
            ) : (
              <MessageRow
                key={row.message.id}
                id={row.message.id}
                fromPerson={row.message.role === "user"}
                text={row.message.text}
              />
            ),
          )}
          {pending.map((reply) => (
            <div key={reply.key} className="flex flex-col items-end gap-1">
              <PersonBubble text={reply.text} className="opacity-70" />
              <span className="pe-1 text-xs text-muted-foreground">
                {reply.state === "queued" ? (
                  <T context="a message that the app did not take yet">Waiting</T>
                ) : (
                  <T context="a message that was sent">Sent</T>
                )}
              </span>
            </div>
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

function PersonBubble({ text, className }: { readonly text: string; readonly className?: string }) {
  return (
    <div
      className={cn(
        "min-w-0 max-w-[80%] rounded-2xl bg-message p-3 text-message-foreground",
        className,
      )}
    >
      <ChatMarkdown
        text={text}
        cwd={undefined}
        lineBreaks
        parseRawHtml={false}
        className="user-message-markdown text-message-foreground"
      />
    </div>
  );
}

const MessageRow = memo(function MessageRow({
  id,
  fromPerson,
  text,
}: {
  readonly id: string;
  readonly fromPerson: boolean;
  readonly text: string;
}) {
  return (
    <div data-desktop-message-id={id} className={cn("flex min-w-0", fromPerson && "justify-end")}>
      {fromPerson ? <PersonBubble text={text} /> : <ChatMarkdown text={text} cwd={undefined} />}
    </div>
  );
});

function StepsRow({ steps }: { readonly steps: readonly string[] }) {
  const gt = useGT();
  return (
    <Collapsible>
      <CollapsibleTrigger className="group -mx-1 inline-flex items-center gap-1 rounded-md px-1 text-xs text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        {gt`${plural(
          { count: steps.length },
          {
            one: part`${{ count: steps.length }} step`,
            other: part`${{ count: steps.length }} steps`,
          },
        )}`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="ms-1.5 mt-1.5 flex flex-col gap-1 border-s ps-3 text-xs text-muted-foreground">
          {steps.map((step, index) => (
            <li key={`${index}:${step}`} className="wrap-anywhere">
              {step}
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}
