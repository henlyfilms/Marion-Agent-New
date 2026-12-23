import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { msg, part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import {
  memo,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { m } from "~/i18n/messages";
import { EXTERNAL_TITLE_LIMIT, type ExternalSession } from "~/lib/externalSessions";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";

import {
  DESKTOP_APP_LABEL,
  desktopSessionActivity,
  type DesktopSessionRow,
} from "../desktopSessions/desktopSessions.logic";
import {
  DesktopActivityDot,
  DesktopAppIcon,
  useDesktopActivityLabel,
} from "../desktopSessions/DesktopSessionMarks";
import { useIsOpeningDesktopSession } from "../desktopSessions/openDesktopSession";
import { animateSidebarLayoutChanges } from "../Sidebar.logic";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  RelativeTimeLabel,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  ThreadRenameInput,
} from "./SidebarThreadRow";
import {
  DESKTOP_ROWS_FIRST,
  DESKTOP_ROWS_MORE,
  hasSession,
  visibleDesktopRows,
} from "./sidebarDesktopSessions.logic";

const ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const REVEAL_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground";

export interface SidebarDesktopActions {
  readonly open: (session: ExternalSession) => void;
  readonly rename: (session: ExternalSession, title: string) => void;
  readonly archive: (session: ExternalSession, archived: boolean) => unknown;
  readonly remove: (session: ExternalSession) => unknown;
}

export function desktopRowId(sessionId: string): string {
  return `desktop:${sessionId}`;
}

interface SessionButtonProps {
  readonly session: ExternalSession;
  readonly parentRow: string | undefined;
  readonly archived: boolean;
  readonly current: boolean;
  readonly helperCount?: number;
  readonly actions: SidebarDesktopActions;
}

function useDescription(session: ExternalSession): string {
  const gt = useGT();
  const activityLabel = useDesktopActivityLabel();
  const app = DESKTOP_APP_LABEL[session.app];
  const activity = desktopSessionActivity(session);
  return [
    session.origin === "terminal" ? gt`${{ app }} in the terminal` : app,
    session.folder,
    activity === "idle" ? null : activityLabel(activity),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function SessionButton({
  session,
  parentRow,
  archived,
  current,
  helperCount = 0,
  actions,
}: SessionButtonProps) {
  const gt = useGT();
  const description = useDescription(session);
  const opening = useIsOpeningDesktopSession(session.id);
  const [renaming, setRenaming] = useState<string | null>(null);
  const shownTitle = session.title ?? gt`Untitled session`;
  const isHelper = session.parentId !== null;

  const startRename = () => setRenaming(session.title ?? "");
  const commitRename = () => {
    const title = (renaming ?? "").trim().slice(0, EXTERNAL_TITLE_LIMIT);
    setRenaming(null);
    if (title !== "" && title !== session.title) actions.rename(session, title);
  };
  const handleContextMenu = async (event: ReactMouseEvent) => {
    event.preventDefault();
    const clicked = await readLocalApi()?.contextMenu.show(
      [
        { id: "rename", label: m(msg("Rename")), icon: "pencil" },
        ...(isHelper
          ? []
          : [
              archived
                ? { id: "unarchive", label: m(msg("Unarchive")), icon: "archive-restore" }
                : { id: "archive", label: m(msg("Archive")), icon: "archive" },
            ]),
        {
          id: "delete",
          label: m(msg("Delete from Marion Code")),
          icon: "trash",
          destructive: true,
          separatorBefore: true,
        },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === "rename") startRename();
    if (clicked === "archive") actions.archive(session, true);
    if (clicked === "unarchive") actions.archive(session, false);
    if (clicked === "delete") actions.remove(session);
  };
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "F2") return;
    event.preventDefault();
    startRename();
  };

  if (renaming !== null) {
    return (
      <div className={cn(ROW_CLASS_NAME, "cursor-default bg-sidebar-row-hover")}>
        <DesktopAppIcon app={session.app} />
        <ThreadRenameInput
          title={renaming}
          onTitleChange={setRenaming}
          onCommit={commitRename}
          onCancel={() => setRenaming(null)}
        />
      </div>
    );
  }
  return (
    <SharedTooltipTrigger
      side="right"
      label={
        <span className="flex max-w-80 flex-col gap-0.5">
          <span className="wrap-anywhere">{shownTitle}</span>
          <span className="wrap-anywhere text-muted-foreground">{description}</span>
        </span>
      }
      render={
        <button
          type="button"
          data-sidebar-row={desktopRowId(session.id)}
          data-sidebar-parent={parentRow}
          aria-current={current ? "page" : undefined}
          aria-busy={opening || undefined}
          onClick={() => actions.open(session)}
          onKeyDown={handleKeyDown}
          onContextMenu={(event) => void handleContextMenu(event)}
          className={cn(
            ROW_CLASS_NAME,
            current
              ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
              : "text-sidebar-foreground hover:bg-sidebar-row-hover",
          )}
        />
      }
    >
      <DesktopAppIcon app={session.app} className={cn(archived && "opacity-60")} />
      <span
        dir="auto"
        className={cn("min-w-0 flex-1 truncate", archived && "text-sidebar-muted-foreground")}
      >
        {shownTitle}
      </span>
      {desktopSessionActivity(session) === "idle" ? null : <DesktopActivityDot session={session} />}
      <span className="sr-only">{description}</span>
      {helperCount > 0 ? <span aria-hidden className="w-8 shrink-0" /> : null}
      <span className="inline-flex min-w-8 shrink-0 justify-end text-xs text-secondary-label tabular-nums">
        {opening ? (
          <Spinner size="sm" aria-hidden />
        ) : session.updatedAt === 0 ? null : (
          <RelativeTimeLabel timestamp={new Date(session.updatedAt).toISOString()} />
        )}
      </span>
    </SharedTooltipTrigger>
  );
}

export interface SidebarDesktopRowProps {
  readonly row: DesktopSessionRow;
  readonly parentRow?: string | undefined;
  readonly archived?: boolean;
  readonly openSessionId: string | null;
  readonly actions: SidebarDesktopActions;
  readonly rootRef?: Ref<HTMLLIElement> | undefined;
  readonly transform?: string | undefined;
  readonly transition?: string | undefined;
}

export const SidebarDesktopRow = memo(function SidebarDesktopRow({
  row,
  parentRow,
  archived = false,
  openSessionId,
  actions,
  rootRef,
  transform,
  transition,
}: SidebarDesktopRowProps) {
  const gt = useGT();
  const { session, helpers } = row;
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(DESKTOP_ROWS_FIRST);
  const rowId = desktopRowId(session.id);
  const openHelper = helpers.some(({ id }) => id === openSessionId);
  const expanded = open || openHelper;
  const helpersLabel = gt`${plural(
    { count: helpers.length },
    {
      one: part`${{ count: helpers.length }} helper`,
      other: part`${{ count: helpers.length }} helpers`,
    },
  )}`;
  const style: CSSProperties | undefined =
    transform === undefined && transition === undefined ? undefined : { transform, transition };
  return (
    <li ref={rootRef} data-desktop-row={session.id} className="list-none" style={style}>
      <div className="relative">
        <SessionButton
          session={session}
          parentRow={parentRow}
          archived={archived}
          current={session.id === openSessionId}
          helperCount={helpers.length}
          actions={actions}
        />
        {helpers.length === 0 ? null : (
          <button
            type="button"
            data-sidebar-action-for={rowId}
            aria-expanded={expanded}
            aria-label={helpersLabel}
            title={helpersLabel}
            onClick={() => setOpen(!expanded)}
            className="absolute inset-y-1.5 end-[3.25rem] flex min-w-8 cursor-pointer items-center justify-center gap-0.5 rounded-sm px-1 text-xs text-sidebar-muted-foreground tabular-nums outline-none hover:bg-sidebar-foreground/8 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {helpers.length}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 transition-transform motion-reduce:transition-none",
                !expanded && "-rotate-90",
              )}
            />
          </button>
        )}
      </div>
      {expanded ? (
        <ul aria-label={helpersLabel} className="ms-4 flex flex-col gap-px ps-1 pt-px">
          {helpers.slice(0, openHelper ? helpers.length : count).map((helper) => (
            <li key={helper.id} className="list-none">
              <SessionButton
                session={helper}
                parentRow={rowId}
                archived={archived}
                current={helper.id === openSessionId}
                actions={actions}
              />
            </li>
          ))}
          <SidebarMoreRow
            id={`${rowId}:more`}
            parentRow={rowId}
            hidden={openHelper ? 0 : helpers.length - count}
            onShowMore={() => setCount(count + DESKTOP_ROWS_MORE)}
          />
        </ul>
      ) : null}
    </li>
  );
});

export function SortableDesktopRow(
  props: Omit<SidebarDesktopRowProps, "rootRef" | "transform" | "transition">,
) {
  const { setNodeRef, transform, transition } = useSortable({
    id: props.row.session.id,
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const still = transform === null || (transform.y === 0 && transform.scaleY === 1);
  return (
    <SidebarDesktopRow
      {...props}
      rootRef={setNodeRef}
      transform={still ? undefined : CSS.Translate.toString(transform)}
      transition={transition}
    />
  );
}

export function SidebarMoreButton({
  id,
  parentRow,
  hidden,
  onShowMore,
}: {
  readonly id: string;
  readonly parentRow?: string | undefined;
  readonly hidden: number;
  readonly onShowMore: () => void;
}) {
  const gt = useGT();
  const count = Math.min(hidden, DESKTOP_ROWS_MORE);
  return (
    <button
      type="button"
      data-sidebar-row={id}
      data-sidebar-parent={parentRow}
      onClick={onShowMore}
      className={REVEAL_CLASS_NAME}
    >
      <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
      {gt`${plural(
        { count },
        { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` },
      )}`}
    </button>
  );
}

function SidebarMoreRow(props: Parameters<typeof SidebarMoreButton>[0]): ReactNode {
  return props.hidden <= 0 ? null : (
    <li className="list-none">
      <SidebarMoreButton {...props} />
    </li>
  );
}

export function SidebarDesktopShelf({
  id,
  label,
  rows,
  count,
  expanded,
  archived = false,
  openSessionId,
  actions,
  onToggle,
  onShowMore,
}: {
  readonly id: "desktop" | "archived";
  readonly label: string;
  readonly rows: readonly DesktopSessionRow[];
  readonly count: number;
  readonly expanded: boolean;
  readonly archived?: boolean;
  readonly openSessionId: string | null;
  readonly actions: SidebarDesktopActions;
  readonly onToggle: () => void;
  readonly onShowMore: () => void;
}) {
  if (rows.length === 0) return null;
  const shelfRow = `shelf:${id}`;
  const visible = expanded
    ? visibleDesktopRows(rows, count, openSessionId)
    : rows.filter((row) => openSessionId !== null && hasSession(row, openSessionId));
  return (
    <>
      <li className="relative mx-0.5 h-8 list-none">
        <CollapsibleSectionHeader
          data-sidebar-row={shelfRow}
          expanded={expanded}
          onClick={onToggle}
          accessory={<span className="font-normal tabular-nums">{rows.length}</span>}
        >
          {label}
        </CollapsibleSectionHeader>
      </li>
      {visible.map((row) => (
        <SidebarDesktopRow
          key={row.session.id}
          row={row}
          parentRow={shelfRow}
          archived={archived}
          openSessionId={openSessionId}
          actions={actions}
        />
      ))}
      <SidebarMoreRow
        id={`${shelfRow}:more`}
        parentRow={shelfRow}
        hidden={expanded ? rows.length - visible.length : 0}
        onShowMore={onShowMore}
      />
    </>
  );
}

export function SidebarDesktopSearchRow({
  session,
  resultId,
  isHighlighted,
  scrollIntoView,
  onHighlight,
  onSelect,
}: {
  readonly session: ExternalSession;
  readonly resultId: string;
  readonly isHighlighted: boolean;
  readonly scrollIntoView: boolean;
  readonly onHighlight: () => void;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const description = useDescription(session);
  return (
    <li
      ref={(row) => {
        if (scrollIntoView) row?.scrollIntoView({ block: "nearest" });
      }}
      id={resultId}
      role="option"
      aria-selected={isHighlighted}
      onPointerMove={isHighlighted ? undefined : onHighlight}
      onClick={onSelect}
      className={cn(
        "flex cursor-pointer list-none items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-sidebar-foreground",
        isHighlighted && "bg-sidebar-row-active",
      )}
    >
      <DesktopAppIcon app={session.app} />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="block truncate">
          {session.title ?? gt`Untitled session`}
        </span>
        <span className="block truncate text-xs text-sidebar-muted-foreground">{description}</span>
      </span>
      {session.archived ? (
        <span className="shrink-0 text-xs text-sidebar-muted-foreground">
          <T>Archived</T>
        </span>
      ) : null}
    </li>
  );
}
