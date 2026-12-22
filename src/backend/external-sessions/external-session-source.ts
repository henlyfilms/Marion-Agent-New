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
}

export interface ExternalSessionSource {
  readonly available: () => Promise<boolean>;
  readonly list: (openFiles: OpenFiles) => Promise<SourceSession[]>;
  readonly stamp: (session: SourceSession) => Promise<string | null>;
  readonly read: (session: SourceSession, limit: number) => Promise<SourceTranscript>;
}

export const NO_TRANSCRIPT: SourceTranscript = { messages: [], earlier: false, turnStartedAt: null, origins: {} };

export function timeOf(value: unknown): number | null {
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) && time >= 0 ? Math.round(time) : null;
}
