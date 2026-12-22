import type { MarionDesktopApi, SessionList } from "@marion/contracts/ipc";

export interface SessionsSource {
  list(): Promise<SessionList>;
}

export function desktopSessionsSource(): SessionsSource {
  return { list: () => window.marion.sessions.list() };
}

export type ExternalSessionsPort = MarionDesktopApi["externalSessions"];

export function externalSessionsPort(): ExternalSessionsPort {
  return window.marion.externalSessions;
}
