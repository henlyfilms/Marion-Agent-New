import { T, useGT } from "gt-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { listExternalSessions, type ExternalSessionList } from "~/lib/externalSessions";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn } from "~/lib/utils";

import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { DESKTOP_APP_FILTERS } from "./desktopSessions.logic";
import { DesktopSessionConversation } from "./DesktopSessionConversation";
import { DesktopSessionListPane } from "./DesktopSessionList";
import { useHostPoll } from "./useHostPoll";

const LIST_EVERY_MS = 3_000;
const CLOSE_FALLBACK_MS = 600;
const PREFERENCES_KEY = "marion-code:desktop-sessions:v1";
const Preferences = Schema.Struct({
  app: Schema.Literals(DESKTOP_APP_FILTERS),
  terminal: Schema.Boolean,
});
const DEFAULT_PREFERENCES: typeof Preferences.Type = { app: "all", terminal: false };

let lastList: ExternalSessionList | null = null;

async function loadList(): Promise<ExternalSessionList> {
  lastList = await listExternalSessions();
  return lastList;
}

/** Keeps the last session in the pane until the pane has moved out of view. */
function useClosingSession(sessionId: string | undefined) {
  const [shownId, setShownId] = useState(sessionId);
  if (sessionId !== undefined && shownId !== sessionId) setShownId(sessionId);
  useEffect(() => {
    if (sessionId !== undefined) return;
    const timer = window.setTimeout(() => setShownId(undefined), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [sessionId]);
  return sessionId ?? shownId;
}

export function DesktopSessionsPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement | null>(null);
  const { session: sessionId } = useSearch({ from: "/_chat/desktop-sessions" });
  const shownId = useClosingSession(sessionId);
  const open = sessionId !== undefined;
  const [preferences, setPreferences] = useLocalStorage(
    PREFERENCES_KEY,
    DEFAULT_PREFERENCES,
    Preferences,
  );
  const {
    data: list,
    error,
    refresh,
  } = useHostPoll({ load: loadList, everyMs: LIST_EVERY_MS, initial: lastList });

  const select = (session: string | undefined) =>
    void navigate({ to: "/desktop-sessions", search: { session }, replace: true });
  const close = () => {
    if (sessionId === undefined) return;
    select(undefined);
    root.current
      ?.querySelector<HTMLElement>(`[data-desktop-session="${CSS.escape(sessionId)}"]`)
      ?.focus({ preventScroll: true });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("desktop-sessions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="@container/desktop-sessions flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Desktop apps breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Desktop apps</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div
          ref={root}
          role="presentation"
          className="relative min-h-0 flex-1 overflow-clip"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
              return;
            if (!open) return;
            event.preventDefault();
            close();
          }}
        >
          <DesktopSessionListPane
            className={cn(
              "absolute inset-0 flex",
              // The list becomes narrow only after the conversation covers its right side.
              open &&
                "@3xl/desktop-sessions:end-[calc(100%-20rem)] @3xl/desktop-sessions:transition-[inset-inline-end] @3xl/desktop-sessions:delay-(--desktop-pane-ms) @3xl/desktop-sessions:duration-0 motion-reduce:delay-0",
            )}
            list={list}
            error={error}
            selectedId={sessionId ?? null}
            preferences={preferences}
            onPreferences={setPreferences}
            onSelect={(id) => (id === sessionId ? close() : select(id))}
            onRetry={refresh}
          />
          <section
            aria-label={gt`Selected session`}
            data-desktop-session-pane=""
            inert={!open}
            className={cn(
              "absolute inset-y-0 start-0 end-0 flex min-h-0 min-w-0 flex-col border-s bg-background transition-[translate,visibility] duration-(--desktop-pane-ms) ease-drawer motion-reduce:transition-none @3xl/desktop-sessions:start-80",
              open ? "visible translate-x-0" : "invisible translate-x-full rtl:-translate-x-full",
            )}
          >
            {shownId === undefined ? null : (
              <DesktopSessionConversation
                key={shownId}
                sessionId={shownId}
                listed={list?.sessions.find((session) => session.id === shownId) ?? null}
                onClose={close}
              />
            )}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}
