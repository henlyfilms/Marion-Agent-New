import type { ExternalSessionApp } from "~/lib/externalSessions";

export interface DesktopThreadSession {
  readonly id: string;
  readonly app: ExternalSessionApp;
}

const THREAD_OF_SESSION =
  /^(?:desktop-session|import):(claudeAgent|codex):([A-Za-z0-9_-]{1,120})(?::\d+)?$/;

/** The session of another app that this thread is, or null for a normal thread. */
export function desktopSessionOfThread(threadId: string): DesktopThreadSession | null {
  const [, provider, nativeId] = THREAD_OF_SESSION.exec(threadId) ?? [];
  if (provider === undefined || nativeId === undefined) return null;
  const app = provider === "claudeAgent" ? "claude" : "codex";
  return { id: `${app}:${nativeId}`, app };
}
