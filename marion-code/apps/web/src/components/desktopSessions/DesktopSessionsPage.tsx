import { T, useGT } from "gt-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { listExternalSessions, setExternalClaudeReplies } from "~/lib/externalSessions";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { cn } from "~/lib/utils";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { DESKTOP_APP_FILTERS } from "./desktopSessions.logic";
import { DesktopSessionConversation } from "./DesktopSessionConversation";
import { DesktopSessionListPane } from "./DesktopSessionList";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";
import { useHostPoll } from "./useHostPoll";

const LIST_EVERY_MS = 3_000;
const PREFERENCES_KEY = "marion-code:desktop-sessions:v1";
const Preferences = Schema.Struct({
  app: Schema.Literals(DESKTOP_APP_FILTERS),
  terminal: Schema.Boolean,
});
const DEFAULT_PREFERENCES: typeof Preferences.Type = { app: "all", terminal: false };

export function DesktopSessionsPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { session: sessionId } = useSearch({ from: "/_chat/desktop-sessions" });
  const [preferences, setPreferences] = useLocalStorage(
    PREFERENCES_KEY,
    DEFAULT_PREFERENCES,
    Preferences,
  );
  const [changingClaudeReplies, setChangingClaudeReplies] = useState(false);
  const {
    data: list,
    error,
    refresh,
  } = useHostPoll({
    load: listExternalSessions,
    everyMs: LIST_EVERY_MS,
  });

  const select = (session: string | undefined) =>
    void navigate({ to: "/desktop-sessions", search: { session }, replace: true });
  const setClaudeReplies = async (on: boolean) => {
    setChangingClaudeReplies(true);
    try {
      await setExternalClaudeReplies(on);
      refresh();
    } catch (failure) {
      reportDesktopSessionFailure(
        on ? gt`Replies did not turn on` : gt`Replies did not turn off`,
        failure,
      );
    }
    setChangingClaudeReplies(false);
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
        <div className="flex min-h-0 flex-1">
          <DesktopSessionListPane
            className={cn(
              "w-full shrink-0 @3xl/desktop-sessions:flex @3xl/desktop-sessions:w-80 @3xl/desktop-sessions:border-e",
              sessionId === undefined ? "flex" : "hidden",
            )}
            list={list}
            error={error}
            selectedId={sessionId ?? null}
            preferences={preferences}
            changingClaudeReplies={changingClaudeReplies}
            onPreferences={setPreferences}
            onSelect={select}
            onRetry={refresh}
            onTurnOffClaudeReplies={() => void setClaudeReplies(false)}
          />
          <section
            key={sessionId ?? ""}
            aria-label={gt`Selected session`}
            data-desktop-session-pane=""
            className={cn(
              "min-h-0 min-w-0 flex-1 flex-col @3xl/desktop-sessions:flex",
              sessionId === undefined ? "hidden" : "flex",
            )}
          >
            {sessionId === undefined ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    <T>Select a session</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Read the conversation and reply to it here.</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <DesktopSessionConversation
                sessionId={sessionId}
                listed={list?.sessions.find((session) => session.id === sessionId) ?? null}
                changingClaudeReplies={changingClaudeReplies}
                onBack={() => select(undefined)}
                onSent={(result) => {
                  refresh();
                  if (result.state !== "copied") return;
                  setPreferences({ ...preferences, terminal: true });
                  select(result.id);
                }}
                onTurnOnClaudeReplies={() => void setClaudeReplies(true)}
              />
            )}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}
