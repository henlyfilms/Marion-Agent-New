import type { SessionList } from "@marion/contracts/ipc";

export interface SessionsSource {
  list(): Promise<SessionList>;
}

export function desktopSessionsSource(): SessionsSource {
  return { list: () => window.marion.sessions.list() };
}
