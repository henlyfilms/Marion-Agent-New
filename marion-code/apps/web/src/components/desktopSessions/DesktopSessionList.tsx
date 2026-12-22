import { T, useGT, useMessages } from "gt-react";
import { SearchIcon, SquareTerminalIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { formatModelSlugName } from "@marion-code/shared/model";
import { useNowMinute } from "~/hooks/useNowMinute";
import type { ExternalSession, ExternalSessionList } from "~/lib/externalSessions";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  DESKTOP_APP_FILTERS,
  DESKTOP_APP_LABEL,
  desktopSessionActivity,
  folderName,
  groupDesktopSessions,
  type DesktopAppFilter,
} from "./desktopSessions.logic";
import { DesktopActivityDot, DesktopAppIcon, useDesktopActivityLabel } from "./DesktopSessionMarks";

const SKELETON_ROWS = ["w-3/5", "w-4/5", "w-2/5", "w-3/4", "w-1/2", "w-2/3"] as const;

export interface DesktopSessionPreferences {
  readonly app: DesktopAppFilter;
  readonly terminal: boolean;
}

export function DesktopSessionListPane({
  list,
  error,
  selectedId,
  preferences,
  className,
  onPreferences,
  onSelect,
  onRetry,
}: {
  readonly list: ExternalSessionList | null;
  readonly error: string | null;
  readonly selectedId: string | null;
  readonly preferences: DesktopSessionPreferences;
  readonly className?: string;
  readonly onPreferences: (preferences: DesktopSessionPreferences) => void;
  readonly onSelect: (sessionId: string) => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const groups = groupDesktopSessions(list?.sessions ?? [], { ...preferences, text });
  const shownCount = groups.active.length + groups.recent.length;
  const filtered = preferences.app !== "all" || text.trim() !== "";

  return (
    <section
      aria-label={gt`Sessions`}
      data-desktop-session-pane=""
      className={cn("@container/desktop-list min-h-0 min-w-0 flex-col", className)}
    >
      <div className="flex shrink-0 flex-col gap-2 border-b px-3 py-2.5 @2xl/desktop-list:flex-row-reverse @2xl/desktop-list:items-center @2xl/desktop-list:gap-3">
        <div className="flex min-w-0 items-center gap-2 @2xl/desktop-list:flex-1">
          <InputGroup className="min-w-0 flex-1 **:[input]:h-8 sm:**:[input]:h-7">
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              role="searchbox"
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || text === "") return;
                event.stopPropagation();
                setText("");
              }}
              placeholder={gt`Search sessions`}
              aria-label={gt`Search sessions`}
            />
          </InputGroup>
          <SharedTooltipTrigger
            render={
              <Toggle
                variant="outline"
                size="sm"
                pressed={preferences.terminal}
                onPressedChange={(terminal) => onPreferences({ ...preferences, terminal })}
                className="gap-1.5 px-2 text-xs text-muted-foreground data-pressed:text-foreground"
              />
            }
            label={gt`Show terminal sessions`}
            side="bottom"
          >
            <SquareTerminalIcon aria-hidden className="size-3.5" />
            <T context="where a session runs">Terminal</T>
          </SharedTooltipTrigger>
        </div>
        <ToggleGroup
          aria-label={gt`App`}
          className="max-w-full shrink-0"
          value={[preferences.app]}
          onValueChange={(next) => {
            const app = DESKTOP_APP_FILTERS.find((candidate) => candidate === next[0]);
            if (app) onPreferences({ ...preferences, app });
          }}
        >
          {DESKTOP_APP_FILTERS.map((app) => (
            <Toggle key={app} value={app}>
              {app === "all"
                ? gt({ context: "filter, every desktop app" })`All`
                : DESKTOP_APP_LABEL[app]}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 py-2">
        {list === null ? (
          error === null ? (
            <ListSkeleton />
          ) : (
            <ListEmpty title={gt`Could not read the sessions`} description={error}>
              <Button size="sm" variant="outline" onClick={onRetry}>
                <T>Try again</T>
              </Button>
            </ListEmpty>
          )
        ) : list.apps.length === 0 ? (
          <ListEmpty
            title={gt`No apps found`}
            description={gt`Install Claude, ChatGPT or Antigravity on this Mac to see its sessions here.`}
          />
        ) : (
          <>
            {error === null ? null : (
              <p role="status" className="px-2 pb-2 text-xs text-muted-foreground">
                <T>Could not update the list.</T>{" "}
                <InlineButton onClick={onRetry}>
                  <T>Try again</T>
                </InlineButton>
              </p>
            )}
            <SessionGroup
              title={gt`Open now`}
              sessions={groups.active}
              selectedId={selectedId}
              onSelect={onSelect}
            />
            <SessionGroup
              title={gt({ context: "group of sessions" })`Recent`}
              sessions={groups.recent}
              selectedId={selectedId}
              onSelect={onSelect}
            />
            {shownCount > 0 ? null : (
              <ListEmpty
                title={filtered ? gt`No session matches` : gt`No sessions yet`}
                description={
                  groups.hiddenTerminal > 0
                    ? gt`Terminal sessions are hidden.`
                    : filtered
                      ? gt`Change the search or the app.`
                      : gt`Start a session in Claude, ChatGPT or Antigravity.`
                }
              >
                {groups.hiddenTerminal > 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onPreferences({ ...preferences, terminal: true })}
                  >
                    <T>Show terminal sessions</T>
                  </Button>
                ) : filtered ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setText("");
                      onPreferences({ ...preferences, app: "all" });
                    }}
                  >
                    <T>Show all</T>
                  </Button>
                ) : null}
              </ListEmpty>
            )}
            <div className="flex flex-col gap-1.5 px-2 pt-3 pb-2 text-xs text-muted-foreground">
              {list.truncated ? (
                <p>
                  <T>Only the newest sessions are here.</T>
                </p>
              ) : null}
              <p>
                <T>Chats on claude.ai and chatgpt.com stay in the cloud, so they are not here.</T>
              </p>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function SessionGroup({
  title,
  sessions,
  selectedId,
  onSelect,
}: {
  readonly title: string;
  readonly sessions: readonly ExternalSession[];
  readonly selectedId: string | null;
  readonly onSelect: (sessionId: string) => void;
}) {
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  if (sessions.length === 0) return null;
  return (
    <section aria-label={title} className="pb-2">
      <h2 className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground">{title}</h2>
      <ul className="flex flex-col gap-px">
        {sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            current={session.id === selectedId}
            nowMs={nowMs}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </section>
  );
}

const SessionRow = memo(function SessionRow({
  session,
  current,
  nowMs,
  onSelect,
}: {
  readonly session: ExternalSession;
  readonly current: boolean;
  readonly nowMs: number;
  readonly onSelect: (sessionId: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const activityLabel = useDesktopActivityLabel();
  const activity = desktopSessionActivity(session);
  const age =
    session.updatedAt === 0
      ? null
      : formatRelativeTimeLabel(new Date(session.updatedAt).toISOString(), nowMs, resolve);
  const details = [
    folderName(session.folder),
    session.origin === "terminal" ? gt({ context: "where a session runs" })`Terminal` : null,
  ].filter((detail) => detail !== null);
  return (
    <li className="[contain-intrinsic-size:auto_3rem] [content-visibility:auto]">
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        data-desktop-session={session.id}
        onClick={() => onSelect(session.id)}
        className={cn(
          "flex w-full cursor-pointer items-start @2xl/desktop-list:items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none",
          current ? "bg-accent" : "hover:bg-accent/50",
        )}
      >
        <DesktopAppIcon app={session.app} className="mt-0.5 @2xl/desktop-list:mt-0" />
        <span className="sr-only">{DESKTOP_APP_LABEL[session.app]}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-5">
            {session.title ?? gt`Untitled session`}
          </span>
          <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{details.join(" · ")}</span>
            <span className="shrink-0 tabular-nums @2xl/desktop-list:hidden">{age}</span>
          </span>
        </span>
        <span className="hidden w-40 shrink-0 self-center truncate text-xs text-muted-foreground @2xl/desktop-list:block">
          {session.model === null ? null : formatModelSlugName(session.model)}
        </span>
        <span className="hidden w-16 shrink-0 self-center text-end text-xs text-muted-foreground tabular-nums @2xl/desktop-list:block">
          {age}
        </span>
        <span className="mt-1.5 flex w-2 shrink-0 @2xl/desktop-list:mt-0">
          {activity === "idle" ? null : (
            <>
              <DesktopActivityDot session={session} />
              <span className="sr-only">{activityLabel(activity)}</span>
            </>
          )}
        </span>
      </button>
    </li>
  );
});

function ListSkeleton() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading the sessions`} className="flex flex-col gap-px">
      {SKELETON_ROWS.map((width) => (
        <div key={width} className="flex h-12 items-start gap-2.5 px-2 py-2">
          <Skeleton shape="pill" className="size-4 shrink-0" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className={cn("h-3", width)} />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ListEmpty({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </Empty>
  );
}
