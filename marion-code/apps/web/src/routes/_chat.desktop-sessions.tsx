import { createFileRoute } from "@tanstack/react-router";

import { DesktopSessionsPage } from "../components/desktopSessions/DesktopSessionsPage";

export interface DesktopSessionsSearch {
  readonly session?: string | undefined;
}

export const Route = createFileRoute("/_chat/desktop-sessions")({
  validateSearch: (raw: Record<string, unknown>): DesktopSessionsSearch => ({
    session: typeof raw.session === "string" && raw.session !== "" ? raw.session : undefined,
  }),
  component: DesktopSessionsPage,
});
