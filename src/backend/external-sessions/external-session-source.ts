import type { ExternalSession, ExternalSessionMessage } from "@marion/contracts/ipc";
import type { OpenFiles } from "./open-session-files";

export type SourceSession = Omit<ExternalSession, "continued"> & {
  nativeId: string;
  settings: { effort: string | null; home: string | null };
};

export interface SourceTranscript {
  messages: ExternalSessionMessage[];
  earlier: boolean;
  turnStartedAt: number | null;
  origins: Readonly<Record<string, string>>;
  model?: string | null;
}

export interface ExternalSessionSource {
  readonly available: () => Promise<boolean>;
  readonly list: (openFiles: OpenFiles) => Promise<SourceSession[]>;
  readonly stamp: (session: SourceSession) => Promise<string | null>;
  readonly read: (session: SourceSession, limit: number) => Promise<SourceTranscript>;
}

export function withListedParents(sessions: readonly SourceSession[]): SourceSession[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const listed = new Map<string, boolean>();
  const isListed = (id: string): boolean => {
    const known = listed.get(id);
    if (known !== undefined) return known;
    listed.set(id, false);
    const session = byId.get(id);
    const found = session !== undefined && (session.parentId === null || isListed(session.parentId));
    listed.set(id, found);
    return found;
  };
  return sessions.filter(({ id }) => isListed(id));
}

export const NO_TRANSCRIPT: SourceTranscript = { messages: [], earlier: false, turnStartedAt: null, origins: {} };

export function timeOf(value: unknown): number | null {
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) && time >= 0 ? Math.round(time) : null;
}
