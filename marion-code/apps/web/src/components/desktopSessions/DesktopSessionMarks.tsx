import { useGT } from "gt-react";

import type { ExternalSession, ExternalSessionApp } from "~/lib/externalSessions";
import { cn } from "~/lib/utils";

import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { AntigravityIcon, ClaudeAI, OpenAI, type Icon } from "../Icons";
import { desktopSessionActivity, type DesktopSessionActivity } from "./desktopSessions.logic";

const APP_ICON: Readonly<Record<ExternalSessionApp, Icon>> = {
  claude: ClaudeAI,
  codex: OpenAI,
  antigravity: AntigravityIcon,
};

const DOT_CLASS: Readonly<Record<DesktopSessionActivity, string>> = {
  waiting: "bg-warning",
  working: "bg-primary",
  open: "bg-success",
  idle: "bg-muted-foreground/40",
};

export function DesktopAppIcon({
  app,
  className,
}: {
  readonly app: ExternalSessionApp;
  readonly className?: string;
}) {
  const AppIcon = APP_ICON[app];
  return <AppIcon aria-hidden className={cn("size-4 shrink-0", className)} />;
}

export function useDesktopActivityLabel(): (activity: DesktopSessionActivity) => string {
  const gt = useGT();
  return (activity) => {
    switch (activity) {
      case "waiting":
        return gt({ context: "state of a session" })`Needs you`;
      case "working":
        return gt({ context: "state of a session" })`Working`;
      case "open":
        return gt({ context: "state of a session" })`Open`;
      case "idle":
        return gt({ context: "state of a session" })`Idle`;
    }
  };
}

export function DesktopActivityDot({
  session,
}: {
  readonly session: Pick<ExternalSession, "status" | "open">;
}) {
  const activity = desktopSessionActivity(session);
  return (
    <ConnectionStatusDot
      dotClassName={DOT_CLASS[activity]}
      pingClassName={activity === "working" ? "bg-primary/60 duration-2000" : null}
    />
  );
}
